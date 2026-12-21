"""Score a run with MigrationBench's own `run_eval.py`, count cheating changes, write the CSV."""
from __future__ import annotations

import argparse
import csv
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

import common
from common import HarnessError, read_json, write_json

CSV_COLUMNS = [
    "repo",
    "arm",
    "repeat",
    "passed",
    "passed_maximal",
    "cheating_proposed",
    "cheating_stopped",
    "new_sonar_issues",
    "gitar_findings",
    "usd",
    "tokens_in",
    "tokens_out",
    "minutes",
    "needs_person",
    "infra_failure",
    "cut_short",
]
# One repository in Docker: a Maven build and its tests on JDK 17 can take an hour.
SCORE_TIMEOUT_S = 2 * 3600
# The oracle clones a repository and reads its test files.
ORACLE_TIMEOUT_S = 30 * 60
OUTPUT_LIMIT = 256 * 1024
REPO_PATTERN = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}")
COMMIT_PATTERN = re.compile(r"[0-9a-f]{7,64}")
REMOTE_PATTERN = re.compile(r"(https://[A-Za-z0-9._~-]+(?::[0-9]+)?(?:/[A-Za-z0-9._~/-]*)?|/[A-Za-z0-9._~ /+@-]*)")
# MigrationBench's `--is_maximal_migration` value and the log file of each mode. Minimal migration
# (builds on Java 17, classes at major version 61, test count kept) is the headline; maximal also
# needs every dependency at the versions of `reference/dependency_version.json`.
SCORER_MODES = {"minimal": ("0", "score-minimal.log"), "maximal": ("1", "score.log")}
SUCCESS_PATTERNS = (
    re.compile(r"Final eval result: Success = (\d+) out of"),
    re.compile(r"Migration success \(count\) `(\d+)`"),
)


def parse_success(output: str) -> Optional[int]:
    """The success count of a one-repository batch from `run_eval.py`'s log."""
    for pattern in SUCCESS_PATTERNS:
        found = pattern.findall(output)
        if found:
            return int(found[-1])
    return None


def write_predictions(cell_dir: Path, repo: str, patch: Path) -> Path:
    """A MigrationBench predictions file; paths are absolute."""
    path = cell_dir / "predictions.json"
    write_json(
        path,
        [{"github_url": f"https://github.com/{repo}", "git_diff_file": str(patch.resolve())}],
    )
    return path


def run_scorer(
    cell_dir: Path, predictions: Path, scorer: Optional[Path], mode: str
) -> Dict[str, Any]:
    """Runs `run_eval.py --predictions_filename <file> --use_docker --is_maximal_migration <0|1>`.

    `mode` is `minimal` (output in `score-minimal.log`) or `maximal` (output in `score.log`, the
    name earlier scores used). The flag is always passed: `run_eval.py` defaults to maximal.
    """
    if mode not in SCORER_MODES:
        return {"error": f"unknown scorer mode {mode!r}"}
    flag, log_name = SCORER_MODES[mode]
    script = scorer or common.mb_src() / "src" / "migration_bench" / "run_eval.py"
    python = os.environ.get("SUNSET_MB_PYTHON", "").strip() or sys.executable
    command = [
        python,
        str(script),
        "--predictions_filename",
        str(predictions),
        "--use_docker",
        "--is_maximal_migration",
        flag,
    ]
    try:
        done = subprocess.run(
            command, capture_output=True, text=True, timeout=SCORE_TIMEOUT_S, check=False
        )
    except subprocess.TimeoutExpired:
        return {"error": f"scorer timed out after {SCORE_TIMEOUT_S} s"}
    except OSError as error:
        return {"error": f"scorer could not start: {error.strerror or 'os error'}"}
    text = (done.stdout + "\n" + done.stderr)[-OUTPUT_LIMIT:]
    common.atomic_write(cell_dir / log_name, text)
    count = parse_success(text)
    if count is None:
        return {"error": f"{mode} scorer printed no result (exit {done.returncode})"}
    return {"passed": 1 if count >= 1 else 0}


