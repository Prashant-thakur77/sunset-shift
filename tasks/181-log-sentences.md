# Task 181: plain sentences for the new events

`packages/core/src/plain-log.test.ts` ("every kind the code emits has a formatter or is in the quiet
list") fails: three new event kinds have no sentence for the readable log. Add a formatter for each
in `packages/core/src/plain-log.ts`, beside `manifest_restored` and `manifest_missing`, in the same
plain wording and with the same helpers:

- `manifest_superseded` (emitted in `packages/crew/src/agents/characterizer.ts`): the recorded behaviour
  of a newer base commit takes the place of the older one, which is kept.
- `manifest_store_missing` (emitted in `packages/crew/src/pipeline.ts`): the store of recorded behaviour
  is not connected, so an earlier record cannot be brought back.
- `manifest_base_differs` (emitted in `packages/crew/src/wiring-gates.ts`): the base branch moved on
  after the behaviour was recorded, and the record is used as it is.

Read the emitting lines for the exact data names; shorten commit ids to 9 characters as other
formatters do. Add one test per sentence next to the existing ones in `plain-log.test.ts`.

## Limits

- Only `plain-log.ts` and `plain-log.test.ts`. Strict TypeScript, no `any`. No attribution lines.
- No command may take more than 90 seconds: run only
  `pnpm exec vitest run packages/core/src/plain-log.test.ts`, `pnpm lint` and `pnpm typecheck`.
