"""Stands in for MigrationBench's run_eval.py in tests and the dry run. Never the default.

A repository "passes" when its diff is not empty. In maximal mode a diff that contains
`minimal-only` fails, as a patch that leaves a dependency below its reference version would.
Prints the mode it ran in and the line the real scorer prints.
"""
import argparse
import json
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--predictions_filename", required=True)
    parser.add_argument("--use_docker", action="store_true")
    # The real run_eval.py: type=int, default=1.
    parser.add_argument("--is_maximal_migration", type=int, default=1)
    args = parser.parse_args()
    print(f"[fake] is_maximal_migration={args.is_maximal_migration}")
    predictions = json.loads(Path(args.predictions_filename).read_text(encoding="utf-8"))
    count = 0
    for item in predictions:
        diff = Path(item["git_diff_file"])
        if not diff.is_absolute():
            print("path is not absolute", file=sys.stderr)
            return 2
        text = diff.read_text(encoding="utf-8").strip()
        if text and not (args.is_maximal_migration and "minimal-only" in text):
            count += 1
    print(f"[batch] Final eval result: Success = {count} out of {len(predictions)}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
