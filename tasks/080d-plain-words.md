# Task 080d: plain words for the new events

The work of tasks 080 to 080c is in this working tree, uncommitted. The test `packages/core/src/plain-log.test.ts`, "every kind the code emits has a formatter or is in the quiet list", fails: it names event kinds (`codemod_refusals_sent` and one more) that have no line in `packages/core/src/plain-log.ts`. Run it to see both. Give each a one-line text a reader who does not know the code understands, or put it in the quiet list when it says nothing a reader needs, and add the tests the file has for other kinds.

Run `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run packages/core/src/plain-log.test.ts`. Do not commit. Do not edit docs.
