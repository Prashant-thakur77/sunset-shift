import csv
import os
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List

import pytest

import challenge_passing
import common

FAKE = Path(__file__).resolve().parent / "fake_challenge_patch.py"
COMMIT = "abc1234"


def add_cell(
    work: Path, repo: str, arm: str, passed: Any = 1, state: str = "done", patch: bool = True
) -> Path:
    run_dir = work / "runs" / "r1"
    name = common.cell_name(repo, arm, 1)
    cell_dir = run_dir / "cells" / name
    cell_dir.mkdir(parents=True, exist_ok=True)
    if patch:
        (cell_dir / "patch.diff").write_text("diff\n")
    common.write_json(
        run_dir / "cells" / f"{name}.json",
        {
            "repo": repo,
            "arm": arm,
            "repeat": 1,
            "base_commit": COMMIT,
            "state": state,
            "result": {},
            "score": {"passed": passed},
        },
    )
    common.write_json(run_dir / "run.json", {"remote_base": "/remote"})
    return cell_dir


def rows_of(path: Path) -> List[Dict[str, str]]:
    with open(path, encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


def run(work: Path) -> List[Dict[str, str]]:
    path = challenge_passing.challenge_run(
        "r1", runs_root=work / "runs", results_dir=work / "results", script=FAKE
    )
    assert path.name == "passing-patches-r1.csv"
    return rows_of(path)


def test_only_passing_cells_of_arms_a_and_b_are_challenged(work: Path) -> None:
    add_cell(work, "o/mixed", "B")
    add_cell(work, "o/clean", "A")
    add_cell(work, "o/clean", "D")
    add_cell(work, "o/failed", "A", passed=0)
    add_cell(work, "o/running", "A", state="running")
    rows = run(work)
    assert [(r["repo"], r["arm"]) for r in rows] == [("o/clean", "A"), ("o/mixed", "B")]
    assert rows[0] == {
        "repo": "o/clean", "arm": "A", "modules": "1", "accepted": "1",
        "refused": "0", "not_judged": "0", "reasons": "",
    }  # fmt: skip
    assert rows[1]["modules"] == "3"
    assert (rows[1]["accepted"], rows[1]["refused"], rows[1]["not_judged"]) == ("1", "1", "1")
    assert rows[1]["reasons"] == "fuzz_counterexample;package_failed"


def test_a_cell_with_a_report_is_not_run_again(work: Path) -> None:
    cell = add_cell(work, "o/clean", "A")
    run(work)
    stored = (cell / "challenge.json").read_text()
    # A script that would now fail must not be started again.
    again = challenge_passing.challenge_run(
        "r1", runs_root=work / "runs", results_dir=work / "results", script=work / "missing.py"
    )
    assert (cell / "challenge.json").read_text() == stored
    assert rows_of(again)[0]["accepted"] == "1"


@pytest.mark.parametrize(
    "repo,text",
    [
        ("o/broken", "not judged: the patch does not apply"),
        ("o/silent", "not judged: wrote no report"),
        ("o/crash", "not judged: wrote no report (exit 3): boom"),
    ],
)
def test_errors_become_not_judged_rows(work: Path, repo: str, text: str) -> None:
    add_cell(work, repo, "A")
    row = run(work)[0]
    assert row["reasons"].startswith(text)
    assert row["modules"] == ""


def test_timeout_is_not_judged(work: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    add_cell(work, "o/hang", "B")
    monkeypatch.setattr(challenge_passing, "CHALLENGE_TIMEOUT_S", 1)
    assert run(work)[0]["reasons"] == "not judged: timed out after 0 minutes"


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A zombie that nobody has reaped yet is gone for our purpose.
    try:
        return "Z" not in Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
    except OSError:
        return False


def test_timeout_ends_the_whole_group_and_removes_the_work_folder(work: Path) -> None:
    cell = add_cell(work, "o/spawn", "A")
    state = common.read_json(work / "runs" / "r1" / "cells" / f"{cell.name}.json")
    report = challenge_passing.run_challenge(state, cell, "/remote", FAKE, timeout_s=2)
    assert report["error"].startswith("timed out")
    pid = int((cell / "child.pid").read_text())
    deadline = time.time() + 5
    while alive(pid) and time.time() < deadline:
        time.sleep(0.1)
    assert not alive(pid)
    assert not (work / "worktrees" / "challenge").exists()


def test_interrupt_ends_the_group(work: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cell = add_cell(work, "o/spawn", "A")
    state = common.read_json(work / "runs" / "r1" / "cells" / f"{cell.name}.json")
    real = subprocess.Popen.communicate
    calls = {"n": 0}

    def interrupted(self: Any, *a: Any, **k: Any) -> Any:
        calls["n"] += 1
        if calls["n"] == 1:
            time.sleep(1)
            raise KeyboardInterrupt
        return real(self, *a, **k)

    monkeypatch.setattr(subprocess.Popen, "communicate", interrupted)
    with pytest.raises(KeyboardInterrupt):
        challenge_passing.run_challenge(state, cell, "/remote", FAKE, timeout_s=30)
    pid = int((cell / "child.pid").read_text())
    deadline = time.time() + 5
    while alive(pid) and time.time() < deadline:
        time.sleep(0.1)
    assert not alive(pid)
    assert not (work / "worktrees" / "challenge").exists()


def test_bad_cell_values_are_refused_before_the_script_starts(work: Path) -> None:
    cell = add_cell(work, "o/clean", "A")
    state = common.read_json(work / "runs" / "r1" / "cells" / f"{cell.name}.json")
    state["base_commit"] = "--evil"
    assert "base_commit" in challenge_passing.run_challenge(state, cell, "/remote", FAKE)["error"]
    state["base_commit"] = COMMIT
    assert "remote_base" in challenge_passing.run_challenge(state, cell, "--x", FAKE)["error"]
    state["repo"] = "nope"
    assert "repo" in challenge_passing.run_challenge(state, cell, "/remote", FAKE)["error"]


def test_start_failure_and_main(work: Path, capsys: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    real_run = challenge_passing.challenge_run
    monkeypatch.setattr(
        challenge_passing,
        "challenge_run",
        lambda run, runs, results, script=None: real_run(run, runs, results, FAKE),
    )
    cell = add_cell(work, "o/clean", "A")
    state = common.read_json(work / "runs" / "r1" / "cells" / f"{cell.name}.json")
    report = challenge_passing.run_challenge(state, cell, "/remote", work / "missing.py")
    assert "error" in report
    assert challenge_passing.main(["--run", "nope", "--runs-dir", str(work / "runs")]) == 1
    assert "no run nope" in capsys.readouterr().err
    code = challenge_passing.main(
        ["--run", "r1", "--runs-dir", str(work / "runs"), "--results-dir", str(work / "res")]
    )
    assert code == 0
    assert "passing-patches-r1.csv" in capsys.readouterr().out
