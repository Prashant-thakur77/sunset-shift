# Task 175: a call that ran out of memory is reported once

A finding of the review of pull request #135. In `compareGolden` (`packages/challenger/src/golden.ts`) a recorded answer that is an `OutOfMemoryError` or `StackOverflowError` is put into `unanswered` before the `isExhaustion` check. The note `no recorded answer, not compared: N calls (...)` therefore counts these calls too, and the note about memory counts them a second time.

Keep such calls out of `unanswered`; only the note about memory names them. The numbers of the two notes never overlap. Nothing else about the verdict changes. If the fuzz comparison has the same double count, correct it the same way.

Tests in the neighbouring test file: one exhausted call and one call without an answer give one call in each note; only an exhausted call gives the memory note alone.

Strict TypeScript, no `any`. Run only the neighbouring test files, `pnpm typecheck` and `pnpm lint`. No command may take more than 90 seconds. Change nothing else.
