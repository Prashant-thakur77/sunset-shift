# 106c. Log lines for the waits of an answered finding

`packages/core/src/plain-log.test.ts` ("every kind the code emits has a formatter or is in the quiet list")
fails: `packages/crew/src/finding-answer.ts` emits `finding_answer_waits`, `finding_answer_timeout` and
`finding_answer_read_failed` without a line in `packages/core/src/plain-log.ts`.

Give `finding_answer_timeout` and `finding_answer_read_failed` a plain line in the style of
`finding_answer_kept` beside them. `finding_answer_waits` repeats at every poll: put it in the quiet list
unless the file's rule for the list says otherwise. Add a test of the two new lines beside the other
`finding_answer` cases.

Run only `packages/core/src/plain-log.test.ts` with `pnpm vitest run <file>`, then `pnpm typecheck` and
`pnpm lint`. No command substitution. Do not touch docs, `.env.example` or `.tirion/`. Do not commit.
