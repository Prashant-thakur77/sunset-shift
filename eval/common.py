"""Shared helpers of the evaluation harness. Standard library only."""
from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

EVAL_DIR = Path(__file__).resolve().parent
REPO_ROOT = EVAL_DIR.parent

DATASET_NAME = "AmazonScience/migration-bench-java-selected"
DATASET_SPLIT = "test"
DATASET_REVISION = "9ef0d9cefc1382fa5d639452a155b6137f55bbff"
ARM_NAMES = ("A", "B", "D")


class HarnessError(Exception):
    """A usage or data problem; the message never holds a secret."""


def sunset_home() -> Path:
    """`SUNSET_HOME`, default `~/.cache/sunset-shift`."""
    value = os.environ.get("SUNSET_HOME", "").strip()
    return Path(value) if value else Path.home() / ".cache" / "sunset-shift"


def dataset_path() -> Path:
    value = os.environ.get("SUNSET_MB_DATASET", "").strip()
    return Path(value) if value else sunset_home() / "mb" / "selected-test.json"


def mb_src() -> Path:
    value = os.environ.get("SUNSET_MB_SRC", "").strip()
    return Path(value) if value else sunset_home() / "mb" / "src"


def compare_text(a: str, b: str) -> int:
    """Order by code point (Python `str` compares code points, not locale rules)."""
    return (a > b) - (a < b)


def sorted_text(values: List[str]) -> List[str]:
    return sorted(values, key=lambda s: s)  # code-point order, explicit key


SECRET_WORDS = ("TOKEN", "KEY", "SECRET", "PASSWORD")
# `://user:pass@`: userinfo holds no `/`, `@` or whitespace, so the match is linear.
URL_USERINFO = re.compile(r"://[^/@\s]+@")


def redact_text(text: str) -> str:
    """`text` without the value of any environment variable that looks like a secret."""
    out = URL_USERINFO.sub("://[redacted]@", text)
    for name, value in os.environ.items():
        if value and len(value) >= 8 and any(word in name.upper() for word in SECRET_WORDS):
            out = out.replace(value, "[redacted]")
    return out


def allowed_roots() -> List[Path]:
    """The folders the harness reads and writes: `eval/`, `results/` and `SUNSET_HOME`."""
    return [EVAL_DIR.resolve(), results_dir().resolve(), sunset_home().resolve()]


def checked_path(path: Any, name: str, roots: Optional[List[Path]] = None) -> Path:
    """`path` resolved, and refused unless it is inside an allowed root.

    The error names the argument (`name`), never its value.
    """
    try:
        resolved = Path(os.fspath(path)).resolve()
    except (TypeError, ValueError, OSError) as error:
        raise HarnessError(f"{name} is not a usable path") from error
    for root in roots if roots is not None else allowed_roots():
        if resolved == root or root in resolved.parents:
            return resolved
    raise HarnessError(f"{name} is outside the allowed folders")


def atomic_write(path: Path, text: str, name: str = "path") -> None:
    """Write `text` to a temp file in the same directory, then rename it over `path`."""
    path = checked_path(path, name)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def dump_json(value: Any) -> str:
    return json.dumps(value, indent=2, sort_keys=True) + "\n"


def write_json(path: Path, value: Any, name: str = "path") -> None:
    atomic_write(path, dump_json(value), name)


def read_json(path: Path, name: str = "path", roots: Optional[List[Path]] = None) -> Any:
    path = checked_path(path, name, roots)
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def repo_slug(repo: str) -> str:
    """`owner/name` as one file-name part."""
    return re.sub(r"[^A-Za-z0-9._-]", "_", repo.replace("/", "__"))


def cell_name(repo: str, arm: str, repeat: int) -> str:
    return f"{repo_slug(repo)}.{arm}.{repeat}"


def parse_arms(text: str) -> List[str]:
    arms = [a.strip() for a in text.split(",") if a.strip()]
    if not arms:
        raise HarnessError("--arms needs at least one arm")
    for arm in arms:
        if arm not in ARM_NAMES:
            raise HarnessError(f"unknown arm {arm!r}; arms are A, B and D")
    return sorted_text(list(set(arms)))


def runs_root() -> Path:
    return EVAL_DIR / "runs"


def results_dir() -> Path:
    return REPO_ROOT / "results"


def repo_cap_usd(root: Optional[Path] = None) -> float:
    """Per-repository cap: the lower of `config/budget.json` `repoUsd` and `REPO_BUDGET_USD`.

    A cap set in neither is an error, never a default.
    """
    root = root or REPO_ROOT
    caps: List[float] = []
    budget = read_json(root / "config" / "budget.json", "budget file", [root.resolve()])
    value = budget.get("repoUsd") if isinstance(budget, dict) else None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        caps.append(float(value))
    env_value = os.environ.get("REPO_BUDGET_USD", "").strip()
    if env_value:
        try:
            caps.append(float(env_value))
        except ValueError as error:
            raise HarnessError("REPO_BUDGET_USD is not a number") from error
    caps = [c for c in caps if c > 0]
    if not caps:
        raise HarnessError(
            "no per-repository cap: set repoUsd in config/budget.json or REPO_BUDGET_USD"
        )
    return min(caps)


REPO_PATTERN = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}")
COMMIT_PATTERN = re.compile(r"[0-9a-f]{7,64}")
REMOTE_PATTERN = re.compile(r"(https://[A-Za-z0-9._~-]+(?::[0-9]+)?(?:/[A-Za-z0-9._~/-]*)?|/[A-Za-z0-9._~ /+@-]*)")


def checked_patch_job(
    cell: Dict[str, Any], cell_dir: Path, home: Path, remote_base: str, label: str
) -> Dict[str, Any]:
    """The checked arguments of a script that reads a cell's `patch.diff` (`oracle`, `challenge`).

    Every value that came from a file is checked before it becomes an argument. Raises
    `HarnessError` (`<label> input: ...`); the work folder is `<home>/worktrees/<label>`.
    """
    repo = str(cell.get("repo", ""))
    base_commit = str(cell.get("base_commit", ""))
    if not REPO_PATTERN.fullmatch(repo):
        raise HarnessError(f"{label} input: repo is not owner/name")
    if not COMMIT_PATTERN.fullmatch(base_commit):
        raise HarnessError(f"{label} input: base_commit is not a commit id")
    if not REMOTE_PATTERN.fullmatch(remote_base) or remote_base.startswith("-"):
        raise HarnessError(f"{label} input: remote_base is not a URL or absolute path")
    try:
        cell_dir = checked_path(cell_dir, "cell folder")
        home = checked_path(home, f"{label} home", [sunset_home().resolve()])
        patch = checked_path(cell_dir / "patch.diff", "patch", [cell_dir])
        work = checked_path(home / "worktrees" / label, f"{label} work", [home])
    except HarnessError as error:
        raise HarnessError(f"{label} input: {error}") from error
    return {
        "clone_url": f"{remote_base}/{repo}",
        "base_commit": base_commit,
        "patch": patch,
        "work": work,
        "cell_dir": cell_dir,
    }
