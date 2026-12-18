"""Run every cell (repository, arm, repeat) of an evaluation, resumably, under a cost cap."""
from __future__ import annotations

import argparse
import datetime
import json
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import common
from common import HarnessError, atomic_write, read_json, write_json

DEFAULT_TIME_LIMIT_MIN = 30  # the Migrator's own limit (MIGRATOR_TIMEOUT_S = 1800)
CLONE_TIMEOUT_S = 600
GIT_TIMEOUT_S = 120
# Output of one git call is a few lines; of an arm, kept only as a log tail.
OUTPUT_LIMIT = 64 * 1024
ARM_GRACE_S = 600
ARM_SCRIPTS = {"A": "codemod.ts", "B": "tirion.ts", "D": "crew.ts"}
FAKE_FLEET_ORG = "fleet"
FIXED_DATE = "2026-01-01T00:00:00+0000"
SECRET_WORDS = ("TOKEN", "KEY", "SECRET", "PASSWORD")

ArmRunner = Callable[["RunConfig", Dict[str, Any], Path, Path], Tuple[Optional[int], str]]


@dataclass
class RunConfig:
    sample_file: Path
    arms: List[str]
    repeats: int
    max_usd: float
    cap: float
    fake: bool = False
    yes: bool = False
    from_night: Optional[Path] = None
    time_limit_min: int = DEFAULT_TIME_LIMIT_MIN
    runs_root: Path = field(default_factory=common.runs_root)
    home_root: Optional[Path] = None
    remote_base: str = "https://github.com"
    run_date: Optional[str] = None
    stop_after: Optional[int] = None
    run_id: str = ""

    def __post_init__(self) -> None:
        if not self.run_id:
            self.run_id = make_run_id(self.sample_file, self.arms, self.fake)
        if self.home_root is None:
            self.home_root = common.sunset_home() / "eval"

    @property
    def run_dir(self) -> Path:
        return self.runs_root / self.run_id

    @property
    def cells_dir(self) -> Path:
        return self.run_dir / "cells"

    @property
    def homes(self) -> Path:
        assert self.home_root is not None
        return self.home_root / self.run_id


def make_run_id(sample_file: Path, arms: List[str], fake: bool) -> str:
    """From the sample file and the arm list, so the same command continues the same run."""
    return f"{sample_file.stem}-{''.join(arms)}" + ("-fake" if fake else "")


def redact_text(text: str) -> str:
    out = text
    for name, value in os.environ.items():
        if value and len(value) >= 8 and any(word in name.upper() for word in SECRET_WORDS):
            out = out.replace(value, "[redacted]")
    return out


