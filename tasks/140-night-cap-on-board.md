# Task 140: the board shows the running night's own cap

## Seen (night 2026-12-22)
While the night ran, Night Control said `$64.76 of $20.00`. The night's cap was $250. The board read $20 from its
own process, because only `controller.night_ended` and `budget_checked` set the cap of a night and neither had one.
`controller.planned`, the event that opens the night, holds `data.capUsd` (250) all along. The doc comment
of `packages/dashboard/src/night.ts` already names that event.

## Wanted
`buildNight` (or the function that now computes `nightCap` and `checkedCap` in that file) also takes `capUsd` from
`controller.planned`. Order: `controller.night_ended`, then the latest `budget_checked` that has one, then the latest
`controller.planned`, then the configured cap. A night that only has `controller.planned` gets `capFrom: "night"`.

## Tests
In the existing test file of that module: a running night with `controller.planned` at 250 and a configured cap of 20
shows 250 from "night"; without `controller.planned` it still shows the configured cap; `night_ended` wins over both.
Finish with `pnpm typecheck`, `pnpm lint` and the tests of `packages/dashboard`.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only
the test files next to the files you changed, a few at a time. I run the full suite.
