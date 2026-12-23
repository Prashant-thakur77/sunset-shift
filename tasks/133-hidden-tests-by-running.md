# Task 133: hidden tests are found by running them, not by reading the POM

Files: `packages/challenger/src/manifest.ts` (`capture`), `packages/challenger/src/build-settings.ts`
and their tests. Seen in the night 2026-12-22 in two repositories, both parked with
`cannot capture: tests hidden by skipTests in pom.xml`:

- `babbler` (27 modules, about 1,180 tests): `<skipTests>true</skipTests>` stands in the configuration of
  `maven-failsafe-plugin` only. The author skips the integration tests by default. The unit tests run.
- `SansOrm`: `<skipTests>${skip.unit.tests}</skipTests>` in Surefire, and no POM defines
  `skip.unit.tests`. Maven treats that as not set. On Java 8 `mvn test` runs 85 tests, all green.

`capture` stops at the first flag for which `hidesAllTests` is true, before it runs anything.

## What to build

1. `capture` runs the tests as usual even when such a flag is present. When a hiding flag exists and no
   test ran (`totals.executed` is 0), it fails with today's message, so a repository that really hides its
   tests ends as it does now. When tests ran, the capture goes on.
2. A module of kind `pom`, or one whose inventory holds no test, must not newly fail: keep today's
   behaviour for them, except that a flag which hides nothing no longer stops the capture.
3. When a hiding flag exists and only a part of the inventory's test methods has a result, the capture
   goes on as it does today for a method without a result. Check what happens to such methods now and
   write it into the test, so nothing is counted as checked that did not run.
4. The flags stay in the manifest's `settings`. The comparison of a patch with the manifest does not
   change: a patch that adds or changes any of these flags, in Surefire or in Failsafe, is refused as
   today. Prove it with a test for each of the two plugins.
5. An event says that a flag was present and tests ran: the setting, the file and the number of tests.

Do not change which patches are refused. Do not pass `-DskipTests=false` or anything like it to Maven:
the tests must run the way the author's build runs them.

## Tests

Failsafe `skipTests` with a runner that returns results: captured, flag stored. Surefire `skipTests` with
an undefined property and results: captured. Surefire `skipTests` true and no results: today's error.
`maven.test.skip` true and no results: today's error. A patch adding `skipTests` to Surefire, and one
adding it to Failsafe, against such a manifest: refused.

Finish with `pnpm lint`, `pnpm typecheck` and the challenger package's tests.

## Added on 23 December: test reports in a folder of their own

Seen in `logstash-logback-encoder`: the POM sets surefire's `reportsDirectory` to
`target/surefire-reports/default`. The crew looks for `TEST-*.xml` directly in `target/surefire-reports`, finds
none and parks the module with "no test ran on the old JDK", although the tests ran. Look for `TEST-*.xml`
anywhere below `target`, once per class and only files newer than the start of the run; when the same class is
in two folders, every report counts and one failure is a failure. Everything that reads or removes reports
(capture, challenge, coverage, the test writer) uses the same helper. Test: reports in a subfolder are
found; an old report from before the run is not counted.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only the
test files next to the files you changed, a few at a time. I run the full suite and the tests with real JDKs.
