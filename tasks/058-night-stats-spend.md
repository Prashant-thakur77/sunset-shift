# Task 058: night-stats reports the night's final spend

`scripts/night-stats.ts` sets `spend` from the last `budget_checked` event (`event.kind ===
KIND.budget`, `data.spentUsd`). On 20 December that event came at 00:10:57 with $2.785427, but runs
settled after it: the `controller.night_ended` event at 00:14:03 has `data.spentUsd` 2.96935, and the
morning report (which reads the spend ledger) says $2.97. So `pnpm night:stats` printed `spend: $2.79`
and the build journal copied the lower figure.

Change `scripts/night-stats.ts`:

1. When the night's events include a `controller.night_ended` event with a finite numeric
   `data.spentUsd`, `spendUsd` is that value (the last such event if there are several).
2. Otherwise keep the current fallback: the last `budget_checked` `spentUsd`.
3. Use the existing event-kind constant for `controller.night_ended` if one exists in the code
   (search `night_ended`); do not add a string literal if a constant exists.
4. Tests beside the script (its existing `*.test.ts`): one where a later `night_ended` spend wins
   over an earlier `budget_checked` one, one with no `night_ended` event that keeps the fallback, and
   one where `night_ended` has no numeric `spentUsd`, which also keeps the fallback.

Run `pnpm lint`, `pnpm typecheck` and `pnpm vitest run scripts` (never watch mode). Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file. Then run
`pnpm night:stats --runs-dir runs --epoch 2026-12-20` and check it prints `spend: $2.97`.

Commit with the message `Report the night's final spend in night-stats`.
