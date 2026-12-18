"""Draw the held-out and development samples. Same seed, same files, byte for byte."""
from __future__ import annotations

import argparse
import random
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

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


def licence_allowed(value: Any) -> bool:
    return isinstance(value, str) and value.strip().lower() in ALLOWED_LICENCES


def filter_licences(rows: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    kept = [r for r in rows if licence_allowed(r.get("license"))]
    return kept, len(rows) - len(kept)


def draw(
    rows: List[Dict[str, Any]], seed: int
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Held-out and development samples; the draw never sees the input order."""
    ordered = sorted(rows, key=lambda r: str(r["repo"]))  # by code point, never the input order
    needed = HELDOUT_SIZE + DEV_SIZE
    if len(ordered) < needed:
        raise HarnessError(f"{len(ordered)} repositories left; {needed} are needed")
    picked = random.Random(seed).sample(ordered, needed)
    return picked[:HELDOUT_SIZE], picked[HELDOUT_SIZE:]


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


def run(seed: int, dataset: Path, out_dir: Optional[Path] = None) -> Tuple[Path, Path, int]:
    rows = read_json(dataset)
    if not isinstance(rows, list):
        raise HarnessError("the dataset file is not a JSON list")
    kept, excluded = filter_licences(rows)
    heldout, dev = draw(kept, seed)
    revision = revision_for(dataset)
    held_path = sample_path("heldout", seed, out_dir)
    dev_path = sample_path("dev", seed, out_dir)
    write_json(held_path, document(heldout, seed, excluded, revision))
    write_json(dev_path, document(dev, seed, excluded, revision))
    return held_path, dev_path, excluded


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seed", required=True, type=int)
    parser.add_argument("--dataset", type=Path, default=None)
    args = parser.parse_args(argv)
    try:
        held, dev, excluded = run(args.seed, args.dataset or dataset_path())
    except (HarnessError, OSError, ValueError) as error:
        print(f"sample: {error}", file=sys.stderr)
        return 1
    print(f"excluded by licence: {excluded}")
    print(f"wrote {held}\nwrote {dev}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
