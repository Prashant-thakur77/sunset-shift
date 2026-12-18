#!/usr/bin/env bash
# The judge's kill test: runs one night on the built-in fixtures against a local fake remote,
# SIGKILLs the whole process group at a moment chosen from the seed, starts the night again, and
# prints what happened. Exit 1 if a side effect was repeated, a finished step ran again or a module
# was lost.
#
# Usage: scripts/judge-kill.sh [--seed N]
#        scripts/judge-kill.sh --live [--repo owner/name] [--seed N] [--yes]
# Without --live: no keys and no network; the remote and Tirion are local stand-ins. Runs from any
# directory. With --live: one real repository, the real remote and real Tirion; it costs money, so it
# prints the per-repository cap and needs --yes or an answer y. The keys are loaded from the .env file
# of the repository root the way scripts/real-night.sh loads them.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
for arg in "$@"; do
  if [[ "$arg" == "--live" ]]; then
    exec node_modules/.bin/tsx --env-file-if-exists="$root/.env" "$root/packages/crew/src/chaos/test-support/judge-main.ts" "$@"
  fi
done
exec pnpm exec tsx "$root/packages/crew/src/chaos/test-support/judge-main.ts" "$@"
