# Task 047: night stats, a checksum file and a verify command for runs/

A judge needs three facts about a stored night, from the files alone, without trusting our prose:
how long it ran unattended, how much of that time the crew was working, and whether the files were
changed after the night.

## Build

Add `scripts/night-stats.ts` and the root script `"night:stats": "tsx scripts/night-stats.ts"`.

`pnpm night:stats --runs-dir <dir> --epoch <YYYY-MM-DD> [--json] [--write-sums] [--verify]`
reads `<dir>/<epoch>/events.jsonl` (one JSON event per line: `ts`, `epoch`, `agent`, `kind`, optional
`repo`, `module`, `data`) and prints:

- `start`: the `ts` of the first `controller.planned` event; if there is none, the first event.
- `end`: the `ts` of `controller.night_ended`; if there is none, the last event, and say `(no night_ended event)`.
- `span`: end minus start, as `Hh MMm SSs`.
- `longest unattended stretch`: the longest interval between `start` and `end` with no
  `controller.started` event of a new process (a restart). Print the restart times. This is the number
  the six-hour rule is about, so it is printed first after `span`.
- `largest gap`: the longest time between two consecutive events, with both timestamps.
- `active minutes`: the sum, over modules, of the time from `module_started` to that module's end
  event (`module_merged`, `module_parked`, `module_refused` or `module_skipped`, which the pipeline's
  `finish()` emits as `module_${state}`; if a module has no end event, the end of the night), merged
  as intervals so overlapping lanes are not counted twice. Print it as minutes and as a share of the span.
- `modules`: counts of `module_started` and of each module end kind, and the parked reasons grouped
  with counts (first 80 characters of `data.reason`).
- `pull requests opened`, `merged`, `refused`: from the Gatekeeper events (`gatekeeper.pull_request`,
  `module_merged`, refusal events); zero is printed as zero, never left out.
- `spend`: the last `budget_checked` `data.spentUsd`, if any.
- `restarts`: count of `night_restarted`.

`--json` prints the same as one JSON object. Read the event kinds from the existing code
(`packages/core/src/plain-log.ts` lists them) instead of guessing; where a kind above does not exist,
use the one that does and say so in a comment.

`--write-sums` writes `<dir>/<epoch>/SHA256SUMS` in the `sha256sum` format (hash, two spaces, path
relative to the epoch folder, sorted by path), covering every file in the folder except
`SHA256SUMS` itself. `--verify` re-hashes and exits 1 naming each file that is missing, added or
changed, and 0 with `all N files match` otherwise. Both work with `sha256sum -c` too; the README
line says so.

Exit codes: 0 success, 1 verification failed, 2 usage error or no events file.

## Tests (`scripts/night-stats.test.ts`, no network)

Build small `events.jsonl` fixtures in a temp folder under `SUNSET_HOME` (the test support already
has a helper for temp dirs; use it):

- a seven-hour night with one restart at hour 2: span 7h, longest unattended stretch 5h, the restart
  time printed;
- two overlapping lanes: active minutes counts the overlap once;
- no `night_ended`: end is the last event and the note is printed;
- parked reasons grouped and counted;
- `--write-sums` then `--verify` passes; change one byte in one file and `--verify` exits 1 naming
  it; add a file and it is named as added;
- an empty or missing events file exits 2 with a message naming the path.

## Docs

Add one short section to `docs/operating.md`, "Checking a stored night", with the three commands
(`night:stats`, `--write-sums`, `--verify`, and the `sha256sum -c` equivalent).

Run `pnpm lint`, `pnpm typecheck` and `vitest run scripts --maxWorkers=2` (a night runs on this
machine; keep memory low). Commit with one short line, for example
`Add night stats and a checksum check for stored nights`. No body, no trailers.
