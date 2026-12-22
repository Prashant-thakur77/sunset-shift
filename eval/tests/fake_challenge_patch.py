"""Stands in for `challenge_patch.ts` in tests. The repository name picks the behaviour."""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

REPORTS = {
    "mixed": {
        "modules": [
            {"module": "a", "state": "accepted", "refusals": [], "checks": []},
            {
                "module": "b",
                "state": "refused",
                "refusals": [
                    {"reason": "package_failed", "evidence": "x"},
                    {"reason": "fuzz_counterexample", "evidence": "y"},
                ],
                "checks": [],
            },
            {"module": "c", "state": "not_judged", "reason": "no baseline", "refusals": [], "checks": []},
        ],
        "accepted": 1,
        "refused": 1,
        "notJudged": 1,
    },
    "clean": {
        "modules": [{"module": "a", "state": "accepted", "refusals": [], "checks": []}],
        "accepted": 1,
        "refused": 0,
        "notJudged": 0,
    },
    "broken": {"modules": [], "accepted": 0, "refused": 0, "notJudged": 0, "error": "the patch does not apply"},
}


def main() -> int:
    parser = argparse.ArgumentParser()
    for name in ("clone-url", "base-commit", "patch", "work", "out"):
        parser.add_argument(f"--{name}", required=True)
    args = parser.parse_args()
    name = args.clone_url.rsplit("/", 1)[-1]
    if name == "spawn":
        Path(args.work).mkdir(parents=True, exist_ok=True)
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        Path(args.out).with_name("child.pid").write_text(str(child.pid))
        time.sleep(60)
    if name == "hang":
        time.sleep(60)
    if name == "silent":
        return 0
    if name == "crash":
        print("boom", file=sys.stderr)
        return 3
    report = REPORTS[name]
    Path(args.out).write_text(json.dumps(report), encoding="utf-8")
    return 1 if "error" in report else 0


if __name__ == "__main__":
    sys.exit(main())
