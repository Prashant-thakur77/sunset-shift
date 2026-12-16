# 005 Budget, schedule, approvals and tracing

Read `docs/plans/build.md`, the Omega recipes `09-budget-capped-agent`, `13-durable-approval-inbox`, `41-nightly-scheduled-agent` and `57-otlp-trace-export` under `vendor-docs/omega/examples/cookbook/`, and `vendor-docs/omega/docs/public-docs/integrations/observability/futureagi.md`. Depends on 003.

## Build, in `packages/core`

1. `src/budget.ts`: `openBudget(dir, epoch, caps)` over a durable ledger shared by every process of one night.

   ```ts
   reserve(key: string, scope: { repo: string; module: string }, maxUsd: number): Promise<Reservation | { refused: "night_cap" | "repo_cap" | "soft_stop" }>
   settle(key: string, actualUsd: number, usage: JsonObject): Promise<void>
   status(): { spentUsd: number; reservedUsd: number; capUsd: number; level: "ok" | "soft_stop" | "hard_stop" }
   ```

   Reserving or settling a key twice changes nothing. Open reservations count against the cap, so parallel workers cannot overspend together. A reservation left by a killed process is settled at its maximum unless the worker's real usage is found. At 80% no new module starts. At 100% the crew stops at its next checkpoint. Omega model calls use `createSpendBudgetLedger` and settle into the same ledger.
2. `src/schedule.ts`: the nightly tick from recipe 41 using the `omega` binary: queue the epoch, drain it, then move `lastRunAt`. One crew holds an epoch lease, and a second one exits 0 saying who holds it.
3. `src/approvals.ts`: `requestApproval`, `listApprovals` and `resolveApproval` over `PermissionController` and `FilePermissionStore`. Every process reads `OMEGA_STORE_KEY` from the environment. The first start creates one in `SUNSET_HOME` with mode 0600 if none is set.
4. `src/tracing.ts`: Future AGI export when both keys are set, OTLP when its endpoint is set. Redact secrets before export. A tracing failure never stops the night.

## Accepted when

- Four parallel processes reserving against one cap never exceed it.
- Two ticks for one night produce one epoch, including when the first is killed between queueing and draining.
- A request approved with `omega permissions approve` from another process lets the waiting module continue.
- With no keys set, tests prove no request is made to Future AGI.
