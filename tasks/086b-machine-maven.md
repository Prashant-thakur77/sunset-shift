# 086b: a test that depends on the machine's own Maven

`eval/arms/arms.test.ts`, "arm D: the crew > says which program the night is missing before it
starts", passes here and fails in CI: the CI machine has Maven at `/usr/bin/mvn`, so the system
folders of `childPath()` find that one first.

1. Make the test independent of what is installed in the system folders. Prefer a small injected
   parameter (the list of system folders, with the real one as its default) over skipping. The same
   for any other new test of tasks 086 and 092 that would change with a Maven or a Tirion in
   `/usr/bin`; check them by reading, and say which you looked at.
2. The rule stays: the system folders come first, `<MAVEN_HOME>/bin` after them.
3. Run `pnpm exec vitest run eval/arms`, `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
