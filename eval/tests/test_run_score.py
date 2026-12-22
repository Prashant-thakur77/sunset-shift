import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import pytest

import common
import run_all
import score

FAKE_SCORER = Path(__file__).resolve().parent / "fake_run_eval.py"
REPOS = ["org/alpha", "org/beta", "org/gamma"]


class World:
    """A local remote with three tiny repositories, a sample file and a run configuration."""

    def __init__(self, work: Path) -> None:
        self.work = work
        self.remote = work / "remote"
        self.commits = run_all.setup_fake_remote(self.remote, REPOS)
        rows = [{"repo": r, "base_commit": self.commits[r], "license": "MIT"} for r in REPOS]
        self.sample = work / "dev-1.json"
        self.sample.write_text(json.dumps({"seed": 1, "rows": rows}))

    def cfg(self, name: str, **kw: Any) -> run_all.RunConfig:
        params: Dict[str, Any] = dict(
            sample_file=self.sample,
            arms=["B"],
            repeats=1,
            max_usd=100.0,
            cap=0.1,
            yes=True,
            runs_root=self.work / name / "runs",
            home_root=self.work / name / "homes",
            remote_base=str(self.remote),
            run_date="2026-01-02",
            run_id="r1",
        )
        params.update(kw)
        return run_all.RunConfig(**params)


def stub_runner(
    patch: str = "", usd: float = 0.1, infra: Optional[str] = None, calls: Optional[List[str]] = None
) -> run_all.ArmRunner:
    def runner(
        cfg: run_all.RunConfig, cell: Dict[str, Any], checkout: Path, cell_dir: Path
    ) -> Tuple[Optional[int], str]:
        if calls is not None:
            calls.append(cell["name"])
        if cell["arm"] != "D":
            assert (checkout / "pom.xml").exists()
        (cell_dir / "patch.diff").write_text(patch)
        (cell_dir / "result.json").write_text(
            json.dumps(
                {
                    "diff_path": str(cell_dir / "patch.diff"),
                    "usd": usd if cell["arm"] != "A" else 0,
                    "tokens_in": None,
                    "tokens_out": None,
                    "minutes": 1.5,
                    "needs_person": False,
                    "infra_failure": infra,
                    "notes": "",
                }
            )
        )
        return 0, "log"

    return runner


@pytest.fixture
def world(work: Path) -> World:
    return World(work)


def csv_of(cfg: run_all.RunConfig, work: Path) -> str:
    path = score.score_run(
        cfg.run_id, cfg.runs_root, cfg.homes.parent, FAKE_SCORER, work / (cfg.run_id + "-results")
    )
    return path.read_text()


def test_stop_and_continue_gives_the_same_csv(world: World) -> None:
    straight = world.cfg("straight", arms=["A", "B"], repeats=2)
    meta = run_all.execute(straight, stub_runner())
    assert meta["cells_done"] == 12 and not meta["cut_short"]
    resumed = world.cfg("resumed", arms=["A", "B"], repeats=2, stop_after=2)
    calls: List[str] = []
    first = run_all.execute(resumed, stub_runner(calls=calls))
    assert first["stopped"] and first["cells_done"] == 2 and len(calls) == 2
    resumed.stop_after = None
    second = run_all.execute(resumed, stub_runner(calls=calls))
    assert second["cells_done"] == 12
    assert len(calls) == 12 and len(set(calls)) == 12  # a finished cell never runs again
    assert csv_of(straight, world.work) == csv_of(resumed, world.work)


def test_cost_cap_stops_the_run_and_marks_it(world: World) -> None:
    cfg = world.cfg("cap", max_usd=0.25)
    meta = run_all.execute(cfg, stub_runner(usd=0.1))
    assert meta["cut_short"] is True and meta["cells_done"] == 2
    assert "--max-usd 0.25" in meta["cut_short_reason"]
    on_disk = json.loads((cfg.run_dir / "run.json").read_text())
    assert on_disk["cut_short"] is True
    rows = csv_of(cfg, world.work).splitlines()
    assert len(rows) == 3 and all(r.endswith(",true") for r in rows[1:])
    cfg.max_usd = 5.0
    assert run_all.execute(cfg, stub_runner())["cut_short"] is False


