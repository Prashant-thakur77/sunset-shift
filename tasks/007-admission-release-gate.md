# 007 Worker admission, release gate and recovery

Read `docs/plans/build.md`, `docs/deviations.md`, and the Omega recipes `52-supervise-cli-subagents` and `53-delegated-worker-admission` under `vendor-docs/omega/examples/cookbook/`. Depends on 006.

## Build, in `packages/tools/src/delegated/`

1. `admission.ts`: write the manifest with `createOmegaCodeWorkerAdapterManifest`, run `omega delegated-work code-worker-admit` on a trial task, and save the kit. An unadmitted worker gets no module. Admission is repeated when the Tirion version, model or prompt template changes.
2. `release-gate.ts`: capture the patch, then review, merge decision, rest cycle and `patch-release-gate --check`. Omega records the command status it is given and never runs the command, so this module runs each check itself and passes on the real exit status. There is no parameter through which a caller can supply a status.
3. `recovery.ts`: on start, run `omega workers recovery-plan`, then `apply-recovery`, then resume through 006.
4. `scripts/replay-compare.ts`: wraps `omega subagent replay-compare --check` for CI.

## Accepted when

- A fake worker that fails one gate is not admitted, and the error names the gate.
- A failing check can not reach `consolidated`, whatever the caller passes.
- A worker killed mid-task is redelivered once, and applying the plan again redelivers nothing.
- `scripts/admit.ts` admits the real Tirion and takes one trial patch to `consolidated`.
