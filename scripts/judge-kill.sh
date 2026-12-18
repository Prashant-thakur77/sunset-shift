#!/usr/bin/env bash
# The judge's kill test: runs one night on the built-in fixtures against a local fake remote,
# SIGKILLs the whole process group at a moment chosen from the seed, starts the night again, and
# prints what happened. Exit 1 if a side effect was repeated or a module was lost.
#
# Usage: scripts/judge-kill.sh [--seed N]
# No keys and no network: the remote and Tirion are local stand-ins. Runs from any directory.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
exec pnpm exec tsx "$root/packages/crew/src/chaos/test-support/judge-main.ts" "$@"
