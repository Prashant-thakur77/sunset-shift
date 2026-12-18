#!/usr/bin/env bash
# Runs `pnpm sunset night --epoch <epoch> [args...]` and starts it again with the same epoch when it
# exits with a code other than 0 or 3 (3: the lease is held by another process).
#
# Usage: scripts/supervise.sh <epoch> [sunset night args...]
#
# At most 5 restarts in any 60 minutes; after that it stops with exit code 1. On SIGTERM or SIGINT the
# signal goes to the child, the child is waited for, and there is no restart. Every start and exit is
# logged with an ISO timestamp to <runs-dir>/<epoch>/supervise.log (--runs-dir in the arguments,
# default runs/ in the repository root).
#
# SUNSET_NIGHT_CMD replaces `pnpm sunset` with another program (a test stand-in); it is called as
# `$SUNSET_NIGHT_CMD night --epoch <epoch> ...`. SUNSET_RESTART_DELAY (seconds, default 5) is the
# pause before a restart. Neither changes any check of the night.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
max_restarts=5
window_s=3600

if [[ $# -lt 1 ]]; then
  echo "usage: scripts/supervise.sh <epoch> [sunset night args...]" >&2
  exit 2
fi
epoch="$1"
shift

runs_dir="$root/runs"
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  if [[ "${args[$i]}" == "--runs-dir" && $((i + 1)) -lt ${#args[@]} ]]; then
    runs_dir="${args[$((i + 1))]}"
  fi
done
mkdir -p "$runs_dir/$epoch"
log_file="$runs_dir/$epoch/supervise.log"

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$log_file"
}

if [[ -n "${SUNSET_NIGHT_CMD:-}" ]]; then
  cmd=("$SUNSET_NIGHT_CMD" night --epoch "$epoch" "$@")
else
  cmd=(pnpm --dir "$root" sunset night --epoch "$epoch" "$@")
fi

child=0
stopping=0
# The chaos monkey (`--chaos`) watches this pid and stops when the supervisor is gone.
export SUNSET_SUPERVISOR_PID=$$
forward() {
  stopping=1
  log "signal $1 received"
  if [[ "$child" -ne 0 ]]; then
    kill -s "$1" "$child" 2>/dev/null || true
    # A background child of a non-interactive shell may ignore SIGINT: ask it to end as well.
    if [[ "$1" == "INT" ]]; then kill -s TERM "$child" 2>/dev/null || true; fi
  fi
}
trap 'forward TERM' TERM
trap 'forward INT' INT

restarts=()
while true; do
  log "start: ${cmd[*]}"
  "${cmd[@]}" &
  child=$!
  code=0
  set +e
  wait "$child"
  code=$?
  # A trapped signal ends `wait` early; wait again until the child is gone.
  while kill -0 "$child" 2>/dev/null; do
    wait "$child"
    code=$?
  done
  set -e
  log "exit: code $code"
  child=0

  if [[ "$stopping" -eq 1 ]]; then
    log "stopped by signal, no restart"
    exit "$code"
  fi
  if [[ "$code" -eq 0 || "$code" -eq 3 ]]; then
    exit "$code"
  fi

  now="$(date +%s)"
  recent=()
  for t in ${restarts[@]+"${restarts[@]}"}; do
    if ((now - t < window_s)); then recent+=("$t"); fi
  done
  restarts=(${recent[@]+"${recent[@]}"})
  if [[ "${#restarts[@]}" -ge "$max_restarts" ]]; then
    log "giving up: $max_restarts restarts in the last 60 minutes"
    echo "supervise: $max_restarts restarts in 60 minutes, stopping" >&2
    exit 1
  fi
  restarts+=("$now")
  log "restart ${#restarts[@]} of $max_restarts allowed in 60 minutes"
  sleep "${SUNSET_RESTART_DELAY:-5}" &
  child=$!
  wait "$child" || true
  child=0
  if [[ "$stopping" -eq 1 ]]; then
    log "stopped by signal, no restart"
    exit "$code"
  fi
done
