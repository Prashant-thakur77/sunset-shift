"""Download the MigrationBench "selected" test rows and the dataset revision. Run by a person."""
from __future__ import annotations

import argparse
import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from common import DATASET_NAME, DATASET_SPLIT, HarnessError, atomic_write, dump_json

ROWS_API = "https://datasets-server.huggingface.co/rows"
INFO_API = "https://huggingface.co/api/datasets/" + DATASET_NAME
PAGE_SIZE = 100
PAGES = 3
TIMEOUT_S = 60
ROW_KEYS = (
    "repo",
    "base_commit",
    "num_java_files",
    "num_loc",
    "num_pom_xml",
    "num_src_test_java_files",
    "num_test_cases",
    "license",
)

Fetcher = Callable[[str], Dict[str, Any]]


def http_get_json(url: str) -> Dict[str, Any]:
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:  # nosec: fixed https hosts
        return json.loads(response.read().decode("utf-8"))


def page_url(offset: int) -> str:
    query = urllib.parse.urlencode(
        {
            "dataset": DATASET_NAME,
            "config": "default",
            "split": DATASET_SPLIT,
            "offset": offset,
            "length": PAGE_SIZE,
        }
    )
    return f"{ROWS_API}?{query}"


def parse_page(page: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The rows of one datasets-server page, keeping only the known keys."""
    rows = page.get("rows")
    if not isinstance(rows, list):
        raise HarnessError("the rows page has no `rows` list")
    out: List[Dict[str, Any]] = []
    for item in rows:
        row = item.get("row") if isinstance(item, dict) else None
        if not isinstance(row, dict):
            raise HarnessError("a rows page entry has no `row`")
        missing = [k for k in ROW_KEYS if k not in row]
        if missing:
            raise HarnessError("a row lacks the keys: " + ", ".join(missing))
        out.append({k: row[k] for k in ROW_KEYS})
    return out


def fetch_all(fetch: Fetcher = http_get_json) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for index in range(PAGES):
        rows.extend(parse_page(fetch(page_url(index * PAGE_SIZE))))
    if len(rows) != PAGES * PAGE_SIZE:
        raise HarnessError(f"expected {PAGES * PAGE_SIZE} rows, got {len(rows)}")
    return rows


def fetch_revision(fetch: Fetcher = http_get_json) -> str:
    sha = fetch(INFO_API).get("sha")
    if not isinstance(sha, str) or not sha:
        raise HarnessError("the dataset info has no `sha`")
    return sha


def revision_path(out: Path) -> Path:
    return out.with_name(out.stem + ".revision")


def run(out: Path, fetch: Fetcher = http_get_json) -> int:
    rows = fetch_all(fetch)
    revision = fetch_revision(fetch)
    atomic_write(out, dump_json(rows))
    atomic_write(revision_path(out), revision + "\n")
    return len(rows)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        count = run(args.out, http_get_json)
    except (HarnessError, OSError, ValueError) as error:
        print(f"fetch_dataset: {error}", file=sys.stderr)
        return 1
    print(f"wrote {count} rows to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
