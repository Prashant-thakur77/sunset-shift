# 003 Durable core

Read `docs/plans/build.md`, then `vendor-docs/omega/examples/cookbook/39-crash-safe-workflow` and `42-payment-saga`, and the "Crash recovery: journal" and "Hosts: a default journal" sections of `vendor-docs/omega/docs/public-docs/components/runtime-and-context-options.md`.

## Build, in `packages/core`

1. `src/durable.ts`: `openDurable(dir, deploymentId)` opens `SqliteOmegaDurableTaskJournalStore`, `SqliteDurableRunStore` and `SqliteWorkflowRunStore`, calls `setDefaultToolJournal` once, then `requireToolJournal()`. Returns the stores and `close()`.
2. `src/effect.ts`: `effectKey` and `effect` exactly as in the plan, over `createSqliteSideEffectLedger`.
3. `src/events.ts`: append `CrewEvent`s to `runs/<epoch>/events.jsonl` and a readable line to `night.log`. A torn last line after a kill is ignored on read and does not corrupt the next append.
4. `src/write-tool.ts`: `defineWriteTool` wraps an Omega tool with an `idempotencyKey` input and `repeatPolicy: "reuse-until-mutation"`, and runs its body through `effect()`. No other way to declare a write tool is exported.
5. `scripts/count-effects.ts <run dir>`: prints total and duplicate effects by key, and exits 1 if there is a duplicate.

## Accepted when

- `src/durable.kill.test.ts` runs a four-step workflow in a child process against a local fake remote that records every request. It sends SIGKILL in each step, at three points: before the write, after the remote accepted it, and after it was recorded. Each case resumes in a new process, finishes, and leaves exactly one effect per key on the remote.
- The same test fails when `reconcile` is stubbed to return `undefined`, which proves it tests something. Keep that as an assertion.
- Output never contains `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`.
- Two processes calling `effect()` with one key at the same moment produce one write.
