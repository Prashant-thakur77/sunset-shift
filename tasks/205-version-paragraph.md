# Task 205: the version paragraph claims only what was read

No command may take more than 90 seconds. Run only the tests named below. Do not run the full suite.

`packages/crew/src/pr-text.ts` writes a paragraph that starts with "Against the base branch:". It says "Every other version is the
one the base branch has." and, with no moves, "no version is changed." Both can be false: `versionMoves` leaves out values with `${`, Java
version properties, moves whose artifact is not in the hunk, and added dependencies.

Change the paragraph:

- With moves: `Against the base branch, the POM files move these versions: spring-boot-starter-parent 2.2.6.RELEASE to 2.5.5; jacoco-maven-plugin 0.8.3 to 0.8.16. Commits before the last one on this pull request are earlier attempts of the crew that it dropped; please judge the whole change against the base branch, not against them.`
- With an empty list: only the second sentence, starting the paragraph: `Commits before the last one on this pull request are earlier attempts of the crew that it dropped; please judge the whole change against the base branch, not against them.`
- With the field missing: no paragraph, as now.
- More than 12 moves: `; and N more` at the end of the list, as now.

Nothing else is claimed. Correct the comments and the tests in `packages/crew/src/pr-text.test.ts` and `packages/crew/src/pipeline.test.ts` that hold the old
sentences.

Run: `pnpm exec vitest run packages/crew/src/version-moves.test.ts packages/crew/src/pr-text.test.ts`, then
`pnpm exec vitest run packages/crew/src/pipeline.test.ts`, then `pnpm exec biome check packages/crew/src` and `pnpm typecheck`.

Strict TypeScript, no `any`. No comments that mention tasks, tools or people. Do not commit.
