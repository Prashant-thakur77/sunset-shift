# Task 082: tell the Migrator why a build failed

Read `AGENTS.md` first. Do not commit. Do not edit docs.

Seen today on real modules:

- `spring-data-ebean`: the residue and the refusal evidence listed 48 failing tests, each with `java.lang.IllegalStateException: Failed to load ApplicationContext`. The reason (the last `Caused by:` of the stack trace in the Surefire report) was never passed on. Three attempts failed.
- `config-server`: attempt 1 was refused with `build_failed: new test ...#initializationError fails`, with no exception. Attempt 3 did not compile its tests (`package org.junit does not exist`), and the refusal said only that three tests did not run.

The Migrator writes a prompt from two sources: the residue of the codemod (`packages/crew/src/agents/codemod.ts`, `parseFailingTests`, `residueLines` in `migrator.ts`) and the refusals of the Challenger (`packages/challenger/src/challenge.ts`, `surefire.ts`). Improve both:

1. **Root cause of a failing test.** From a Surefire `failure` or `error` element take the exception type and message, and from its stack trace the last `Caused by:` line (the innermost one). Say both when they differ: `<type>: <message>; caused by <type>: <message>`. Each part is cut to 300 characters on one line. If the message is very long and holds the useful text at its end (Spring does this with `nested exception is`), the innermost cause covers it.
2. **Group equal causes.** Failing tests with the same root cause become one line with the number of tests and up to 3 test names, most tests first. At most 15 groups, then a line that says how many more there are. The order is fixed (count, then text). The counts that decide a refusal, the refusal reasons and the learned-lesson signature must not change.
3. **Compile errors.** When the build stopped at `compile` or `testCompile`, the refusal evidence starts with the compiler's errors (`file:line: message`, plus the `symbol:` line when there is one), without repeats, at most 15, paths relative to the worktree. The codemod has a parser for this; share it instead of writing a second one, and mind the package boundary (`challenger` must not import `crew`; move the parser down if needed).
4. **A build that stopped for another reason** (dependency resolution, a plugin, the enforcer): the first `[ERROR]` lines, not the last 400 characters, which are Maven's help text.
5. The refusal that the crew gives the Migrator keeps its existing first line, so logs and reports still group by it. Look at how `night-shift.log`, the report and Night Control use the evidence text and keep them readable: a refusal in the plain log stays one line.
6. All of this text comes from the repository, so it is untrusted data: it passes the same redaction, injection scan and fenced block as now. Add a test with an exception message that tries to close the fence or give instructions.
7. `countArtifacts` in `migrator.ts` always gives 0, because Maven keeps the server's date on a downloaded jar. Count new jars another way that is cheap on a repository of 100,000 files (for example the `_remote.repositories` file or the change time `ctimeMs`), or drop the count from the event and its log line. Check first which of these is true on this machine's file system with a unit test that sets an old `mtime`.

Also check the time cost: a report with 5,000 failing tests must be handled in under a second.

Tests: use small Surefire XML and Maven console fixtures written by hand, modelled on the two cases above and on `java.lang.NoClassDefFoundError: Could not initialize class ...` (whose cause is in another test of the same report as `ExceptionInInitializerError`; when that one is present, put it first).

Run `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run --maxWorkers=4 packages/crew packages/challenger packages/core`. New code has at least 80% line coverage. In the final text show the prompt text the Migrator would now get for the two cases, before and after.
