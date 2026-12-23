# Task 204: the pull request text names the version moves against the base branch

No command may take more than 90 seconds. Run only the tests named below. Do not run the full suite.

## Why

A migration pull request is updated when the crew tries again. The reviewer then compares the new commit with the crew's
earlier attempt on the same branch and reports "Spring Boot downgraded from 2.7.18 to 2.5.5", although the base branch has
2.2.6 and the pull request raises it. Two correct migrations were blocked for this today. The text never says what the
change is against the base branch.

## What to build

1. New file `packages/crew/src/version-moves.ts`, pure, with

   ```ts
   export interface VersionMove { name: string; from: string; to: string }
   /** Version changes of the pom.xml files of a unified diff made against the base commit. */
   export function versionMoves(patch: string): VersionMove[]
   ```

   Rules:
   - Look only at files named `pom.xml` (any folder) in the diff.
   - A move is a removed line and an added line in the same hunk with the same element name, where the element is
     `<version>` or a property whose name ends in `.version` or `-version`, and the two values differ. Pair them in order
     inside one run of removed lines followed by added lines.
   - The name of a property is its element name without a trailing `.version` or `-version`. The name of a `<version>` is the text of the nearest
     `<artifactId>` above it in the same hunk that is not a removed line, or in the added lines of the same run. When there is none in
     the hunk, leave the move out.
   - Leave out a value that holds `${`, `java.version`, `maven.compiler.*`, and any name or value longer than 80 characters.
   - The same name, from and to counts once, across all files. Keep the order of the diff.
   - Never throw on odd input: an empty or cut diff gives what was found so far.

2. `packages/crew/src/pr-text.ts`: a new optional field `versionMoves?: readonly VersionMove[] | undefined` and one new paragraph
   straight after the "Checked:" paragraph:

   `Against the base branch: spring-boot-starter-parent 2.2.6.RELEASE to 2.5.5; jacoco-maven-plugin 0.8.3 to 0.8.16. Every other version is the one the base branch has. Commits before the last one on this pull request are earlier attempts of the crew that it dropped; please judge the whole change against the base branch, not against them.`

   - With no moves (the field given and empty): `Against the base branch: no version is changed. Commits before …` with the same last sentence.
   - With the field missing: no paragraph, the text is as it is today.
   - At most 12 moves are named; more end with `; and N more` and then the sentence "Every other version is the one the base branch has." still follows.
   - Names and values go through `plainName`.

3. Give `pullRequestText` the moves where the crew calls it, from the patch that is pushed (the patch against the base commit the crew
   already holds at that point). Find the call with grep and follow how `curedRefusals` gets there. Do not run git again if the patch text
   is at hand.

## Tests

- `packages/crew/src/version-moves.test.ts`: the parent version of a Spring Boot pom (with context lines), a property such as
  `<spring-framework.version>`, a plugin version, two poms with the same move, a `<source>1.8</source>` line (no move), `${…}` values, an
  added dependency without a removed line (no move), a diff of another file, an empty string.
- `packages/crew/src/pr-text.test.ts`: the three cases of the paragraph, more than 12 moves, a name with `@`.
- A test at the call site if one exists that checks the text for `curedRefusals`; extend it.

Run: `pnpm exec vitest run packages/crew/src/version-moves.test.ts packages/crew/src/pr-text.test.ts`, then the test file of the call
site, then `pnpm exec biome check packages/crew/src` and `pnpm typecheck`.

Strict TypeScript, no `any`. No comments that mention tasks, tools or people. Do not commit.