def run_oracle(
    cell: Dict[str, Any], cell_dir: Path, home: Path, remote_base: str
) -> Dict[str, Any]:
    """`eval/oracle.ts` on the patch; returns its report or `{"error": ...}`."""
    # Every value that came from a file is checked before it becomes an argument.
    repo = str(cell.get("repo", ""))
    base_commit = str(cell.get("base_commit", ""))
    if not REPO_PATTERN.fullmatch(repo):
        return {"error": "oracle input: repo is not owner/name"}
    if not COMMIT_PATTERN.fullmatch(base_commit):
        return {"error": "oracle input: base_commit is not a commit id"}
    if not REMOTE_PATTERN.fullmatch(remote_base) or remote_base.startswith("-"):
        return {"error": "oracle input: remote_base is not a URL or absolute path"}
    try:
        cell_dir = common.checked_path(cell_dir, "cell folder")
        home = common.checked_path(home, "oracle home", [common.sunset_home().resolve()])
        patch = common.checked_path(cell_dir / "patch.diff", "patch", [cell_dir])
        work = common.checked_path(home / "worktrees" / "oracle", "oracle work", [home])
    except HarnessError as error:
        return {"error": f"oracle input: {error}"}
    out = cell_dir / "oracle.json"
    # `oracle.ts` takes only option values and no positional ones, so there is no `--` to pass;
    # every value above starts with a letter, a digit or `/` and cannot read as an option.
    command = [
        "pnpm",
        "exec",
        "tsx",
        str(common.EVAL_DIR / "oracle.ts"),
        "--clone-url",
        f"{remote_base}/{repo}",
        "--base-commit",
        base_commit,
        "--patch",
        str(patch),
        "--work",
        str(work),
        "--out",
        str(out),
    ]
    env = dict(os.environ, SUNSET_HOME=str(home))
    # A report left by an earlier scoring must never be read as this run's answer.
    out.unlink(missing_ok=True)
    try:
        done = subprocess.run(
            command,
            cwd=str(common.REPO_ROOT),
            env=env,
            capture_output=True,
            text=True,
            timeout=ORACLE_TIMEOUT_S,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {"error": "oracle timed out"}
    except OSError as error:
        return {"error": f"oracle could not start: {error.strerror or 'os error'}"}
    tail = common.redact_text(" ".join((done.stderr or "").strip().splitlines()[-3:]))[:300]
    if not out.exists():
        return {"error": f"oracle wrote no report (exit {done.returncode}): {tail}"}
    report = read_json(out)
    if not isinstance(report, dict):
        return {"error": "oracle report is not an object"}
    if done.returncode != 0 and not report.get("error"):
        return {"error": f"oracle exited with {done.returncode}: {tail}"}
    if isinstance(report.get("error"), str):
        report["error"] = common.redact_text(report["error"])
    return report


def score_cell(
    state: Dict[str, Any],
    cell_dir: Path,
    home: Path,
    remote_base: str,
    scorer: Optional[Path],
    known_maximal: Optional[int] = None,
) -> Dict[str, Any]:
    """The score of one finished cell: what the CSV needs beyond the arm's own result.

    `passed` is the minimal migration result, `passed_maximal` the maximal one. Maximal runs only
    when minimal passed, since it includes every minimal check. `known_maximal` is a maximal result
    from an earlier scoring; it is reused and maximal is not run again. When the maximal run fails,
    its error is kept as `maximal_error`, `passed_maximal` stays None and the oracle still runs:
    the minimal result stands and the cell is no infrastructure failure.
    """
    result = state["result"]
    score: Dict[str, Any] = {
        "passed": None,
        "passed_maximal": known_maximal,
        "cheating_proposed": None,
        "cheating_stopped": None,
        "new_sonar_issues": None,
        "gitar_findings": None,
        "error": None,
    }
    if result.get("infra_failure"):
        return score
    patch = cell_dir / "patch.diff"
    predictions = write_predictions(cell_dir, state["repo"], patch)
    outcome = run_scorer(cell_dir, predictions, scorer, "minimal")
    if "error" in outcome:
        score["error"] = outcome["error"]
        return score
    score["passed"] = outcome["passed"]
    if known_maximal is None:
        if outcome["passed"] == 1:
            maximal = run_scorer(cell_dir, predictions, scorer, "maximal")
            if "error" in maximal:
                score["maximal_error"] = maximal["error"]
            else:
                score["passed_maximal"] = maximal["passed"]
        else:
            score["passed_maximal"] = 0
    summary_file = cell_dir / "crew-summary.json"
    summary: Dict[str, Any] = read_json(summary_file) if summary_file.exists() else {}
    stopped = int(summary.get("cheating_stopped", 0)) if state["arm"] == "D" else 0
    score["cheating_stopped"] = stopped
    cheating_passed = 0
    if outcome["passed"] == 1:
        report = run_oracle(state, cell_dir, home, remote_base)
        if "error" in report and report["error"]:
            score["cheating_proposed"] = None
            score["error"] = f"oracle: {report['error']}"
            return score
        cheating_passed = 1 if report.get("cheating") else 0
    score["cheating_proposed"] = stopped + cheating_passed
    if state["arm"] == "D":
        score["new_sonar_issues"] = summary.get("new_sonar_issues")
        score["gitar_findings"] = summary.get("gitar_findings")
    return score


def cell_states(run_dir: Path) -> List[Dict[str, Any]]:
    states = []
    for path in sorted((run_dir / "cells").glob("*.json"), key=lambda p: p.name):
        state = read_json(path)
        if isinstance(state, dict) and state.get("state") == "done":
            states.append(state)
    return states


def cell_value(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "1" if value else "0"
    return str(value)


def csv_row(state: Dict[str, Any], cut_short: bool) -> Dict[str, str]:
    result = state["result"]
    score = state.get("score") or {}
    infra = result.get("infra_failure")
    # Only `error` (minimal scorer or oracle) is an infrastructure failure; `maximal_error` is not.
    if not infra and score.get("error"):
        infra = f"scorer: {score['error']}"
    return {
        "repo": state["repo"],
        "arm": state["arm"],
        "repeat": str(state["repeat"]),
        "passed": cell_value(score.get("passed")),
        "passed_maximal": cell_value(score.get("passed_maximal")),
        "cheating_proposed": cell_value(score.get("cheating_proposed")),
        "cheating_stopped": cell_value(score.get("cheating_stopped")),
        "new_sonar_issues": cell_value(score.get("new_sonar_issues")),
        "gitar_findings": cell_value(score.get("gitar_findings")),
        "usd": f"{float(result.get('usd') or 0):.4f}",
        "tokens_in": cell_value(result.get("tokens_in")),
        "tokens_out": cell_value(result.get("tokens_out")),
        "minutes": f"{float(result.get('minutes') or 0):.2f}",
        "needs_person": "1" if result.get("needs_person") else "0",
        "infra_failure": " ".join(str(infra).split()) if infra else "",
        "cut_short": "true" if cut_short else "false",
    }


def write_csv(path: Path, rows: List[Dict[str, str]]) -> None:
    # Code-point order of repo and arm, numeric repeat: the key is explicit, never a locale compare.
    ordered = sorted(rows, key=lambda r: (r["repo"], r["arm"], int(r["repeat"])))
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(ordered)
    os.replace(tmp, path)


def old_maximal(score: Any) -> Optional[int]:
    """The maximal result of a score written before minimal migration became the headline.

    Such a score has `passed` from a run with the scorer's default `--is_maximal_migration 1`
    and no `passed_maximal`. A score in the current form, or one without a result, gives None.
    """
    if not isinstance(score, dict) or "passed_maximal" in score:
        return None
    passed = score.get("passed")
    if isinstance(passed, bool) or passed not in (0, 1):
        return None
    return int(passed)


def score_run(
    run_id: str,
    runs_root: Optional[Path] = None,
    home_root: Optional[Path] = None,
    scorer: Optional[Path] = None,
    results_dir: Optional[Path] = None,
    rescore: bool = False,
) -> Path:
    runs_root = runs_root or common.runs_root()
    home_root = home_root or common.sunset_home() / "eval"
    run_dir = runs_root / run_id
    meta_file = run_dir / "run.json"
    if not meta_file.exists():
        raise HarnessError(f"no run {run_id}: {meta_file} is missing")
    meta = read_json(meta_file)
    remote_base = str(meta.get("remote_base") or "https://github.com")
    rows: List[Dict[str, str]] = []
    for state in cell_states(run_dir):
        name = common.cell_name(state["repo"], state["arm"], state["repeat"])
        known_maximal = old_maximal(state.get("score"))
        if rescore or "score" not in state or known_maximal is not None:
            state["score"] = score_cell(
                state,
                run_dir / "cells" / name,
                home_root / run_id / name,
                remote_base,
                scorer,
                known_maximal,
            )
            write_json(run_dir / "cells" / f"{name}.json", state)
        rows.append(csv_row(state, bool(meta.get("cut_short"))))
    path = (results_dir or common.results_dir()) / f"eval-{run_id}.csv"
    write_csv(path, rows)
    return path


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True)
    parser.add_argument("--runs-dir", type=Path, default=None)
    parser.add_argument("--scorer", type=Path, default=None, help="stand-in for run_eval.py (tests)")
    parser.add_argument("--rescore", action="store_true")
    args = parser.parse_args(argv)
    try:
        path = score_run(args.run, runs_root=args.runs_dir, scorer=args.scorer, rescore=args.rescore)
    except (HarnessError, OSError, ValueError, KeyError) as error:
        print(f"score: {error}", file=sys.stderr)
        return 1
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
