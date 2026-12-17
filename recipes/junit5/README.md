# junit5 pack

Moves JUnit 4 tests to JUnit 5 (Jupiter) on Maven projects that are already on Java 17.

- Recipe: `org.openrewrite.java.testing.junit5.JUnit4to5Migration` from
  `org.openrewrite.recipe:rewrite-testing-frameworks:3.44.0`, run with
  `org.openrewrite.maven:rewrite-maven-plugin:6.46.1` from the command line. The recipe artifact is
  under the Moderne Source Available License: it is downloaded and run, never copied into this
  repository.
- JDK 17 for the step and the build; class version 61.
- `challengeMode: test-migration`: the Challenger compares old and new test methods instead of
  the frozen file hashes (see `packages/challenger/src/test-migration.ts`). Only this pack file
  may set it; every verdict in this mode requires a person's approval before a merge.
- Versions: `junit:junit:4.13.2` before, `org.junit:junit-bom:5.14.5` after.
- Fixture: `packages/crew/fixtures/junit4`, run by `packages/crew/src/agents/junit5.java.test.ts`
  on JDK 17 after `scripts/prime-maven.sh`.
