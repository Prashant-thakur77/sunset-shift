# Two small corrections to the standing refusals

1. In `packages/crew/src/agents/migrator.ts` the comment `/** What a task file with a Gitar finding tells Tirion; the crew posts only that section. */` stands above `STANDING_HEADING`, but it belongs to `GITAR_ANSWER_NOTE`. Move it directly above `GITAR_ANSWER_NOTE`, and give `STANDING_HEADING` its own one-line comment.
2. Add tests for `buildTask` in the test file that already tests it (find it with `grep -ln "buildTask" packages/crew/src/agents/*.test.ts`):
   - a task with a Gitar finding and one entry in `standingRefusals` holds the finding, `STANDING_NOTE` and the refusal line, in this order: evidence, answer note, standing note, refusal;
   - a task with `standingRefusals` and no other evidence holds the note and does not say "None.";
   - a task without `standingRefusals` does not hold `STANDING_HEADING`;
   - with evidence near the limit, the section with the standing refusals is still whole.

Rules: no command may take more than 90 seconds; run only that test file with `-t buildTask` or the names of the new tests, then `pnpm typecheck` and `pnpm lint`. Never run the whole suite, never use watch mode. No attribution lines. Do not commit. Change nothing else.
