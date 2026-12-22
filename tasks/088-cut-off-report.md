# 088: a cut-off test report still names its failure

In the rehearsal of 22 December the Java 17 build of `sunset-shift-fleet/Just-Evaluator` ended with a
failing test, and one Surefire report was cut off in the middle of an `<error>` element. Reading it
threw `malformed XML at line 1: Invalid '[ "testsuite", "testcase", "error" ]' found`, so the whole
residue became `unexplained failure: the build could not start: malformed XML ...`. Tirion's first
session had nothing to work with ($0.47, refused). The second got the real cause
(`InaccessibleObjectException`) and fixed it in a minute.

A cut-off report must never count as a pass (`packages/challenger/src/surefire.ts` says so), and
this stays. What changes is what a failed build tells.

1. In the codemod's build check (`packages/crew/src/agents/codemod.ts`, around the residue and
   "the build could not start"): when the build ran and a report cannot be parsed, the residue still
   holds the failing tests of all readable reports, plus one entry for the unreadable one: the test
   class taken from the file name (`TEST-<class>.xml`), and as its cause what can still be read: the
   `message`/`type` attributes and the first `Caused by:` of the cut `<error>` or `<failure>`, else
   the `<class>.txt` report beside it, else "its report is cut off: the test process ended before it
   was written". Compiler errors and `[ERROR]` lines of the console are used as they are today.
2. The same for the Challenger's checks and wherever else a report is read to explain a failure
   (`failure-text.ts`, `frozen_oracle`, the Migrator's evidence). The verdict does not change: an
   unreadable report is a failed check. Only its text gets better.
3. "The build could not start" is said only when Maven did not run.
4. The texts go through the same redaction and length limits as the others.
5. While you are there: `packages/crew/src/pipeline.ts` maps the codemod's refusals for the Migrator
   and drops their `cause` and `test`. Pass both on.
6. Tests for each point, with a report cut in the middle of an `<error>` element, one cut before any
   `<testcase>`, and an empty file.
7. Run the tests of the files you changed with `pnpm exec vitest run <files>`, then
   `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
