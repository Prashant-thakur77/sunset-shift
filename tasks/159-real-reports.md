# Task 159: read only real test reports, and judge a parent as it was measured

A review found three faults. Files: `packages/challenger/src/maven.ts`, `manifest.ts`, `challenge.ts` and their tests only.

1. **Test data is read as test results.** `findReportFiles` takes `TEST-*.xml` anywhere below `target`, also in `target/test-classes` and `target/classes`, where Maven
   copies `src/test/resources/TEST-foo.xml` with a new time. A project with `skipTests` then seems to have run tests, and a cut-off sample file makes the module
   unusable. Do not go into `classes`, `test-classes` and `generated-*` directly below `target`.
2. **A parent that is not the root can be measured but never accepted.** The capture runs `separateParentChildren` from the repository's root (`-pl … -am test`), but
   `challenge` runs `mvn test` in the parent's own folder and finds no test, so every patch is refused with `test_count_dropped`. Use the same list in `challenge` for the
   Maven run, for the scan of the class versions and for the test results; `options.repoGuard` carries the root and the module path. Use one function for both sides, so
   that they cannot differ. The behaviour of these modules is not compared here: when the list is not empty, the golden check's detail says so and it is `not_run`, never
   `passed`.
3. **The hidden-tests message hides the cause.** In `capture`, the check for a hiding flag comes before `mavenCause`. When Maven exited with an error and a cause is found, report
   the cause first and add the flag: `cannot capture: Maven failed on the old JDK: <cause> (skipTests in pom.xml is set too)`. With exit 0 it stays as today.

Tests: a sample report below `target/test-classes` and one below `target/surefire-reports` and `target/custom`; a cut-off sample; a parent beside its modules, captured and
then challenged with an unchanged tree through fake runners: accepted; the two messages of point 3.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. See each new test fail before its fix. Change nothing else: other people work on the other files of this package at the same time.
