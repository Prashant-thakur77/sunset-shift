# Count the calls of failing tests, not their ids

A reviewer found this on pull request 139. `packages/crew/src/pipeline.ts`, `migrationBody()`, passes
`failedBefore: manifest?.failingBefore?.length`. That counts test ids (`Class#method`). `testsRun` is
`totals.executed`, which counts calls: a parameterised method with 3 calls counts 3 there, and once in
`failingBefore`. The text of the pull request subtracts one from the other, so its number is wrong for such tests.

1. In `migrationBody()` pass the number of failed calls. Look first at the types in
   `packages/challenger/src/manifest.ts` (`totals`, `results`) and `surefire.ts`: when `totals` already holds the failed
   (and error) calls, use that; otherwise sum them over `results`. The manifest may lack a part (see the comment
   in the function): then leave the value out. If skipped calls count in `executed`, say so in your summary.
2. Correct the comment of `failedBefore` in `packages/crew/src/pr-text.ts`.
3. Add a test in `packages/crew/src/pipeline.test.ts` (or where the body is tested) with one parameterised method of 3
   calls of which 2 fail: the text says 1 test passed before and 2 more already failed.

Rules: no command may take more than 90 seconds. Run only
`pnpm exec vitest run packages/crew/src/pr-text.test.ts packages/crew/src/pipeline.test.ts`, `pnpm typecheck` and `pnpm lint`.
Strict TypeScript, no `any`, no attribution lines. Do not commit.
