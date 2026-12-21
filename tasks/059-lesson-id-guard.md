# Task 059: Keep lesson ids intact through Omega memory's secret guard

CI failed once on PR #75 in `packages/crew/src/learning/memory.test.ts` ("a refusal after a restart
demotes the lesson, and a merge clears the use", line 264):

```
- "mem_c1ce9c14-7544-4009-8805-54aef56ea051",
+ "mem_c1ce9c[REDACTED:pii.credit-card]aef56ea051",
```

Cause: `LessonMemory` saves each use of a lesson as a memory record whose `content` is the lesson id
(`takeUses` in `packages/crew/src/learning/memory.ts` reads `r.content` back as the id). Omega
memory's write guard (`node_modules/@future-agi/omega-memory/dist/guards/secret-scan.js`,
`creditCardDetector`, id `pii.credit-card`) redacts any run of 13 to 19 digits with spaces or dashes
that passes the Luhn check. A random UUID sometimes contains one (`14-7544-4009-8805-54` here), so the
stored id no longer matches the lesson and the demotion after a refusal silently does nothing. It is
not a test flake: the crew loses the link between a refused module and the lesson it used.

Change:

1. Read in the installed `@future-agi/omega-memory` 1.4.2 (its `.d.ts` and `dist/guards/`) which
   parts of a record the guard scans and redacts: `content` only, or `metadata` and tags too. Write
   down what you found in one row of `docs/deviations.md` (table format, at the end).
2. Store the lesson id of a use so the guard cannot change it, and read it back the same way. Pick
   the simplest way that the code in step 1 shows to be safe: for example a metadata field the guard
   does not scan, or an encoding of the id with no digit runs (such as hex digits mapped to letters,
   or base64url of the id) in `content`. Reading must still accept use records already written in the
   old form (`content` is the plain id) so a store from an earlier night keeps working.
3. Look for any other place in `packages/` that saves an id, hash or number through Omega memory and
   reads it back for matching (search `store.put`, `store.write`, `remember`, `content` in
   `packages/core/src/memory.ts` and `packages/crew/src/learning/`). Fix each one the same way, or
   say in the summary why it is safe.
4. Tests: a use record whose lesson id is exactly `mem_c1ce9c14-7544-4009-8805-54aef56ea051` survives
   a save and a restart and is demoted on a refusal (use the real Omega memory store the existing
   tests use, not a mock, so the real guard runs); an old-form use record is still read.

Run `pnpm lint`, `pnpm typecheck` and `pnpm vitest run packages/crew packages/core` (never watch
mode). Lint may report `.design/palette-check.mjs`, which is not part of the repository: ignore only
that file.

Commit with the message `Keep lesson ids intact through Omega memory's secret guard`.
