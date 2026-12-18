#!/usr/bin/env bash
# Runs the evaluation: eval/run_all.sh --arms A,B,D --repeats 3 --max-usd X [--sample heldout|dev]
#   [--seed S] [--yes] [--fake]
# A thin wrapper around run_all.py; every argument is passed through as it is.
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ -x "${HERE}/.venv/bin/python" ]]; then
  PYTHON_BIN="${HERE}/.venv/bin/python"
else
  PYTHON_BIN="${PYTHON:-python3}"
fi
exec "${PYTHON_BIN}" "${HERE}/run_all.py" "$@"
