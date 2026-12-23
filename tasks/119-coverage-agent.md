# Task 119: never read a coverage of 0 from a run in which the coverage agent did not work

Repository clone: the current working directory, based on main. Do not push and do not commit.

`xsync` binds `jacoco-maven-plugin` 0.8.6 `prepare-agent` in its POM. `Characterizer.measure`
(`packages/crew/src/agents/characterizer.ts`) adds `org.jacoco:jacoco-maven-plugin:0.8.16:prepare-agent`
on the command line. Both goals prepend their agent to `argLine`, so the test JVM starts with two agents of
different versions, dies with `StackOverflowError` in `org.jacoco.agent.rt…$jacocoInit` ("FATAL ERROR in
native method: processing of -javaagent failed"), no test runs, `target/jacoco.exec` is an empty file, and
because of `-Dmaven.test.failure.ignore=true` Maven still succeeds. The report then says 0 of 638 lines.
The crew asked Tirion for tests, a person merged them, the coverage was 0 again, and the second Test
Keeper session rightly changed nothing: the module parked for a fault of the crew's own.

`chemicaltagger` shows a second cause. Its POM sets `<argLine>-Xms512m -Xmx1024m</argLine>` in the
Surefire configuration, without `@{argLine}`, so the agent that `prepare-agent` puts into the property is
never used. Its tests ran and passed (`target/surefire-reports/TEST-*.xml`, more than 0 tests), there is no
`jacoco.exec`, and the crew said "no test ran in the module", coverage 0, and asked for tests twice. A POM
property `argLine` that the configuration repeats, a `<jacoco.skip>true</jacoco.skip>` and a custom
`destFile` in the project's own JaCoCo configuration have the same effect.

**Cause A, two agents.**

1. In `measure`: when Maven succeeded but the agent did not start, measure once more with the plugin
   coordinates without a version (`org.jacoco:jacoco-maven-plugin:prepare-agent`, `:report`), which
   resolve to the version the POM sets. With the same version the goal replaces the agent instead of
   adding one. The agent did not start when `target/jacoco.exec` exists and is empty, or a file
   `target/surefire-reports/*.dumpstream` says `processing of -javaagent failed`. The project may
   have moved the file: `get-kanban-simulation` (104 tests, JaCoCo 0.8.7) sets `destFile` and `dataFile` to
   `target/coverage-reports/jacoco-unit.exec`, so look for `*.exec` anywhere below `target`, and rely on
   the dumpstream first. Remove both kinds of
   file and the old report before the second run (inside the disposable worktree). Emit one event
   `coverage_agent_conflict` with the reason, and give it plain words in the log: "the project brings
   its own coverage agent, so coverage is measured with that one".
2. When the second run's agent does not start either, stop with `coverage_unavailable` and a reason that
   says so. Never report 0 coverage, and never start the Test Keeper, from a run whose agent failed.

**Cause B, the agent never attached.**

2b. When Maven succeeded, there is no `jacoco.exec`, and the Surefire reports of the module say that at
   least one test ran (not skipped; `surefire.ts` or the manifest code in `packages/challenger` reads such
   reports, reuse it): measure once more with the agent given to the JVMs directly. Take the agent jar
   `org.jacoco:org.jacoco.agent:0.8.16:runtime` from the crew's local repository (the plugin needs it, so
   it is there after `prepare-agent`; find it by its path below the local repository), and pass
   `-javaagent:<jar>=destfile=<dir>/target/jacoco.exec,append=true,includes=<packages>` through
   `JAVA_TOOL_OPTIONS`, joined with what the Maven runner already sets there (it sets
   `java.io.tmpdir`; do not lose it, and mind that paths may hold spaces). `<packages>`: the packages of the
   module's production classes, so that Maven's own JVM adds nothing. Then `test` and `:report` run
   without `prepare-agent`. If the runner has no way to add a JVM option, add an optional field to its
   options. Event `coverage_agent_attached`, in plain words: "the project sets the test JVM's options
   itself, so the coverage agent is attached directly".
2c. When that gives no usable result either: `coverage_unavailable` with the reason.
   "No test ran in the module" is said only when the Surefire reports are missing or count no test.
**Cause C, generated code counts as code without tests.**

`tikvclient` has 45,785 lines in eleven files that the protocol buffer compiler wrote and one class that a
person wrote. `jabci` is the same. The Test Keeper aimed at the generated classes and wrote tests that
write a message and read it back with the same class, which show nothing about the project.

2d. Leave source files out of the coverage figure when they say themselves that they are generated: a
   comment before the first type declaration holds both `generated` and `do not edit` (any case, in one
   comment). Nothing else counts as generated: no guess from names, folders or size. Read the files from
   the worktree and match them to the report by package and file name.
2e. The ratio is then covered lines of the other files divided by all lines of the other files, for the
   floor and for the figure in the log. Event `coverage_generated_left_out` with the number of files and
   lines, and one line in the log. If no other file with code is left, use the figure of the whole module
   as today.
2f. Give the Test Keeper's prompt the list of files that are left out (at most 20 names and the count),
   with the sentence: "These files are generated; do not write tests for them." The gate on new code and
   the frozen test inventory do not change.

3. If another place starts the crew's JaCoCo with a pinned version in a project's build (search for
   `JACOCO`), give it the same treatment through the same helper.
4. Tests beside the code with the fake runner, no network: conflict then success, conflict twice, no
   conflict (one run only), generated files left out, a file with only one of the two words counted, a
   module with generated files only, empty exec without a dumpstream, own `argLine` with tests that ran, own `argLine`
   and no test, a moved exec file, and a real-JDK test for cause B in a `*.java.test.ts` file if the existing Java tests
   can run Maven offline (skip this one if they cannot). At least 80% coverage of new lines.

Change nothing else. Run at the end: `pnpm typecheck`, `pnpm lint`, `pnpm exec vitest run packages/crew`.
If a command is refused, go on without it and say so in the final message.

## Also: tests that change nothing are asked for only once (added 04:38 UTC, poli)

`poli` (JaCoCo 0.8.3 in its POM, cause A) measured 0 seven times in one night. Six test pull requests were
written, reviewed and merged, a seventh was opened, and the migration never began. Each one cost a review of the
monthly allowance. So, next to causes A to C: when a test request of the module was merged and the coverage
measured afterwards is not higher than before it, do not open another one. Park with `coverage_unmoved`, both
figures and the reason in plain words: "the merged tests did not change the measured coverage, so the measurement
is in doubt". At most two test requests for a module in one night, whatever the figures say.
