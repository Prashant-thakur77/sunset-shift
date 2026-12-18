#!/usr/bin/env bash
# N kills of the fixture night: the whole crew, one agent, the Tirion worker, in turn from the seed.
# One CSV line per kill in results/chaos.csv (results/chaos-control.csv with --without-reconcile,
# which turns the gateway's reconcile step off, fake remote only). Lines are appended.
#
# Usage: scripts/chaos-soak.sh --kills N [--seed N] [--without-reconcile]
# Exit 1 on a repeated effect or a lost module; for the control run, exit 1 if nothing repeated.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
exec pnpm exec tsx "$root/packages/crew/src/chaos/test-support/soak-main.ts" "$@"