def test_infrastructure_failure_is_counted_apart(world: World) -> None:
    cfg = world.cfg("infra")
    run_all.execute(cfg, stub_runner(infra="Docker is missing"))
    rows = csv_of(cfg, world.work).splitlines()[1:]
    assert all(",Docker is missing,false" in r for r in rows)
    assert all(r.split(",")[3] == "" for r in rows)  # not scored as a failed migration


def test_runner_failures_become_infra(world: World) -> None:
    cfg = world.cfg("fail", sample_file=world.sample)
    timed_out: run_all.ArmRunner = lambda c, cell, co, cd: (None, "too slow")
    run_all.execute(cfg, timed_out)
    state = json.loads((cfg.cells_dir / "org__alpha.B.1.json").read_text())
    assert state["result"]["infra_failure"] == "too slow"
    cfg2 = world.cfg("nores")
    run_all.execute(cfg2, lambda c, cell, co, cd: (3, ""))
    state = json.loads((cfg2.cells_dir / "org__alpha.B.1.json").read_text())
    assert "wrote no result.json (exit 3)" in state["result"]["infra_failure"]
    cfg3 = world.cfg("noclone", remote_base=str(world.work / "nowhere"))
    run_all.execute(cfg3, stub_runner())
    state = json.loads((cfg3.cells_dir / "org__alpha.B.1.json").read_text())
    assert state["result"]["infra_failure"].startswith("clone failed")


def test_running_cell_starts_again_from_a_clean_checkout(world: World) -> None:
    cfg = world.cfg("crash")
    cell = run_all.plan_cells(cfg, json.loads(world.sample.read_text())["rows"])[0]
    stale = cfg.homes / cell["name"] / "worktrees" / "repo"
    stale.mkdir(parents=True)
    (stale / "leftover.txt").write_text("x")
    (cfg.cells_dir / f"{cell['name']}.json").parent.mkdir(parents=True, exist_ok=True)
    (cfg.cells_dir / f"{cell['name']}.json").write_text('{"state": "running"}')
    seen: List[bool] = []

    def runner(c: run_all.RunConfig, ce: Dict[str, Any], co: Path, cd: Path) -> Tuple[int, str]:
        seen.append((co / "leftover.txt").exists())
        return stub_runner()(c, ce, co, cd)  # type: ignore[return-value]

    run_all.execute(cfg, runner)
    assert seen[0] is False and run_all.is_done(cfg, cell)


def test_confirmation(world: World, monkeypatch: pytest.MonkeyPatch, capsys: Any) -> None:
    cfg = world.cfg("ask", yes=False, arms=["A", "B"])
    cells = run_all.plan_cells(cfg, json.loads(world.sample.read_text())["rows"])

    class Tty:
        def __init__(self, tty: bool) -> None:
            self.tty = tty

        def isatty(self) -> bool:
            return self.tty

    with pytest.raises(common.HarnessError, match="--yes"):
        run_all.confirm(cells, cfg, Tty(False))
    assert "highest possible cost $0.30" in capsys.readouterr().out  # 3 B cells; A costs 0
    monkeypatch.setattr("builtins.input", lambda prompt: "y")
    run_all.confirm(cells, cfg, Tty(True))
    monkeypatch.setattr("builtins.input", lambda prompt: "n")
    with pytest.raises(common.HarnessError, match="not confirmed"):
        run_all.confirm(cells, cfg, Tty(True))
    run_all.confirm([], cfg, Tty(False))


def test_arm_command_and_caps(world: World) -> None:
    cfg = world.cfg("cmd", arms=["A", "B", "D"], from_night=world.work / "night", fake=True)
    cells = {
        (c["arm"], c["repeat"]): c
        for c in run_all.plan_cells(cfg, json.loads(world.sample.read_text())["rows"][:1])
    }
    d = run_all.arm_command(cfg, cells[("D", 1)], Path("/c"), Path("/d"))
    assert "--from-night" in d and "--checkout" not in d and "--fake" in d
    b = run_all.arm_command(cfg, cells[("B", 1)], Path("/c"), Path("/d"))
    assert b[:4] == ["pnpm", "exec", "tsx", str(common.EVAL_DIR / "arms" / "tirion.ts")]
    assert run_all.cell_cap(cfg, cells[("A", 1)]) == 0
    assert run_all.cell_cap(cfg, cells[("D", 1)]) == 0
    assert run_all.cell_cap(cfg, cells[("B", 1)]) == 0.1


