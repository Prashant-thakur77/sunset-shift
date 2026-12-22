# 088b: a report cut off by the machine stays a machine fault

Task 088 throws `UnreadableReportError` when Maven ran and a report cannot be parsed. A full disk or a
killed process also leaves a cut-off report, and then `error.build.environmentCause` is set.

1. Everywhere a caught build error is asked for the machine's part (`errorEnvironmentCause` in
   `packages/challenger/src/run-dir.ts`, the codemod, the characterizer's baseline), an
   `UnreadableReportError` whose build has an `environmentCause` counts as that machine cause, so the
   check is "not run, environment" and is retried, and nothing is refused for it.
2. `error.build.timedOut` is said in the text: "Maven was stopped at its time limit" in place of
   "was stopped", when that is why.
3. Tests for both. Run the tests of the files you changed with `pnpm exec vitest run <files>`, then
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
