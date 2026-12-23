# Task 163: one limit for calls asked alone, and tests for fuzz

Two suggestions of the review of pull request 133:

1. `MAX_ASKED_ALONE` (`packages/challenger/src/golden.ts`) is meant per module, but `compareGolden` and `fuzz` each take their own 40. Share one allowance: `askAlone` takes a
   `budget: { left: number }`, asks at most `left` calls and lowers it. The caller that runs both checks for a module makes one `{ left: MAX_ASKED_ALONE }` and passes it to both through their
   options (optional; without it each makes its own, so other callers keep working).
2. The path in `packages/challenger/src/fuzz.ts` has no test. Add tests like those in `golden.alone.test.ts`: a refusal both builds give alone is dropped; a difference that stays shows the
   second answers in its evidence; a second try that fails stays; and one for the shared allowance (golden uses part of it, fuzz only the rest).

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
