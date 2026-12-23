# Task 145: three events get a plain log line

`packages/core/src/plain-log.test.ts` ("every kind the code emits has a formatter or is in the quiet list") fails for
`framework_probe_opened` (`packages/challenger/src/framework-reader.ts`), `removed_answer_failed` and `removed_lines_answered` (the answers to
Gitar on removed lines). Give each a formatter in `packages/core/src/plain-log.ts`, in the style of its neighbours: one plain English
sentence that says what happened, with the data the event holds. Finish with `pnpm typecheck`, `pnpm lint` and
`pnpm exec vitest run packages/core/src/plain-log.test.ts`. No command may take more than 90 seconds. Change nothing else.
