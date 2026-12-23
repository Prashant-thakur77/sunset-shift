# Task 143: the united branches compile again

Several branches were merged here. `pnpm typecheck` fails in two places that no branch had alone:
- `packages/crew/src/agents/codemod.java.test.ts` lines 125 and 151: `CodemodInput` now needs `modulePath` (task 120). These modules lie at the root: `"."`.
- `packages/crew/src/recipes/pack.test.ts` imports `packRecipeDigest`, which was removed on purpose (task 131b): the pack's recipe is a file of the
  repository and the recipe version is pinned. Remove the import and the tests of that function only.
Fix both and nothing else. Finish with `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/crew/src/recipes/pack.test.ts`.
No command may take more than 90 seconds.