def run_git(args: List[str], cwd: Optional[Path] = None, timeout: int = GIT_TIMEOUT_S) -> str:
    """One git call: argument list, a timeout, no prompts. Raises HarnessError with git's first line."""
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GIT_CONFIG_NOSYSTEM="1")
    command = ["git", "-c", "protocol.file.allow=always", "-c", "core.hooksPath=/dev/null"] + args
    try:
        done = subprocess.run(
            command,
            cwd=str(cwd) if cwd else None,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise HarnessError(f"git {args[0]} timed out after {timeout} s") from error
    if done.returncode != 0:
        first = (done.stderr or "").strip().splitlines()[:1]
        raise HarnessError(f"git {args[0]} failed: {redact_text(first[0]) if first else done.returncode}")
    return done.stdout


def inside(path: Path, root: Path) -> bool:
    return path.resolve().is_relative_to(root.resolve())


def wipe(path: Path, root: Path) -> None:
    """Remove a folder this harness made; refuses anything outside `root`."""
    if not inside(path, root):
        raise HarnessError(f"refusing to remove {path}: outside {root}")
    if path.exists():
        shutil.rmtree(path)


# ----------------------------------------------------------------------------- fake remote


FIXTURE_FILES = {
    "pom.xml": (
        '<project xmlns="http://maven.apache.org/POM/4.0.0">\n'
        "  <modelVersion>4.0.0</modelVersion>\n"
        "  <groupId>fake</groupId><artifactId>tiny</artifactId><version>1</version>\n"
        "  <properties>\n"
        "    <maven.compiler.source>1.8</maven.compiler.source>\n"
        "    <maven.compiler.target>1.8</maven.compiler.target>\n"
        "  </properties>\n"
        "</project>\n"
    ),
    "src/main/java/Foo.java": "class Foo {}\n",
    "src/test/java/FooTest.java": (
        "import org.junit.Test;\n"
        "import static org.junit.Assert.assertEquals;\n"
        "public class FooTest {\n"
        "  @Test public void adds() { assertEquals(2, 1 + 1); }\n"
        "}\n"
    ),
}


def setup_fake_remote(base: Path, repos: List[str]) -> Dict[str, str]:
    """A tiny Maven repository per sample repo and a bare fork of it; returns each base commit.

    Idempotent, and deterministic: the commit dates are fixed.
    """
    commits: Dict[str, str] = {}
    env_dates = {
        "GIT_AUTHOR_DATE": FIXED_DATE,
        "GIT_COMMITTER_DATE": FIXED_DATE,
        "GIT_AUTHOR_NAME": "fake",
        "GIT_AUTHOR_EMAIL": "fake@example.invalid",
        "GIT_COMMITTER_NAME": "fake",
        "GIT_COMMITTER_EMAIL": "fake@example.invalid",
    }
    for repo in repos:
        owner, name = repo.split("/", 1)
        upstream = base / owner / name
        fork = base / FAKE_FLEET_ORG / name
        if not upstream.exists():
            upstream.mkdir(parents=True)
            for rel, text in FIXTURE_FILES.items():
                target = upstream / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            previous = dict(os.environ)
            os.environ.update(env_dates)
            try:
                run_git(["init", "--quiet", "--initial-branch=main"], cwd=upstream)
                run_git(["add", "-A"], cwd=upstream)
                run_git(["commit", "--quiet", "-m", "Base"], cwd=upstream)
            finally:
                os.environ.clear()
                os.environ.update(previous)
        if not fork.exists():
            fork.parent.mkdir(parents=True, exist_ok=True)
            run_git(["clone", "--quiet", "--bare", str(upstream), str(fork)])
        commits[repo] = run_git(["rev-parse", "HEAD"], cwd=upstream).strip()
    return commits


# ----------------------------------------------------------------------------- planning


def load_sample(path: Path) -> Dict[str, Any]:
    sample = read_json(path)
    if not isinstance(sample, dict) or not isinstance(sample.get("rows"), list):
        raise HarnessError("the sample file has no `rows`")
    return sample


def plan_cells(cfg: RunConfig, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    cells = []
    for row in sorted(rows, key=lambda r: str(r["repo"])):
        for arm in cfg.arms:
            for repeat in range(1, cfg.repeats + 1):
                cells.append(
                    {
                        "repo": row["repo"],
                        "base_commit": row["base_commit"],
                        "arm": arm,
                        "repeat": repeat,
                        "name": common.cell_name(row["repo"], arm, repeat),
                    }
                )
    return cells


def cell_file(cfg: RunConfig, cell: Dict[str, Any]) -> Path:
    return cfg.cells_dir / f"{cell['name']}.json"


def read_state(cfg: RunConfig, cell: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    path = cell_file(cfg, cell)
    if not path.exists():
        return None
    state = read_json(path)
    return state if isinstance(state, dict) else None


def is_done(cfg: RunConfig, cell: Dict[str, Any]) -> bool:
    state = read_state(cfg, cell)
    return state is not None and state.get("state") == "done"


def cell_cap(cfg: RunConfig, cell: Dict[str, Any]) -> float:
    """What one more cell may cost at most: nothing for the codemod arm and for a night read back."""
    if cell["arm"] == "A":
        return 0.0
    if cell["arm"] == "D" and cfg.from_night is not None and cell["repeat"] == 1:
        return 0.0
    return cfg.cap


def spent_usd(cfg: RunConfig, cells: List[Dict[str, Any]]) -> float:
    total = 0.0
    for cell in cells:
        state = read_state(cfg, cell)
        if state and state.get("state") == "done":
            total += float(state.get("result", {}).get("usd") or 0.0)
    return total


# ----------------------------------------------------------------------------- one cell


def arm_command(cfg: RunConfig, cell: Dict[str, Any], checkout: Path, cell_dir: Path) -> List[str]:
    script = common.EVAL_DIR / "arms" / ARM_SCRIPTS[cell["arm"]]
    command = [
        "pnpm",
        "exec",
        "tsx",
        str(script),
        "--repo",
        cell["repo"],
        "--base-commit",
        cell["base_commit"],
        "--cell-dir",
        str(cell_dir),
        "--cap",
        str(cfg.cap),
        "--time-limit-min",
        str(cfg.time_limit_min),
        "--remote-base",
        cfg.remote_base,
        "--run-date",
        cfg.run_date or "",
    ]
    if cell["arm"] != "D":
        command += ["--checkout", str(checkout)]
    if cfg.fake:
        command.append("--fake")
    if cell["arm"] == "D" and cfg.from_night is not None and cell["repeat"] == 1:
        command += ["--from-night", str(cfg.from_night)]
    return command


def subprocess_arm_runner(
    cfg: RunConfig, cell: Dict[str, Any], checkout: Path, cell_dir: Path
) -> Tuple[Optional[int], str]:
    """Runs the arm's TS entry; returns its exit code (None on timeout) and a log tail."""
    home = cfg.homes / cell["name"]
    env = dict(os.environ, SUNSET_HOME=str(home), REPO_BUDGET_USD=str(cfg.cap))
    try:
        done = subprocess.run(
            arm_command(cfg, cell, checkout, cell_dir),
            cwd=str(common.REPO_ROOT),
            env=env,
            capture_output=True,
            text=True,
            timeout=cfg.time_limit_min * 60 + ARM_GRACE_S,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return None, "the arm did not end within its time limit and grace"
    return done.returncode, redact_text((done.stdout + done.stderr)[-OUTPUT_LIMIT:])


def infra_result(cell_dir: Path, reason: str) -> Dict[str, Any]:
    result = {
        "diff_path": str(cell_dir / "patch.diff"),
        "usd": 0,
        "tokens_in": 0,
        "tokens_out": 0,
        "minutes": 0,
        "needs_person": False,
        "infra_failure": reason,
        "notes": "",
    }
    atomic_write(cell_dir / "patch.diff", "")
    write_json(cell_dir / "result.json", result)
    return result


def emit_event(cfg: RunConfig, cell: Dict[str, Any], kind: str, **data: Any) -> None:
    """Appends one CrewEvent of this harness to the run's `events.jsonl`; the cell id names the cell."""
    event: Dict[str, Any] = {
        "ts": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        "epoch": cfg.run_date or "",
        "agent": "controller",
        "kind": f"eval.{kind}",
        "repo": cell["repo"],
        "data": dict(data, cell=cell["name"], arm=cell["arm"], repeat=cell["repeat"]),
    }
    cfg.run_dir.mkdir(parents=True, exist_ok=True)
    with open(cfg.run_dir / "events.jsonl", "a", encoding="utf-8") as handle:
        handle.write(json.dumps(event, sort_keys=True) + "\n")


def run_cell(cfg: RunConfig, cell: Dict[str, Any], runner: ArmRunner) -> Dict[str, Any]:
    name = cell["name"]
    cell_dir = cfg.cells_dir / name
    home = cfg.homes / name
    # A cell that was running when the process died starts again from a clean checkout.
    emit_event(cfg, cell, "cell_reset")
    wipe(cell_dir, cfg.runs_root)
    wipe(home, cfg.homes)
    cell_dir.mkdir(parents=True)
    home.mkdir(parents=True)
    state: Dict[str, Any] = {
        "repo": cell["repo"],
        "arm": cell["arm"],
        "repeat": cell["repeat"],
        "base_commit": cell["base_commit"],
        "state": "running",
    }
    write_json(cell_file(cfg, cell), state)
    # The crew's guard only resets and cleans worktrees below SUNSET_HOME/worktrees.
    checkout = home / "worktrees" / "repo"
    checkout.parent.mkdir(parents=True, exist_ok=True)
    result: Optional[Dict[str, Any]] = None
    if cell["arm"] != "D":
        emit_event(cfg, cell, "cell_clone_started")
        try:
            run_git(
                ["clone", "--quiet", f"{cfg.remote_base}/{cell['repo']}", str(checkout)],
                timeout=CLONE_TIMEOUT_S,
            )
            run_git(["checkout", "--quiet", "--detach", cell["base_commit"]], cwd=checkout)
            emit_event(cfg, cell, "cell_clone_finished")
        except HarnessError as error:
            emit_event(cfg, cell, "cell_clone_failed", reason=redact_text(str(error)))
            result = infra_result(cell_dir, f"clone failed: {error}")
    if result is None:
        code, log = runner(cfg, cell, checkout, cell_dir)
        atomic_write(cell_dir / "arm.log", log)
        result_file = cell_dir / "result.json"
        if code is None:
            result = infra_result(cell_dir, log)
            # The arm was killed at its timeout, so what it spent is unknown: charge the whole cap.
            result["usd"] = cell_cap(cfg, cell)
            write_json(result_file, result)
        elif not result_file.exists():
            result = infra_result(cell_dir, f"the arm wrote no result.json (exit {code})")
        else:
            result = read_json(result_file)
            if not (cell_dir / "patch.diff").exists():
                atomic_write(cell_dir / "patch.diff", "")
    state.update({"state": "done", "result": result})
    write_json(cell_file(cfg, cell), state)
    return result


# ----------------------------------------------------------------------------- the run


def confirm(cells_left: List[Dict[str, Any]], cfg: RunConfig, stream: Any = None) -> None:
    """Prints the highest possible cost; asks, or needs `--yes` without a terminal."""
    worst = sum(cell_cap(cfg, c) for c in cells_left)
    print(
        f"{len(cells_left)} cells left; highest possible cost ${worst:.2f} "
        f"(per-repository cap ${cfg.cap:.2f}, hard cap for the run ${cfg.max_usd:.2f})"
    )
    if cfg.yes or not cells_left:
        return
    stdin = stream if stream is not None else sys.stdin
    if not stdin.isatty():
        raise HarnessError("no terminal to ask on: pass --yes to run unattended")
    if input("Start? [y/N] ").strip().lower() not in ("y", "yes"):
        raise HarnessError("not confirmed")


def execute(cfg: RunConfig, runner: ArmRunner = subprocess_arm_runner) -> Dict[str, Any]:
    sample = load_sample(cfg.sample_file)
    rows = list(sample["rows"])
    cfg.run_dir.mkdir(parents=True, exist_ok=True)
    meta_file = cfg.run_dir / "run.json"
    previous = read_json(meta_file) if meta_file.exists() else {}
    cfg.run_date = (
        previous.get("run_date")
        or cfg.run_date
        or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    )
    if cfg.fake and cfg.remote_base == "https://github.com":
        cfg.remote_base = str(cfg.homes / "fake-remote")
    if cfg.fake:
        commits = setup_fake_remote(Path(cfg.remote_base), [str(r["repo"]) for r in rows])
        rows = [dict(r, base_commit=commits[str(r["repo"])]) for r in rows]
    cells = plan_cells(cfg, rows)
    left = [c for c in cells if not is_done(cfg, c)]
    confirm(left, cfg)
    meta: Dict[str, Any] = {
        "run_id": cfg.run_id,
        "sample": sample.get("seed"),
        "sample_file": str(cfg.sample_file),
        "arms": cfg.arms,
        "repeats": cfg.repeats,
        "max_usd": cfg.max_usd,
        "repo_cap_usd": cfg.cap,
        "fake": cfg.fake,
        "run_date": cfg.run_date,
        "remote_base": cfg.remote_base,
        "cut_short": False,
        "cut_short_reason": None,
    }
    started = 0
    stopped = False
    for cell in left:
        spent = spent_usd(cfg, cells)
        cap = cell_cap(cfg, cell)
        if spent + cap > cfg.max_usd:
            meta["cut_short"] = True
            meta["cut_short_reason"] = (
                f"--max-usd {cfg.max_usd:.2f}: spent ${spent:.2f} plus one more cell's cap "
                f"${cap:.2f} would pass it"
            )
            break
        if cfg.stop_after is not None and started >= cfg.stop_after:
            stopped = True
            break
        run_cell(cfg, cell, runner)
        started += 1
    meta["stopped"] = stopped
    meta["spent_usd"] = spent_usd(cfg, cells)
    meta["cells_total"] = len(cells)
    meta["cells_done"] = sum(1 for c in cells if is_done(cfg, c))
    write_json(meta_file, meta)
    return meta


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--arms", required=True)
    parser.add_argument("--repeats", required=True, type=int)
    parser.add_argument("--max-usd", required=True, type=float)
    parser.add_argument("--sample", choices=["heldout", "dev"], default="heldout")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--sample-file", type=Path, default=None)
    parser.add_argument("--yes", action="store_true")
    parser.add_argument("--fake", action="store_true")
    parser.add_argument("--from-night", type=Path, default=None)
    parser.add_argument("--time-limit-min", type=int, default=DEFAULT_TIME_LIMIT_MIN)
    parser.add_argument("--runs-dir", type=Path, default=None)
    parser.add_argument("--remote-base", default=None)
    parser.add_argument("--run-date", default=None)
    parser.add_argument("--stop-after", type=int, default=None, help="test hook: stop after N cells")
    parser.add_argument("--scorer", type=Path, default=None, help="stand-in for run_eval.py (tests)")
    parser.add_argument("--no-score", action="store_true")
    parser.add_argument("--results-dir", type=Path, default=None)
    parser.add_argument("--run-id", default="", help="default: from the sample file and the arms")
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.repeats < 1:
            raise HarnessError("--repeats must be at least 1")
        if args.max_usd <= 0:
            raise HarnessError("--max-usd must be positive")
        sample_file = args.sample_file or common.EVAL_DIR / "samples" / f"{args.sample}-{args.seed}.json"
        cfg = RunConfig(
            sample_file=sample_file,
            arms=common.parse_arms(args.arms),
            repeats=args.repeats,
            max_usd=args.max_usd,
            cap=common.repo_cap_usd(),
            fake=args.fake,
            yes=args.yes,
            from_night=args.from_night,
            time_limit_min=args.time_limit_min,
            run_date=args.run_date,
            stop_after=args.stop_after,
            run_id=args.run_id,
            **({"runs_root": args.runs_dir} if args.runs_dir else {}),
            **({"remote_base": args.remote_base} if args.remote_base else {}),
        )
        meta = execute(cfg)
        print(
            f"run {cfg.run_id}: {meta['cells_done']}/{meta['cells_total']} cells done, "
            f"spent ${meta['spent_usd']:.2f}"
            + (f", CUT SHORT ({meta['cut_short_reason']})" if meta["cut_short"] else "")
        )
        if args.no_score or meta["stopped"]:
            return 0
        import score

        csv_path = score.score_run(
            cfg.run_id,
            runs_root=cfg.runs_root,
            home_root=cfg.homes.parent,
            scorer=args.scorer,
            results_dir=args.results_dir,
        )
        print(f"wrote {csv_path}")
    except (HarnessError, OSError, ValueError) as error:
        print(f"run_all: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
