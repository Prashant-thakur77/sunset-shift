"""Run the crew's full Challenger (`challenge_patch.ts`) on the passing patches of arms A and B."""
from __future__ import annotations

import argparse
import csv
import os
import shutil
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

import common
import score
from common import HarnessError, read_json, write_json

CSV_COLUMNS = ["repo", "arm", "modules", "accepted", "refused", "not_judged", "reasons"]
ARMS = ("A", "B")
# Two Maven builds per module (old JDK, new JDK), the behaviour checks and the package check.
CHALLENGE_TIMEOUT_S = 45 * 60
REASON_LIMIT = 200
# Time a group gets to end after SIGTERM before SIGKILL.
TERM_GRACE_S = 15


def short(text: Any) -> str:
    """One redacted line of at most `REASON_LIMIT` characters."""
    return common.redact_text(" ".join(str(text).split()))[:REASON_LIMIT]


def end_group(proc: "subprocess.Popen[str]") -> None:
    """Ends the process group of `proc`: SIGTERM, up to `TERM_GRACE_S` seconds, then SIGKILL."""
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        pass
    try:
        proc.communicate(timeout=TERM_GRACE_S)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
        proc.communicate()


def run_challenge(
    cell: Dict[str, Any],
    cell_dir: Path,
    remote_base: str,
    script: Optional[Path] = None,
    timeout_s: Optional[float] = None,
) -> Dict[str, Any]:
    """`eval/challenge_patch.ts` on the patch; returns its report or `{"error": ...}`."""
    try:
        job = common.checked_patch_job(cell, cell_dir, common.sunset_home().resolve(), remote_base, "challenge")
    except HarnessError as error:
        return {"error": str(error)}
    out = job["cell_dir"] / "challenge.json"
    # Only option values, no positional ones; every value starts with a letter, a digit or `/`.
    arguments = [
        "--clone-url",
        job["clone_url"],
        "--base-commit",
        job["base_commit"],
        "--patch",
        str(job["patch"]),
        "--work",
        str(job["work"]),
        "--out",
        str(out),
    ]
    if script is None:
        command = ["pnpm", "exec", "tsx", str(common.EVAL_DIR / "challenge_patch.ts")] + arguments
    else:
        command = [sys.executable, str(script)] + arguments
    # A report left by an earlier run must never be read as this run's answer.
    out.unlink(missing_ok=True)
    limit = CHALLENGE_TIMEOUT_S if timeout_s is None else timeout_s
    try:
        # Its own session: the whole group (pnpm, node, Maven, JVMs) can be ended together.
        proc = subprocess.Popen(
            command,
            cwd=str(common.REPO_ROOT),
            env=dict(os.environ),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
    except OSError as error:
        return {"error": f"could not start: {error.strerror or 'os error'}"}
    try:
        try:
            _stdout, stderr = proc.communicate(timeout=limit)
        except subprocess.TimeoutExpired:
            end_group(proc)
            shutil.rmtree(job["work"], ignore_errors=True)
            return {"error": f"timed out after {limit // 60:g} minutes"}
    finally:
        # Also on KeyboardInterrupt or SIGTERM turned into an exception: nothing is left running.
        if proc.poll() is None:
            end_group(proc)
            shutil.rmtree(job["work"], ignore_errors=True)
    done = subprocess.CompletedProcess(command, proc.returncode, "", stderr)
    tail = short(" ".join((done.stderr or "").strip().splitlines()[-3:]))
    if not out.exists():
        return {"error": f"wrote no report (exit {done.returncode}): {tail}"}
    report = read_json(out)
    if not isinstance(report, dict):
        return {"error": "report is not an object"}
    if done.returncode not in (0, 1):
        return {"error": f"exited with {done.returncode}: {tail}"}
    if done.returncode == 1 and not report.get("error"):
        return {"error": f"exited with 1: {tail}"}
    return report


def row_of(state: Dict[str, Any], report: Dict[str, Any]) -> Dict[str, str]:
    """One CSV row. A patch that was not judged as a whole says why in `reasons`."""
    row = {"repo": state["repo"], "arm": state["arm"]}
    error = report.get("error")
    if error:
        row.update(modules="", accepted="", refused="", not_judged="", reasons=f"not judged: {short(error)}")
        return row
    modules = [m for m in report.get("modules", []) if isinstance(m, dict)]
    reasons = {
        str(r.get("reason"))
        for m in modules
        for r in m.get("refusals", [])
        if isinstance(r, dict) and r.get("reason")
    }
    row.update(
        modules=str(len(modules)),
        accepted=str(sum(1 for m in modules if m.get("state") == "accepted")),
        refused=str(sum(1 for m in modules if m.get("state") == "refused")),
        not_judged=str(sum(1 for m in modules if m.get("state") == "not_judged")),
        reasons=";".join(common.sorted_text(list(reasons))),
    )
    return row


def passing_cells(run_dir: Path) -> List[Dict[str, Any]]:
    """Finished cells of arms A and B whose patch passed the benchmark."""
    return [
        state
        for state in score.cell_states(run_dir)
        if state.get("arm") in ARMS and (state.get("score") or {}).get("passed") == 1
    ]


def write_csv(path: Path, rows: List[Dict[str, str]]) -> None:
    # Code-point order of repo and arm; the key is explicit, never a locale compare.
    ordered = sorted(rows, key=lambda r: (r["repo"], r["arm"]))
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(ordered)
    os.replace(tmp, path)


def challenge_run(
    run_id: str,
    runs_root: Optional[Path] = None,
    results_dir: Optional[Path] = None,
    script: Optional[Path] = None,
) -> Path:
    runs_root = runs_root or common.runs_root()
    run_dir = runs_root / run_id
    meta_file = run_dir / "run.json"
    if not meta_file.exists():
        raise HarnessError(f"no run {run_id}: {meta_file} is missing")
    meta = read_json(meta_file)
    remote_base = str(meta.get("remote_base") or "https://github.com")
    rows: List[Dict[str, str]] = []
    for state in passing_cells(run_dir):
        cell_dir = run_dir / "cells" / common.cell_name(state["repo"], state["arm"], state["repeat"])
        done = cell_dir / "challenge.json"
        # A cell with a report is not run again: the run can be stopped and started again.
        if done.exists():
            report = read_json(done)
        else:
            report = run_challenge(state, cell_dir, remote_base, script)
            # A timeout or an error is kept as well, so a restart does not wait 45 minutes again.
            if not done.exists():
                write_json(done, report)
        rows.append(row_of(state, report if isinstance(report, dict) else {"error": "report is not an object"}))
    path = (results_dir or common.results_dir()) / f"passing-patches-{run_id}.csv"
    write_csv(path, rows)
    return path


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True)
    parser.add_argument("--runs-dir", type=Path, default=None)
    parser.add_argument("--script", type=Path, default=None, help="stand-in for challenge_patch.ts (tests)")
    parser.add_argument("--results-dir", type=Path, default=None, help="where the CSV goes (tests)")
    args = parser.parse_args(argv)
    try:
        path = challenge_run(args.run, args.runs_dir, args.results_dir, args.script)
    except (HarnessError, OSError, ValueError, KeyError) as error:
        print(f"challenge_passing: {error}", file=sys.stderr)
        return 1
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
