# Task 161: say which files of a recipe were put back

The review of pull request 132: `restoreRecipeFiles` in `packages/crew/src/agents/codemod.ts` puts back binary files and the Gradle wrapper files a recipe changed, but only
Gradle build files get a note for the pull request. A maintainer cannot see that part of the recipe's work was not delivered.

Add a note to the `notes` it returns (they already reach the pull request's text and the checkpoint through `bodyNotes`): one line for all such files together,
`The recipe also changed <files>; the crew cannot push such files, so they are as before.` with paths in code-unit order, at most 10, then `and <n> more`. The Gradle build
files keep their own note and are not listed twice. Adjust the neighbouring tests; add one with a binary file and a wrapper, and one with 12 files.

Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
