# Say in the pull request text that the tests passed after the change

## Why

The text of a migration pull request (`packages/crew/src/pr-text.ts`) says "32 tests ran before the change; the
test files are unchanged". It does not say that the same tests ran again after the change. On
sunset-shift-fleet/simulator-google-sheets#5 the reviewer blocked the merge with "Tests were run before the
change, not after the Java 17 migration". They had run and passed: the Challenger's frozen oracle
(`packages/challenger/src/challenge.ts`, around line 394 to 480 and 579) runs them on the new version and
refuses a patch when a test that passed before is missing or fails. No pull request opens without that check.

## What to do

1. In `packages/crew/src/pr-text.ts` add an optional input
   `/** Tests that already failed before the change (the size of the manifest's `failingBefore`). */
   failedBefore?: number | undefined;`
2. When `testsRun` is positive, replace the sentence part "N tests ran before the change" with:
   - no failing test before: `the 32 tests that passed before the change ran again on Java 17 and pass`
     (one test: `the 1 test that passed before the change ran again on Java 17 and passes`);
   - with `failedBefore` positive and smaller than `testsRun`: use `testsRun - failedBefore` as the number and add
     ` (2 more already failed before it)`.
   - when `failedBefore` is not smaller than `testsRun`: leave the tests sentence out.
   Use the existing `target` value ("Java 17", or "the new Java" when the version is not known) instead of a
   fixed "Java 17". The part "the test files are unchanged" stays as it is, after it.
3. In `packages/crew/src/pipeline.ts`, `migrationBody()`, pass `failedBefore: manifest?.failingBefore?.length`. The
   manifest may lack the part (see the comment there).
4. Check in `packages/challenger/src/manifest.ts` whether `totals.executed` counts the failing tests too. If it
   does not, the subtraction is wrong: then use `testsRun` as it is and say so in your summary.
5. Correct the comment of `testsRun` if it no longer fits.

## Tests

- `packages/crew/src/pr-text.test.ts`: no failing test, one test, some failing tests, all failing, unknown Java version.
- Every other test that expects the old sentence: update the expected text (`grep -rn "ran before the change" packages`).

## Rules

- No command may take more than 90 seconds. Run only the neighbouring tests:
  `pnpm exec vitest run packages/crew/src/pr-text.test.ts packages/crew/src/pipeline.test.ts`, then
  `pnpm typecheck` and `pnpm lint`. Never run the whole suite and never use watch mode.
- Strict TypeScript, no `any`. No attribution lines. Do not commit.
