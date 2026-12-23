# Task 206: a sentence for the event `pom_patch_unread`

No command may take more than 90 seconds. Run only the tests named below. Do not run the full suite.

`packages/crew/src/agents/gatekeeper.ts` emits `pom_patch_unread` with a `reason`. The test "every kind the code emits has a formatter or is in the quiet list" in
`packages/core/src/plain-log.test.ts` fails, because `packages/core/src/plain-log.ts` does not know the kind.

Add a formatter beside the other gatekeeper kinds: `could not read the change of the POM files (<reason>), so the pull request text leaves the version moves out`.
Follow how neighbouring formatters print the repository and module, and how they cut and clean a reason. Add one case to
`packages/core/src/plain-log.test.ts` in the style of its neighbours.

Run: `pnpm exec vitest run packages/core/src/plain-log.test.ts`, `pnpm exec biome check packages/core/src`, `pnpm typecheck`.

Strict TypeScript, no `any`. No comments that mention tasks, tools or people. Do not commit.
