# 082c: a test that measures the machine

`packages/challenger/src/failure-text.test.ts`, "handles 5,000 failing tests in under a second",
failed in CI with 1,023 ms: coverage and a shared machine make it slow. The test is there to catch
work that grows with the square of the input.

1. Make it check that instead of a fixed second: compare the time for 1,000 and for 5,000 failing
   tests (the best of three runs each) and fail only when five times the input takes more than
   fifteen times as long, with a floor of 20 ms for the smaller time so that noise does not decide.
   Rename the test to say what it checks.
2. Look for other tests in `packages/` and `scripts/` that fail on a fixed time below five seconds
   of real clock time, and list them in the final text without changing them.
3. Run that test file, `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not use command substitution in the shell commands you run.
