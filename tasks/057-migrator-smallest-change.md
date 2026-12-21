# Task 057: Ask the Migrator for the smallest change that builds on Java 17

The Migrator's agent file (`.tirion/agents/migrator.md`) says nothing about how far to raise
dependency, plugin or framework versions. The first benchmark run (`results/eval-heldout-1-ABD.csv`,
21 December) shows the cost of that. Arm B, one Tirion run with a prompt that is just as open,
failed two repositories that the recipes alone passed:

- `DickChesterwood/fleetman-webapp`: Spring Boot moved to a newer line, the managed version of
  `mysql:mysql-connector-java` went away, and the POM no longer loads (`'dependencies.dependency.version'
  for mysql:mysql-connector-java:jar is missing`).
- `DreamJM/TLVCodec`: Spring Boot 2.2.4 → 2.7.18, Guava, JUnit, Surefire and Javadoc plugin all
  raised; the build broke.

The crew's own aim is a small, reviewable pull request per module, and the benchmark's headline
(MigrationBench's minimal migration) asks for the build and tests on Java 17, not for newer
libraries.

Change (the Tirion permission guard refuses writes under `.tirion/agents/`, so the rule goes in the
Java 17 pack's guide, which the Migrator's task file already includes under "Guide"; see
`packages/crew/src/agents/migrator.ts`, the `section(`Guide (...)`)` call):

1. In `recipes/java17/guide.md`, add a section right after the opening paragraph:

   ```
   ## Smallest change

   Make the smallest change that builds and passes the tests on Java 17. Raise a dependency, plugin
   or framework version only when the build or the tests fail without it, and then to the lowest
   version that works; the minimums under "Build plugins and libraries known to break on 17" are
   such cases. Do not move a framework such as Spring Boot to a new major or minor line unless
   there is no other way to build. Name each version you raised in your summary, with the reason.
   ```

   Keep the rest of the file as it is. Do not change `.tirion/agents/`.
2. If a test or a stored hash pins the guide's text or the pack's hash (search `recipes/java17` and
   `guide` in `packages/` tests and fixtures), update it so it checks the same thing as before. Do
   not weaken any other assertion.
3. Add one row to `docs/deviations.md`, in its table format, at the end:
   `| Java 17 pack guide | The plan leaves the size of version upgrades to the Migrator | A "Smallest change" section was added to \`recipes/java17/guide.md\` on 21 December, after arms A and B of the held-out run were scored and before arm D ran. Arm B's prompt is unchanged, so B and D differ in this rule as well as in the crew |`

Run `pnpm lint`, `pnpm typecheck` and `pnpm vitest run packages/crew` (never watch mode). Lint may
report `.design/palette-check.mjs`, which is not part of the repository: ignore only that file.

Commit with the message `Ask the Migrator for the smallest change that builds on Java 17`.
