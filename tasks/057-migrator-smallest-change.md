# Task 057: Tell the Migrator to make the smallest change that builds on the target runtime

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

Change:

1. In `.tirion/agents/migrator.md`, add one rule to the Rules list, after the frozen-tests rule:

   > - Make the smallest change that builds and passes the tests on the target runtime. Raise a
   >   dependency, plugin or framework version only when the build or the tests fail without it,
   >   and then to the lowest version that works. Do not move a framework such as Spring Boot to a
   >   new major or minor line unless there is no other way to build. Name each version you raised in
   >   `summary`, with the reason.

   Keep the rest of the file as it is.
2. If any test pins the agent body text or its length (see `packages/crew/src/agents/migrator.test.ts`
   around the `agentBody(readFileSync(...migrator.md))` use), update it so it still checks the body
   reaches the prompt. Do not weaken any other assertion.
3. Add one row to `docs/deviations.md`, in its table format, at the end:
   `| Migrator agent file | The plan leaves the size of version upgrades to the agent | The smallest-change rule was added on 21 December after arms A and B of the held-out run were scored and before arm D ran. Arm B's prompt is unchanged, so B and D differ in this rule as well as in the crew |`

Run `pnpm lint`, `pnpm typecheck` and `pnpm vitest run packages/crew` (never watch mode). Lint may
report `.design/palette-check.mjs`, which is not part of the repository: ignore only that file.

Commit with the message `Ask the Migrator for the smallest change that builds on the target runtime`.
