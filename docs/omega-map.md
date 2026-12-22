# Where the crew uses Omega

Omega comes from the `@future-agi/*` packages, pinned at 1.4.2. This page lists each Omega part the crew calls, where it is called and what it does in a
night. Line numbers and ranges are from `main` when this page was written; a range covers every
part named in its row. Search for the name if a line has moved.

## Runs, journal and recovery

| Omega part | Where | What it does for the crew |
|---|---|---|
| `OmegaRuntime`, `DurableRunWorker`, `DurableRunController` | [`packages/crew/src/night.ts:1305-1317`](../packages/crew/src/night.ts#L1305-L1317), [`packages/core/src/runs.ts`](../packages/core/src/runs.ts) | One durable run per module. A restart picks a run up at the step it reached, not from the start. |
| `SqliteDurableRunStore`, `SqliteWorkflowRunStore`, `SqliteOmegaDurableTaskJournalStore` | [`packages/core/src/durable.ts:71-73`](../packages/core/src/durable.ts#L71-L73) | The night's run, workflow and tool journal stores, on disk under `SUNSET_HOME`. |
| `setDefaultToolJournal`, `requireToolJournal` | [`packages/core/src/durable.ts:76-77`](../packages/core/src/durable.ts#L76-L77) | Every tool call goes to the journal. A run with no journal fails at start instead of running unrecorded. |
| `createSqliteSideEffectLedger` and `commitOnce` | [`packages/core/src/durable.ts:48`](../packages/core/src/durable.ts#L48), [`packages/core/src/effect.ts:248`](../packages/core/src/effect.ts#L248) | The ledger under `effect()`, the one gateway for writes that leave the machine. A write that is in the ledger is never sent again. A write that was sent but not recorded is found by asking GitHub first. This is what `scripts/judge-kill.sh` tests. |
| `runOmegaDurableTaskEpoch` | [`packages/saga/src/saga.ts:337`](../packages/saga/src/saga.ts#L337) | The merge saga as one durable task with five steps: intent, reconcile, merge, verify, receipt. A crash between steps resumes at the next step. |
| `omega durable-task due-run` (CLI) | [`packages/core/src/schedule.ts:344`](../packages/core/src/schedule.ts#L344) | The nightly schedule asks Omega which run is due in the window. |
| `omega workers recovery-plan`, `apply-recovery` (CLI) | [`packages/tools/src/delegated/recovery.ts:83-196`](../packages/tools/src/delegated/recovery.ts#L83-L196) | On start, Omega plans the recovery of workers a crash left behind and applies it before new work is taken. |

## Tirion as a supervised worker

| Omega part | Where | What it does for the crew |
|---|---|---|
| `SubagentSupervisor`, `FileSubagentSessionStore` | [`packages/tools/src/tirion/worker.ts:494-509`](../packages/tools/src/tirion/worker.ts#L494-L509) | Tirion runs headless under Omega's supervisor: one session per module, with its record kept on disk. |
| `createShellSubagentProfile`, `LocalSandbox` | [`packages/tools/src/tirion/profile.ts:120-142`](../packages/tools/src/tirion/profile.ts#L120-L142) | Tirion's profile: its command and arguments, the module worktree as its working folder, a scratch folder inside the worktree and the session's cost cap. |
| `createOmegaCodeWorkerAdapterManifest`, `omega delegated-work code-worker-admit` | [`packages/tools/src/delegated/admission.ts:276-315`](../packages/tools/src/delegated/admission.ts#L276-L315) | Tirion is admitted as a code worker before it gets a module. |
| `omega delegated-work patch-capture`, `review`, `merge`, `patch-release-gate` | [`packages/tools/src/delegated/release-gate.ts:249-359`](../packages/tools/src/delegated/release-gate.ts#L249-L359) | Tirion's patch is captured, reviewed and passed through Omega's patch release gate before the Gatekeeper may merge it. |

## Money, approvals and proof

| Omega part | Where | What it does for the crew |
|---|---|---|
| `createSpendBudgetLedger`, `createSpendBudgetedModelProvider` | [`packages/core/src/budget.ts:384-403`](../packages/core/src/budget.ts#L384-L403) | One spend ledger for the night. Every model call goes through it. New work is refused at the soft stop and everything at the cap. The cap is the lower of `config/budget.json` and the environment. |
| `PermissionController`, `FilePermissionStore` | [`packages/core/src/approvals.ts:61`](../packages/core/src/approvals.ts#L61) | Merges that need a person wait as permission requests. The dashboard and the chat link answer them. |
| `createGroundTruthContract`, `createGroundTruthReceipt`, `createOmegaEvidenceProofReceipt` | [`packages/tools/src/github/receipts.ts:49-130`](../packages/tools/src/github/receipts.ts#L49-L130) | Each merge leaves a proof receipt that names the checks it passed and their evidence. |
| `createPromotionLedger`, `decidePromotion` | [`packages/tools/src/github/receipts.ts:78-111`](../packages/tools/src/github/receipts.ts#L78-L111) | Each merge is decided against a merge contract that accepts only execution evidence at the strong trust tier. The decision goes into a hash-chained ledger, and the Gatekeeper checks the chain before it records anything new. |

## Memory and traces

| Omega part | Where | What it does for the crew |
|---|---|---|
| `FileMemoryStore`, `createMemoryWriteGate` | [`packages/crew/src/learning/memory.ts:176-187`](../packages/crew/src/learning/memory.ts#L176-L187) | Lessons from refused modules carry to the next night. A write gate blocks poisoned entries. |
| `FileMemoryStore` | [`packages/core/src/manifest-memory.ts:60`](../packages/core/src/manifest-memory.ts#L60) | Write-once memory of each module's frozen-test manifest hash. A second, different hash for the same module and base commit is refused, so the frozen tests cannot be swapped after the fact. |
| `createFutureAgiTraceSinkFromEnv`, `resolveOtelEgressFromEnv` | [`packages/core/src/tracing.ts:64-70`](../packages/core/src/tracing.ts#L64-L70) | Sends traces to Future AGI. It stays off until `FI_API_KEY` and `FI_SECRET_KEY` are set, and they are not set yet. |
| `redactSecretsForRendering` | [`packages/core/src/tracing.ts:37`](../packages/core/src/tracing.ts#L37) | Removes secrets from every event before it is rendered or sent. |
| `tool` | [`packages/core/src/write-tool.ts`](../packages/core/src/write-tool.ts) | The crew's write tool is defined as an Omega tool. |
