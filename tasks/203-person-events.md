# Say the new person events in the readable log

The test `every kind the code emits has a formatter or is in the quiet list` in `packages/core/src/plain-log.test.ts` fails for the event kinds that task 200 added (`person_refusals_failed`, `approval_denied_not_returned`; check whether there are more in `packages/crew/src/pipeline.ts`).

In `packages/core/src/plain-log.ts` give each a formatter with one plain sentence in the style of its neighbours, for example "the reasons people wrote for this module could not be read: …" and "a person refused <module> and no further round is left tonight" (use the event's `reason`: `rounds_used`, `attempts_used`, `no_checkpoint`). Test both sentences beside the others.

Rules: no command may take more than 90 seconds; run only `packages/core/src/plain-log.test.ts`, then `pnpm typecheck` and `pnpm lint`. Never use watch mode. No `any`. No attribution lines. Do not commit. Change nothing else.
