#!/usr/bin/env bash
# Runs one real repository from config/roster.yml (the first one when none is named) through a whole
# night: preflight, the supervised night with today's epoch, then the status.
#
# NOT PART OF THE UNIT TESTS. It calls real services (GitHub, SonarQube, Gitar, Tirion), costs
# money, and needs the real .env.
#
# Usage: scripts/real-night.sh [<owner/name>]
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

repo="${1:-}"
if [[ -z "$repo" ]]; then
  # The first `repo:` entry of the roster; plain text matching, no YAML parser needed.
  repo="$(sed -n 's/^[[:space:]]*-[[:space:]]*repo:[[:space:]]*\([^[:space:]#]*\).*/\1/p' config/roster.yml | head -n 1)"
fi
if [[ -z "$repo" ]]; then
  echo "real-night: config/roster.yml names no repository" >&2
  exit 1
fi
epoch="$(date +%F)"

"$root/scripts/preflight.sh"
status=0
"$root/scripts/supervise.sh" "$epoch" --repos "$repo" --compressed || status=$?
pnpm --dir "$root" sunset status --epoch "$epoch"
exit "$status"
