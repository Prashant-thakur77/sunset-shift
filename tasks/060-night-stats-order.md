# Task 060: night-stats checks that the log's clock never runs backwards

A judge reading `runs/<epoch>/events.jsonl` wants to know the timestamps were written as the night
happened: each event at or after the one before it. `scripts/night-stats.ts` already reports the
largest gap and the unreadable lines, but not the order. The 20 December log (8,841 events) has no
event earlier than the line before it; tonight's log should be checked the same way.

Change `scripts/night-stats.ts`:

1. Add `outOfOrder` to `NightStats`: `{ count: number; first?: { ts: string; previousTs: string } }`.
   Walk the parsed events in file order (the order `parseEvents` returns them, before any sorting)
   and count every event whose `at` is earlier than the `at` of the event just before it. `first`
   is the first such event's `ts` and the `ts` of the event before it; leave `first` out when the
   count is 0 (the type uses `exactOptionalPropertyTypes`).
2. The text output gets one more line after the largest-gap line: `timestamps in order: yes` when
   the count is 0, otherwise `timestamps out of order: <count> (first <ts>, after <previousTs>)`.
3. `--json` includes `outOfOrder` as is.
4. This is a report, not a verification: `--verify` and the exit codes do not change.
5. Tests beside the script (its existing `*.test.ts`): a log in order (count 0, no `first`, text
   says `timestamps in order: yes`); a log with two events that step back, where `first` names the
   first one and the text line shows the count; and equal timestamps on neighbouring lines, which
   count as in order.

Run `pnpm lint`, `pnpm typecheck` and `pnpm vitest run scripts` (never watch mode). Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file. Then run
`pnpm night:stats --runs-dir runs --epoch 2026-12-20` and check it prints
`timestamps in order: yes`.

Commit with the message `Report whether a night's timestamps are in order`.
