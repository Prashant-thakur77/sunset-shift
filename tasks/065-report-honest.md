# Task 065: Report the shift's real hours, every restart and every machine fault

The morning report understates what went wrong. Three corrections, all in `packages/report/src`.

1. "While you slept (17:50 to 00:14 UTC)" for 2026-12-20 starts at the first event, which is the Scout
   reading repositories before the window opened. Show the shift itself, from the first
   `controller.planned` event (fall back to today's rule when there is none) to the last event, and
   when scouting began earlier say so after it: `While you slept (22:01 to 00:14 UTC; scouting from
   17:50)`. See `realWindowOf` in `facts-extra.ts` and `render.ts` line 309.
2. Restarts. The supervisor writes `runs/<epoch>/supervise.log`, one line per start and per exit, for
   example `2026-12-22T04:46:19Z exit: code 0` and `... exit: code 134`. Read it when it is present
   (`scripts/supervise.sh` shows the exact format). Count the exits that were not code 0, and say in "What
   went wrong": `The crew's process stopped 3 times and the supervisor started it again; 2 of them ran
   out of memory (exit code 134).` Code 134 is an abort: call it out of memory only when the log or the
   night's own log says so, and otherwise say `aborted (exit code 134)`. Without the file nothing
   changes. An unreadable line is ignored.
3. Faults of the machine. A Tirion session that never started is the crew's fault and not the module's.
   Count the `tirion.error` events that have no `tirion.session` event with the same `data.key`, and say
   in "What went wrong" how many sessions never started, the first and last time, how many modules were
   parked because of it, and the first line of the message in plain words. When spend was settled as an
   estimate (`tirion.settled` with `estimated: true`), the cost line says how much of the total is
   measured and how much is an estimate, for example `$32.51, of which $26.00 is an estimate for sessions
   that reported no cost`.

All of it is read from stored files, with its source on the fact as the others have. The Markdown, HTML,
text and chat versions stay in step, and the chat version keeps its length limit. Numbers use the
existing format helpers.

Tests beside the code with small fixtures, no network, for each correction and for the case where
the file or event is absent.

Run `pnpm lint`, `pnpm typecheck` and the tests of `packages/report`. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file.
