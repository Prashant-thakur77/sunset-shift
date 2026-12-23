# Task 154: two findings of SonarQube and one of the review on pull request 131

- SonarQube `typescript:S6959` (bug): `reduce()` without an initial value in `packages/challenger/src/class-reader.ts` (about line 272) and in
  `packages/challenger/src/framework-reader.ts` (about line 501). An empty list throws there. Give both an initial value, or write them so that an empty list has a
  defined answer. Look at the callers: an empty list must end in the same result as "nothing found" does today, never in a crash. One test for each with an empty list,
  through the exported function that reaches it; when the list can never be empty, say in one comment why, and still give the initial value.
- `packages/crew/src/pipeline.ts`, `migrationBody()`: `fromClassMajor` takes the highest observed class version. Take the lowest (`Math.min`), as `oldMajor` in the two
  files above does. A `module-info.class` makes the highest one Java 9 for a Java 8 module. Add or adjust one neighbouring test with `observed: [52, 53]`.

Run only the test files of these three source files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