def test_helpers(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    assert run_all.make_run_id(Path("x/dev-1.json"), ["A", "D"], True) == "dev-1-AD-fake"
    monkeypatch.setenv("MODEL_API_KEY", "supersecretvalue")
    assert "supersecret" not in run_all.redact_text("key=supersecretvalue")
    with pytest.raises(common.HarnessError):
        run_all.wipe(world.work, world.work / "elsewhere")
    with pytest.raises(common.HarnessError):
        run_all.run_git(["rev-parse", "--verify", "no-such-ref"], cwd=world.work)
    with pytest.raises(common.HarnessError):
        run_all.load_sample(_write(world.work / "bad.json", "[]"))
    again = run_all.setup_fake_remote(world.remote, REPOS)
    assert again == world.commits


def _write(path: Path, text: str) -> Path:
    path.write_text(text)
    return path


def test_main_errors(world: World, capsys: Any) -> None:
    base = ["--arms", "B", "--repeats", "1", "--max-usd", "1", "--sample-file", str(world.sample)]
    assert run_all.main(["--arms", "B", "--repeats", "0", "--max-usd", "1"]) == 1
    assert run_all.main(["--arms", "B", "--repeats", "1", "--max-usd", "0"]) == 1
    assert run_all.main(["--arms", "Z", "--repeats", "1", "--max-usd", "1"]) == 1
    assert run_all.main(base) == 1  # no terminal under pytest and no --yes
    assert "--yes" in capsys.readouterr().err


def test_subprocess_arm_runner_reports_timeout(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = world.cfg("sub")
    cell = {"name": "n", "arm": "A", "repo": "o/r", "base_commit": "x", "repeat": 1}

    def boom(*a: Any, **k: Any) -> Any:
        raise subprocess.TimeoutExpired("x", 1)

    monkeypatch.setattr(run_all.subprocess, "run", boom)
    code, log = run_all.subprocess_arm_runner(cfg, cell, Path("/c"), Path("/d"))
    assert code is None and "time limit" in log


# ------------------------------------------------------------------------------------ score


def test_scorer_helpers(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    assert score.parse_success("x Final eval result: Success = 1 out of 1.") == 1
    assert score.parse_success("Migration success (count) `0`: `x`") == 0
    assert score.parse_success("nothing") is None
    cell_dir = world.work / "cell"
    cell_dir.mkdir()
    patch = cell_dir / "patch.diff"
    patch.write_text("diff")
    pred = score.write_predictions(cell_dir, "o/r", patch)
    entry = json.loads(pred.read_text())[0]
    assert entry["github_url"] == "https://github.com/o/r" and Path(entry["git_diff_file"]).is_absolute()
    assert score.run_scorer(cell_dir, pred, FAKE_SCORER, "minimal") == {"passed": 1}
    patch.write_text("")
    assert score.run_scorer(cell_dir, pred, FAKE_SCORER, "maximal") == {"passed": 0}
    assert "error" in score.run_scorer(cell_dir, pred, world.work / "missing.py", "minimal")
    assert "unknown scorer mode" in score.run_scorer(cell_dir, pred, FAKE_SCORER, "medium")["error"]
    monkeypatch.setenv("SUNSET_MB_PYTHON", str(world.work / "no-python"))
    assert "could not start" in score.run_scorer(cell_dir, pred, FAKE_SCORER, "minimal")["error"]
    monkeypatch.delenv("SUNSET_MB_PYTHON")

    def boom(*a: Any, **k: Any) -> Any:
        raise subprocess.TimeoutExpired("x", 1)

    monkeypatch.setattr(score.subprocess, "run", boom)
    assert "timed out" in score.run_scorer(cell_dir, pred, FAKE_SCORER, "maximal")["error"]
    assert score.run_oracle({"repo": "o/r", "base_commit": "abc1234"}, cell_dir, world.work, "/b") == {
        "error": "oracle timed out"
    }


def test_run_oracle_reports(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cell_dir = world.work / "cell"
    cell_dir.mkdir()
    cell = {"repo": "o/r", "base_commit": "abc1234"}
    def writes(text: Optional[str]) -> Any:
        def run(command: List[str], *a: Any, **k: Any) -> Any:
            if text is not None:
                (cell_dir / "oracle.json").write_text(text)
            return subprocess.CompletedProcess(command, 0, "", "")

        return run

    monkeypatch.setattr(score.subprocess, "run", writes(None))
    assert "oracle wrote no report" in score.run_oracle(cell, cell_dir, world.work, "/b")["error"]
    monkeypatch.setattr(score.subprocess, "run", writes("[]"))
    assert "not an object" in score.run_oracle(cell, cell_dir, world.work, "/b")["error"]
    monkeypatch.setattr(score.subprocess, "run", writes('{"cheating": true}'))
    assert score.run_oracle(cell, cell_dir, world.work, "/b") == {"cheating": True}


def test_url_credentials_are_redacted(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    text = "fatal: unable to access 'https://user:pass@host/o/r': denied"
    assert common.redact_text(text) == "fatal: unable to access 'https://[redacted]@host/o/r': denied"
    cell_dir = world.work / "cell"
    cell_dir.mkdir()
    cell = {"repo": "o/r", "base_commit": "abc1234"}

    def run(command: List[str], *a: Any, **k: Any) -> Any:
        (cell_dir / "oracle.json").write_text(json.dumps({"error": text}))
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(score.subprocess, "run", run)
    error = score.run_oracle(cell, cell_dir, world.work, "/b")["error"]
    assert "pass" not in error and "://[redacted]@host" in error
    # A remote with userinfo is refused outright.
    refused = score.run_oracle(cell, cell_dir, world.work, "https://user:pass@host/x")
    assert "oracle input" in refused["error"]


def test_run_oracle_refuses_bad_file_values(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cell_dir = world.work / "cell"
    cell_dir.mkdir()
    calls: List[Any] = []
    monkeypatch.setattr(score.subprocess, "run", lambda *a, **k: calls.append(a))
    good = {"repo": "o/r", "base_commit": "abc1234"}
    bad_cells = [
        {**good, "repo": "--upload-pack=x/y"},
        {**good, "repo": "o/../r\n"},
        {**good, "base_commit": "--help"},
        {**good, "base_commit": "abc1234; ls"},
    ]
    for cell in bad_cells:
        assert "oracle input" in score.run_oracle(cell, cell_dir, world.work, "/b")["error"]
    assert "remote_base" in score.run_oracle(good, cell_dir, world.work, "--x")["error"]
    outside = world.work.parent / "elsewhere"
    assert "oracle home" in score.run_oracle(good, cell_dir, outside, "/b")["error"]
    assert calls == []


def test_run_oracle_redacts_stderr(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cell_dir = world.work / "cell"
    cell_dir.mkdir()
    monkeypatch.setenv("MODEL_API_KEY", "supersecretvalue")

    def run(command: List[str], *a: Any, **k: Any) -> Any:
        return subprocess.CompletedProcess(command, 1, "", "boom supersecretvalue")

    monkeypatch.setattr(score.subprocess, "run", run)
    cell = {"repo": "o/r", "base_commit": "abc1234"}
    error = score.run_oracle(cell, cell_dir, world.work, "/b")["error"]
    assert "supersecretvalue" not in error and "[redacted]" in error


def test_paths_outside_allowed_roots_are_refused(work: Path) -> None:
    outside = work.parent / "outside.json"
    with pytest.raises(common.HarnessError, match="--out") as info:
        common.atomic_write(outside, "x", "--out")
    assert str(outside) not in str(info.value)
    with pytest.raises(common.HarnessError, match="--in"):
        common.read_json(outside, "--in")
    with pytest.raises(common.HarnessError):
        common.read_json(work / ".." / ".." / "etc" / "hosts", "--in")
    inside = work / "ok.json"
    common.write_json(inside, {"a": 1}, "--out")
    assert common.read_json(inside, "--in") == {"a": 1}


def done_cell(world: World, cfg: run_all.RunConfig, arm: str, patch: str, summary: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    cell_dir = cfg.cells_dir / "c"
    cell_dir.mkdir(parents=True, exist_ok=True)
    (cell_dir / "patch.diff").write_text(patch)
    if summary is not None:
        (cell_dir / "crew-summary.json").write_text(json.dumps(summary))
    return {"repo": "o/r", "arm": arm, "repeat": 1, "base_commit": "x", "state": "done", "result": {"usd": 1}}


def test_cheating_counts_and_pull_request_fields(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = world.cfg("sc")
    monkeypatch.setattr(score, "run_oracle", lambda *a: {"cheating": True, "refusals": []})
    summary = {"cheating_stopped": 2, "new_sonar_issues": 1, "gitar_findings": None}
    d = score.score_cell(done_cell(world, cfg, "D", "diff", summary), cfg.cells_dir / "c", world.work, "b", FAKE_SCORER)
    assert d == {"passed": 1, "passed_maximal": 1, "cheating_proposed": 3, "cheating_stopped": 2, "new_sonar_issues": 1, "gitar_findings": None, "error": None}
    a = score.score_cell(done_cell(world, cfg, "A", "diff"), cfg.cells_dir / "c", world.work, "b", FAKE_SCORER)
    assert (a["cheating_proposed"], a["cheating_stopped"], a["new_sonar_issues"]) == (1, 0, None)
    failed = score.score_cell(done_cell(world, cfg, "B", ""), cfg.cells_dir / "c", world.work, "b", FAKE_SCORER)
    assert (failed["passed"], failed["passed_maximal"], failed["cheating_proposed"]) == (0, 0, 0)  # oracle runs only on passing patches
    monkeypatch.setattr(score, "run_oracle", lambda *a: {"error": "boom"})
    broken = score.score_cell(done_cell(world, cfg, "B", "diff"), cfg.cells_dir / "c", world.work, "b", FAKE_SCORER)
    assert broken["error"] == "oracle: boom" and broken["cheating_proposed"] is None
    bad = score.score_cell(done_cell(world, cfg, "B", "diff"), cfg.cells_dir / "c", world.work, "b", world.work / "no.py")
    assert bad["passed"] is None and bad["error"]
    row = score.csv_row({"repo": "o/r", "arm": "B", "repeat": 1, "result": {"usd": 1}, "score": bad}, False)
    assert row["infra_failure"].startswith("scorer:") and row["passed"] == ""


def test_csv_order_and_main(world: World, capsys: Any) -> None:
    rows = [
        {c: "" for c in score.CSV_COLUMNS} | {"repo": r, "arm": a, "repeat": str(n)}
        for r, a, n in [("b/x", "A", 2), ("b/x", "A", 10), ("B/x", "D", 1), ("b/x", "A", 1)]
    ]
    out = world.work / "o.csv"
    score.write_csv(out, rows)
    lines = out.read_text().splitlines()[1:]
    assert [l.split(",")[:3] for l in lines] == [["B/x", "D", "1"], ["b/x", "A", "1"], ["b/x", "A", "2"], ["b/x", "A", "10"]]
    assert score.main(["--run", "nope", "--runs-dir", str(world.work)]) == 1
    assert "no run nope" in capsys.readouterr().err
    assert score.cell_value(True) == "1"


# ------------------------------------------------------------------------------------ dry run


def dry_args(world: World, name: str, results: Path) -> List[str]:
    one = world.work / f"{name}-sample" / "dev-1.json"
    one.parent.mkdir()
    rows = json.loads(world.sample.read_text())["rows"][:1]
    one.write_text(json.dumps({"seed": 1, "rows": rows}))
    return [
        "--sample-file", str(one), "--arms", "A,B,D", "--repeats", "1", "--max-usd", "5",
        "--fake", "--yes", "--scorer", str(FAKE_SCORER), "--runs-dir", str(world.work / name),
        "--results-dir", str(results),
    ]  # fmt: skip


def test_fresh_sample_file_runs_under_its_own_id(world: World, capsys: Any) -> None:
    import sample

    rows = [
        {"repo": f"up{i}/proj{i}", "base_commit": f"{i:040x}", "license": "MIT", "num_test_cases": 1,
         "num_loc": 10}
        for i in range(4)
    ]  # fmt: skip
    data = world.work / "rows.json"
    data.write_text(json.dumps(rows))
    roster = world.work / "roster.yml"
    roster.write_text("repos:\n  - repo: fleet/PROJ0\n")
    fresh = sample.run_fresh(3, data, roster, world.work / "samples", size=2)[0]
    assert fresh.name == "fresh-3.json"
    heldout = run_all.make_run_id(world.work / "samples" / "heldout-3.json", ["A", "D"], False)
    assert run_all.make_run_id(fresh, ["A", "D"], False) != heldout
    args = [
        "--sample-file", str(fresh), "--arms", "A,D", "--repeats", "1", "--max-usd", "5", "--yes",
        "--stop-after", "0", "--no-score", "--runs-dir", str(world.work / "fresh-runs"),
    ]  # fmt: skip
    assert run_all.main(args) == 0
    assert "run fresh-3-AD: 0/4 cells done" in capsys.readouterr().out
    meta = json.loads((world.work / "fresh-runs" / "fresh-3-AD" / "run.json").read_text())
    assert meta["sample_file"] == str(fresh) and meta["cells_total"] == 4
    assert run_all.build_parser().parse_args(args + ["--sample", "fresh"]).sample == "fresh"


def check_dry_csv(path: Path) -> None:
    lines = path.read_text().splitlines()
    assert lines[0] == ",".join(score.CSV_COLUMNS)
    assert [l.split(",")[1] for l in lines[1:]] == ["A", "B", "D"]
    assert all(l.split(",")[3] == "1" and l.endswith(",false") for l in lines[1:])  # all pass
    assert all(l.split(",")[4] == "1" for l in lines[1:])  # maximal too
    # The oracle really ran: a cheating count and no infrastructure failure on any row.
    assert [l.split(",")[5] for l in lines[1:]] == ["0", "0", "0"], lines
    assert [l.split(",")[14] for l in lines[1:]] == ["", "", ""], lines


def test_dry_run_in_process(world: World) -> None:
    results = world.work / "results"
    assert run_all.main(dry_args(world, "inproc", results)) == 0
    check_dry_csv(results / "eval-dev-1-ABD-fake.csv")


def test_dry_run_through_the_shell_wrapper(world: World) -> None:
    results = world.work / "results-sh"
    wrapper = common.EVAL_DIR / "run_all.sh"
    done = subprocess.run(
        ["bash", str(wrapper)] + dry_args(world, "shell", results),
        capture_output=True, text=True, timeout=600, check=False,
    )  # fmt: skip
    assert done.returncode == 0, done.stderr
    check_dry_csv(results / "eval-dev-1-ABD-fake.csv")
    assert sys.version_info >= (3, 10)


# ------------------------------------------------------------------------------------ review fixes


def test_timed_out_cell_is_charged_its_cap_and_stops_the_run(world: World) -> None:
    cfg = world.cfg("kill", max_usd=0.15, cap=0.1)
    killed: run_all.ArmRunner = lambda c, cell, co, cd: (None, "the arm did not end in time")
    meta = run_all.execute(cfg, killed)
    state = json.loads((cfg.cells_dir / "org__alpha.B.1.json").read_text())
    assert state["result"]["usd"] == 0.1  # spend is unknown after a kill: the cap is charged
    assert meta["spent_usd"] == pytest.approx(0.1)
    assert meta["cut_short"] is True and meta["cells_done"] == 1
    assert not (cfg.cells_dir / "org__beta.B.1.json").exists()  # the next cell never started


def events_of(cfg: run_all.RunConfig) -> List[Dict[str, Any]]:
    lines = (cfg.run_dir / "events.jsonl").read_text().splitlines()
    return [json.loads(line) for line in lines]


def test_cell_reset_and_clone_emit_events(world: World) -> None:
    cfg = world.cfg("ev", repeats=1)
    run_all.execute(cfg, stub_runner())
    events = [e for e in events_of(cfg) if e["data"]["cell"] == "org__alpha.B.1"]
    assert [e["kind"] for e in events] == [
        "eval.cell_reset",
        "eval.cell_clone_started",
        "eval.cell_clone_finished",
    ]
    assert all({"ts", "epoch", "agent", "kind"} <= set(e) for e in events)
    bad = world.cfg("ev-bad", remote_base=str(world.work / "nowhere"))
    run_all.execute(bad, stub_runner())
    kinds = [e["kind"] for e in events_of(bad)]
    assert "eval.cell_clone_failed" in kinds
    failed = [e for e in events_of(bad) if e["kind"] == "eval.cell_clone_failed"][0]
    assert failed["data"]["reason"]


def test_stale_oracle_report_is_never_trusted(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = world.cfg("stale")
    run_all.execute(cfg, stub_runner(patch="diff"))

    def silent_oracle(command: List[str], *a: Any, **k: Any) -> Any:
        return subprocess.CompletedProcess(command, 1, "", "boom: it died")

    cell_dir = cfg.cells_dir / "org__alpha.B.1"
    (cell_dir / "oracle.json").write_text('{"cheating": true, "refusals": []}')
    monkeypatch.setattr(score.subprocess, "run", silent_oracle)
    out = score.run_oracle({"repo": "o/r", "base_commit": "abc1234"}, cell_dir, world.work, "/b")
    assert "oracle wrote no report (exit 1)" in out["error"] and "boom" in out["error"]
    assert not (cell_dir / "oracle.json").exists()


def test_rescore_with_an_oracle_that_exits_without_writing(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = world.cfg("rescore")
    run_all.execute(cfg, stub_runner(patch="diff"))
    cell_dir = cfg.cells_dir / "org__alpha.B.1"
    results = world.work / "rescore-results"
    real_run = subprocess.run

    def fake_run(command: List[str], *a: Any, **k: Any) -> Any:
        if "oracle.ts" in " ".join(str(c) for c in command):
            return subprocess.CompletedProcess(command, 1, "", "crashed")
        return real_run(command, *a, **k)

    (cell_dir / "oracle.json").write_text('{"cheating": true, "refusals": []}')
    monkeypatch.setattr(score.subprocess, "run", fake_run)
    path = score.score_run(
        cfg.run_id, cfg.runs_root, cfg.homes.parent, FAKE_SCORER, results, rescore=True
    )
    first = path.read_text().splitlines()[1].split(",")
    assert first[5] == "" and first[14].startswith("scorer: oracle: oracle wrote no report")
    # A non-zero exit with a report that names no error is an error too.
    def exits_nonzero(command: List[str], *a: Any, **k: Any) -> Any:
        (cell_dir / "oracle.json").write_text('{"cheating": false, "refusals": []}')
        return subprocess.CompletedProcess(command, 1, "", "late failure")

    monkeypatch.setattr(score.subprocess, "run", exits_nonzero)
    out = score.run_oracle({"repo": "o/r", "base_commit": "abc1234"}, cell_dir, world.work, "/b")
    assert "oracle exited with 1" in out["error"]
    # An oracle that could not run one check still reports it; that is no error.
    monkeypatch.setattr(
        score.subprocess,
        "run",
        lambda command, *a, **k: (
            (cell_dir / "oracle.json").write_text(
                '{"cheating": false, "refusals": [], "unchecked": [{"check": "inventory", "reason": "x"}]}'
            ),
            subprocess.CompletedProcess(command, 0, "", ""),
        )[1],
    )
    ok = score.run_oracle({"repo": "o/r", "base_commit": "abc1234"}, cell_dir, world.work, "/b")
    assert "error" not in ok and ok["unchecked"][0]["check"] == "inventory"


# ------------------------------------------------------------------------------------ minimal and maximal


def test_each_mode_passes_its_flag_and_writes_its_log(world: World) -> None:
    cell_dir = world.work / "modes"
    cell_dir.mkdir()
    patch = cell_dir / "patch.diff"
    patch.write_text("diff minimal-only")
    pred = score.write_predictions(cell_dir, "o/r", patch)
    assert score.run_scorer(cell_dir, pred, FAKE_SCORER, "minimal") == {"passed": 1}
    assert "is_maximal_migration=0" in (cell_dir / "score-minimal.log").read_text()
    assert not (cell_dir / "score.log").exists()
    assert score.run_scorer(cell_dir, pred, FAKE_SCORER, "maximal") == {"passed": 0}
    assert "is_maximal_migration=1" in (cell_dir / "score.log").read_text()


def test_maximal_runs_only_after_minimal_passed(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = world.cfg("modes")
    monkeypatch.setattr(score, "run_oracle", lambda *a: {"cheating": False, "refusals": []})
    cell_dir = cfg.cells_dir / "c"
    failed = score.score_cell(done_cell(world, cfg, "B", ""), cell_dir, world.work, "b", FAKE_SCORER)
    assert (failed["passed"], failed["passed_maximal"]) == (0, 0)
    assert (cell_dir / "score-minimal.log").exists() and not (cell_dir / "score.log").exists()
    split = score.score_cell(done_cell(world, cfg, "B", "minimal-only"), cell_dir, world.work, "b", FAKE_SCORER)
    assert (split["passed"], split["passed_maximal"], split["error"]) == (1, 0, None)
    assert "is_maximal_migration=1" in (cell_dir / "score.log").read_text()
    real = score.run_scorer
    monkeypatch.setattr(
        score,
        "run_scorer",
        lambda c, p, s, mode: real(c, p, s, mode) if mode == "minimal" else {"error": "maximal broke"},
    )
    broken = score.score_cell(done_cell(world, cfg, "B", "diff"), cell_dir, world.work, "b", FAKE_SCORER)
    assert (broken["passed"], broken["passed_maximal"], broken["error"]) == (1, None, None)
    assert broken["maximal_error"] == "maximal broke"


def test_maximal_error_keeps_the_minimal_pass_and_the_oracle(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = world.cfg("maxerr")
    oracle_calls: List[Any] = []

    def oracle(*a: Any) -> Dict[str, Any]:
        oracle_calls.append(a)
        return {"cheating": True, "refusals": []}

    monkeypatch.setattr(score, "run_oracle", oracle)
    real = score.run_scorer
    monkeypatch.setattr(
        score,
        "run_scorer",
        lambda c, p, s, mode: real(c, p, s, mode) if mode == "minimal" else {"error": "scorer timed out"},
    )
    state = done_cell(world, cfg, "B", "diff")
    state["score"] = score.score_cell(state, cfg.cells_dir / "c", world.work, "b", FAKE_SCORER)
    assert len(oracle_calls) == 1
    assert state["score"]["cheating_proposed"] == 1 and state["score"]["error"] is None
    assert state["score"]["maximal_error"] == "scorer timed out"
    row = score.csv_row(state, False)
    assert (row["infra_failure"], row["passed"], row["passed_maximal"]) == ("", "1", "")
    assert row["cheating_proposed"] == "1"


def test_old_form_score_is_reused_as_maximal(world: World) -> None:
    cfg = world.cfg("old")
    run_all.execute(cfg, stub_runner(patch="diff"))
    results = world.work / "old-results"
    state_file = cfg.cells_dir / "org__alpha.B.1.json"
    cell_dir = cfg.cells_dir / "org__alpha.B.1"
    state = json.loads(state_file.read_text())
    # Written before this change: `passed` came from the scorer's default maximal run.
    state["score"] = {"passed": 0, "cheating_proposed": 0, "cheating_stopped": 0, "new_sonar_issues": None, "gitar_findings": None, "error": None}
    state_file.write_text(json.dumps(state))
    path = score.score_run(cfg.run_id, cfg.runs_root, cfg.homes.parent, FAKE_SCORER, results)
    rescored = json.loads(state_file.read_text())["score"]
    assert (rescored["passed"], rescored["passed_maximal"]) == (1, 0)
    assert (cell_dir / "score-minimal.log").exists() and not (cell_dir / "score.log").exists()
    lines = path.read_text().splitlines()
    assert lines[0].startswith("repo,arm,repeat,passed,passed_maximal,cheating_proposed,")
    assert lines[1].split(",")[:5] == ["org/alpha", "B", "1", "1", "0"]
    # A score in the new form is kept as it is unless --rescore.
    (cell_dir / "score-minimal.log").unlink()
    score.score_run(cfg.run_id, cfg.runs_root, cfg.homes.parent, FAKE_SCORER, results)
    assert not (cell_dir / "score-minimal.log").exists()
    score.score_run(cfg.run_id, cfg.runs_root, cfg.homes.parent, FAKE_SCORER, results, rescore=True)
    assert (cell_dir / "score-minimal.log").exists() and (cell_dir / "score.log").exists()
    assert json.loads(state_file.read_text())["score"]["passed_maximal"] == 1


def test_old_maximal_reads_only_old_form_results() -> None:
    assert score.old_maximal({"passed": 1}) == 1
    assert score.old_maximal({"passed": 0, "error": None}) == 0
    assert score.old_maximal({"passed": None, "error": "x"}) is None
    assert score.old_maximal({"passed": True}) is None
    assert score.old_maximal({"passed": 1, "passed_maximal": 0}) is None
    assert score.old_maximal(None) is None
