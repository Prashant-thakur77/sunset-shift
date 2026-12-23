# Task 150: two real-JDK tests expect the new word for a fuzz check without a target

Since task 128 a fuzz check with nothing to fuzz is `not_run`, not `passed`. `packages/challenger/src/tmpdir.java.test.ts` line 104 expects `fuzz:passed` where the module has no
changed public entry point; it now gets `fuzz:not_run`, which is right. `packages/challenger/src/challenge.java.test.ts` line 83 may expect the same: look at its
fixture, and change it only when no public entry point changed there. Edit these two test files only. Do not run them (they need real JDKs, I do that).
Finish with `pnpm typecheck` and `pnpm exec biome check packages/challenger/src`. No command may take more than 90 seconds.
