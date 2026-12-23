# Task 208: Two review findings on the version moves

No command may take more than 90 seconds. Run only the neighbouring tests:
`pnpm vitest run packages/crew/src/version-moves.test.ts packages/crew/src/pr-text.test.ts packages/crew/src/agents/gatekeeper.test.ts`

## 1. `packages/crew/src/version-moves.ts`

`movesOfHunk` pairs a removed `<version>` with the first added `<version>` and takes the name from the added
side only. When one dependency is swapped for another, it reports a move that never happened.

- For the tag `version`, find the artifact of both sides: for the removed line the nearest `artifactId` above it
  among removed and unchanged lines (skip added lines), for the added line the nearest one among added and
  unchanged lines (skip removed lines).
- A removed version pairs only with an unused added version of the same artifact. Look through all added
  versions of the run for it, not only the first. When there is none, there is no move.
- An `artifactId` above that belongs to an element already closed must not be used: stop the search upwards at a
  line that is exactly `</dependency>`, `</plugin>`, `</parent>`, `</extension>` or `</path>` (trimmed) on that
  side, and give no name.
- Properties (`x.version`, `x-version`) stay as they are: the pair needs the same tag.

Tests to add in `version-moves.test.ts`: a dependency swapped for another in one run gives `[]`; two
dependencies removed and added again in the other order, both with new versions, give two right moves; a version
whose nearest `artifactId` above is in a closed `</dependency>` gives none; a normal move with the
`artifactId` as an unchanged line still works.

## 2. `packages/crew/src/pr-text.ts`

The paragraph says that commits before the last one are earlier attempts of the crew that it dropped. Nothing
reads that. Replace that sentence, and the end "not against them", by exactly this sentence, which claims nothing:

`Please judge the whole change against the base branch, not against an earlier commit of this pull request.`

Update the tests that hold the old words. Search the rest of `packages/` for the old sentence and update it there too.

Change nothing else. Run `pnpm exec biome check` on the changed files at the end.
