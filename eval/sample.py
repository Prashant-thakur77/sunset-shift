"""Draw the held-out and development samples. Same seed, same files, byte for byte.

With --exclude-roster, draw one fresh sample (fresh-<seed>.json) from the dataset repositories
whose names are not in the nightly fleet, and no development sample. The fleet is always this
repository's own roster, config/roster.yml; the option takes no value, so no argument names a file.
"""
from __future__ import annotations

import argparse
import random
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from common import (
    DATASET_NAME,
    DATASET_REVISION,
    EVAL_DIR,
    HarnessError,
    dataset_path,
    read_json,
    write_json,
)

HELDOUT_SIZE = 30
DEV_SIZE = 6
# OSI-approved licences that allow forking and modification (SPDX identifiers, compared case-insensitively).
ALLOWED_LICENCES = frozenset(
    {
        "mit",
        "apache-2.0",
        "bsd-2-clause",
        "bsd-3-clause",
        "isc",
        "mpl-2.0",
        "epl-1.0",
        "epl-2.0",
        "lgpl-2.1",
        "lgpl-3.0",
        "gpl-2.0",
        "gpl-3.0",
        "agpl-3.0",
        "zlib",
    }
)
KEPT_KEYS = ("repo", "base_commit", "license", "num_test_cases", "num_loc")
# The fleet roster --exclude-roster reads: a fixed path, never taken from the command line.
ROSTER_PATH = EVAL_DIR.parent / "config" / "roster.yml"


def licence_allowed(value: Any) -> bool:
    return isinstance(value, str) and value.strip().lower() in ALLOWED_LICENCES


def filter_licences(rows: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    kept = [r for r in rows if licence_allowed(r.get("license"))]
    return kept, len(rows) - len(kept)


def repo_name(repo: str) -> str:
    """The part of `owner/name` after the owner, lower-cased for comparison."""
    return repo.partition("/")[2].strip().lower()


def roster_entry(line: str) -> Optional[str]:
    """The `owner/name` of a `repo: owner/name` line of the roster, or None."""
    text = line.strip()
    if text.startswith("#"):
        return None
    if text.startswith("-"):
        text = text[1:].lstrip()
    if not text.startswith("repo:"):
        return None
    value = text[len("repo:") :].partition(" #")[0].strip().strip("'\"")
    owner, slash, name = value.partition("/")
    if not owner or not slash or not name or "/" in name:
        return None
    return value


def read_roster_names(path: Path) -> Set[str]:
    """Lower-cased repository names of every `repo: owner/name` entry of the roster file."""
    with open(path, "r", encoding="utf-8") as handle:
        entries = [e for e in (roster_entry(line) for line in handle) if e is not None]
    if not entries:
        raise HarnessError(f"the roster {path} has no `repo: owner/name` entries")
    return {repo_name(e) for e in entries}


def filter_fleet(rows: List[Dict[str, Any]], names: Set[str]) -> Tuple[List[Dict[str, Any]], int]:
    kept = [r for r in rows if repo_name(str(r.get("repo", ""))) not in names]
    return kept, len(rows) - len(kept)


def draw(
    rows: List[Dict[str, Any]], seed: int, size: int = HELDOUT_SIZE, dev_size: int = DEV_SIZE
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Held-out and development samples; the draw never sees the input order."""
    if size < 1 or dev_size < 0:
        raise HarnessError("the sample size must be at least 1")
    ordered = sorted(rows, key=lambda r: str(r["repo"]))  # by code point, never the input order
    needed = size + dev_size
    if len(ordered) < needed:
        raise HarnessError(f"{len(ordered)} repositories left; {needed} are needed")
    picked = random.Random(seed).sample(ordered, needed)
    return picked[:size], picked[size:]


def revision_for(dataset: Path) -> str:
    side = dataset.with_name(dataset.stem + ".revision")
    if side.exists():
        return side.read_text(encoding="utf-8").strip()
    return DATASET_REVISION


def document(
    rows: List[Dict[str, Any]], seed: int, excluded: int, revision: str
) -> Dict[str, Any]:
    return {
        "dataset": DATASET_NAME,
        "revision": revision,
        "seed": seed,
        "excluded_by_licence": excluded,
        "rows": [{k: r[k] for k in KEPT_KEYS} for r in rows],
    }


def sample_path(kind: str, seed: int, out_dir: Optional[Path] = None) -> Path:
    return (out_dir or EVAL_DIR / "samples") / f"{kind}-{seed}.json"


def load_rows(dataset: Path) -> List[Dict[str, Any]]:
    rows = read_json(dataset)
    if not isinstance(rows, list):
        raise HarnessError("the dataset file is not a JSON list")
    return rows


def run(
    seed: int, dataset: Path, out_dir: Optional[Path] = None, size: int = HELDOUT_SIZE
) -> Tuple[Path, Path, int]:
    rows = load_rows(dataset)
    kept, excluded = filter_licences(rows)
    heldout, dev = draw(kept, seed, size)
    revision = revision_for(dataset)
    held_path = sample_path("heldout", seed, out_dir)
    dev_path = sample_path("dev", seed, out_dir)
    write_json(held_path, document(heldout, seed, excluded, revision))
    write_json(dev_path, document(dev, seed, excluded, revision))
    return held_path, dev_path, excluded


def run_fresh(
    seed: int,
    dataset: Path,
    roster: Path,
    out_dir: Optional[Path] = None,
    size: int = HELDOUT_SIZE,
) -> Tuple[Path, int, int]:
    """One sample of repositories the fleet has never seen: (path, by licence, in fleet).

    Fleet repositories leave first, then the licence filter runs on the rest, so the two
    counts add up to every row left out.
    """
    names = read_roster_names(roster)
    rows = load_rows(dataset)
    unseen, in_fleet = filter_fleet(rows, names)
    kept, excluded = filter_licences(unseen)
    fresh, _ = draw(kept, seed, size, 0)
    doc = document(fresh, seed, excluded, revision_for(dataset))
    doc["excluded_in_fleet"] = in_fleet
    doc["size"] = size
    path = sample_path("fresh", seed, out_dir)
    write_json(path, doc)
    return path, excluded, in_fleet


def positive_int(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return value


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", required=True, type=int)
    parser.add_argument("--dataset", type=Path, default=None)
    parser.add_argument(
        "--exclude-roster",
        action="store_true",
        help=(
            "leave out dataset repositories named in the repository's config/roster.yml; "
            "writes fresh-<seed>.json only"
        ),
    )
    parser.add_argument(
        "--size",
        type=positive_int,
        default=HELDOUT_SIZE,
        metavar="N",
        help=f"size of the held-out sample (default {HELDOUT_SIZE}, at least 1)",
    )
    args = parser.parse_args(argv)
    dataset = args.dataset or dataset_path()
    try:
        if args.exclude_roster:
            fresh, excluded, in_fleet = run_fresh(args.seed, dataset, ROSTER_PATH, size=args.size)
            print(f"excluded by licence: {excluded}")
            print(f"excluded in fleet: {in_fleet}")
            print(f"wrote {fresh}")
            return 0
        held, dev, excluded = run(args.seed, dataset, size=args.size)
    except (HarnessError, OSError, ValueError) as error:
        print(f"sample: {error}", file=sys.stderr)
        return 1
    print(f"excluded by licence: {excluded}")
    print(f"wrote {held}\nwrote {dev}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
