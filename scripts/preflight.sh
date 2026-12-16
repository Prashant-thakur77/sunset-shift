#!/usr/bin/env bash
# Pre-flight: stop the night before it spends anything if something it needs is missing.
# Usage: scripts/preflight.sh [--json] [--skip <check>]...
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
exec node_modules/.bin/tsx --env-file-if-exists="$root/.env" packages/core/src/preflight.ts "$@"
