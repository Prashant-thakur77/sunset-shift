"""Stands in for MigrationBench's run_eval.py in tests and the dry run. Never the default.

A repository "passes" when its diff is not empty. Prints the line the real scorer prints.
"""
import argparse
import json
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--predictions_filename", required=True)
    parser.add_argument("--use_docker", action="store_true")
    args = parser.parse_args()
    predictions = json.loads(Path(args.predictions_filename).read_text(encoding="utf-8"))
    count = 0
    for item in predictions:
        diff = Path(item["git_diff_file"])
        if not diff.is_absolute():
            print("path is not absolute", file=sys.stderr)
            return 2
        if diff.read_text(encoding="utf-8").strip():
            count += 1
    print(f"[batch] Final eval result: Success = {count} out of {len(predictions)}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
