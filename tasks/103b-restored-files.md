# 103b: Name every restored test file after a restart

A review of pull request #111 found this. `restoredTestsEvidence` in
`packages/crew/src/agents/migrator.ts` shows at most `RESTORED_TESTS_SHOWN` (20) files and then a line
`… N more files`. When a module goes on from its checkpoint, `packages/crew/src/pipeline.ts` (about
line 1578) rebuilds `restoredTests` by reading that evidence text, so after a restart the outcome
names at most 20 files although it named all of them before.

1. Store the full list in the checkpoint (`packages/crew/src/checkpoint.ts`), as an optional field
   written where the checkpoint is saved. On resume, use it. A checkpoint of an older version without
   the field keeps today's reading of the evidence text.
2. Test: a module with 25 restored files, stopped after the codemod and started again, names all 25
   in its outcome; an old checkpoint without the field still resumes.

Rules: do not commit, do not edit `docs/`, no command substitution. Run only the test files you touch,
then `pnpm typecheck` and `pnpm lint`. Keep the change small.
