# Task 108b: git fixtures for the Java tests, and a scan without a start time

Do not commit, do not touch docs, use no command substitution in commands.

1. `packages/crew/src/agents/characterizer.java.test.ts` (run by `vitest.java.config.ts`, not by the
   default config) passes a plain folder as `repo.path`. Since task 108 the Characterizer measures in
   a git worktree of `repo.baseCommit`, so both tests fail with `git worktree failed: fatal: not a git
   repository`. Make the tests build a real git repository from the fixture in their temporary folder:
   `git init`, a local `user.name` and `user.email`, `git add`, `git commit`, and use the real commit id
   as `baseCommit`. Set `SUNSET_HOME` through `ctx.env` to a temporary folder so the worktree lands
   there, as `packages/crew/src/base-commit.test.ts` does. Do not use the `checkout` or `headOf` seams:
   these tests must go through the real worktree. Keep what each test asserts. Change product code only
   if the real path shows a bug, and say so.
2. `newestScanRun` in `packages/tools/src/github/gates/sonar.ts`: when `after.startedAt` is null, the
   floor counts as infinitely new and every new scan run is dropped. When the floor has no start time,
   a run is newer when its id is higher. Add a test.

Run `pnpm exec vitest run packages/tools/src/github`, `pnpm typecheck` and `pnpm lint`. For the Java test
try `pnpm exec vitest run --config vitest.java.config.ts packages/crew/src/agents/characterizer.java.test.ts`;
if the sandbox cannot run it, say so and finish.
