# Omega in Sunset Shift

Omega is the agent runtime from Future AGI. It runs agents, remembers which step each one reached and keeps a journal.
In Sunset Shift it has one job: carry a night of work from dusk to dawn and lose none of it.
Every module is one durable Omega run, the five roles that work on it are Omega agents, and Tirion runs under Omega's supervisor.
We killed the crew 200 times. No write was sent twice and no module was lost ([`chaos.csv`](../../results/chaos.csv)).

## How much we used it

| What | Figure | Source |
| --- | --- | --- |
| Omega version | 1.4.2, pinned | [`packages/core/package.json`](../../packages/core/package.json) |
| Durable runs queued | 386 in six stored runs, 158 of them in the last night | `controller.submitted` events in [`runs/`](../../runs/README.md) |
| Crew roles that are Omega agents | 5: Characterizer, Codemod, Migrator, Gatekeeper, Triage | [`roles.ts`](../../packages/crew/src/roles.ts#L32-L33) |
| Role agents started | 1,308, of them 657 in the last night | `role_agent_started` events in the same logs |
| Handoffs between roles | 800, of them 423 in the last night | `handoff` events in the same logs |
| Longest unattended run | 7 h 07 min 49 s, no restart, 23 repositories merged | [`night-shift.log`](../../runs/2026-12-22/night-shift.log), [journal](../build-journal.md#fleet-night-22-december-2026-utc) |
| Tirion sessions under Omega's supervisor | 641 with a session id, 379 of them in the last night | `tirion.session` events |
| Patches through Omega's release gate | 100 started, 95 passed, 5 stopped | `release_gate.started` and `release_gate.consolidated` events |
| Kills in the soak test | 200: 67 of the crew, 66 of one agent, 67 of the Tirion worker. 44 landed during a write | [`chaos.csv`](../../results/chaos.csv) |
| Writes repeated, modules lost | 0 and 0 | same file |
| Time to be back at work | 3.0 s in the median, 7.7 s at most | same file |
| Kills on every pull request | 10 more, in CI | [`ci.yml`](../../.github/workflows/ci.yml#L38-L39) |
| Writes to the outside in the six runs | 811, each key once | `effects.jsonl` in each run folder |

"The last night" is 22 December 2026. The six runs are the three nights and the first three of four day runs. The soak uses a local
stand-in for GitHub and for Tirion, so anybody can repeat it without keys ([how](../chaos.md)).

## How deeply we used it

All names below are real imports. Most come from `@future-agi/omega-core`. The ledger comes from its subpath
`@future-agi/omega-core/harness-os-society-scheduler`, memory from `@future-agi/omega-memory`, the worker
manifest from `@future-agi/omega-code-worker-adapter`, and the `omega` command from `@future-agi/omega`.

### Runs and recovery

| Omega part | Where | What it does for us |
| --- | --- | --- |
| `OmegaRuntime`, `DurableRunController`, `DurableRunWorker` | [`night.ts`](../../packages/crew/src/night.ts#L1368-L1384) | Workers take modules from a stored queue. A run left by a dead worker is picked up once it is stale |
| `submitIfAbsent` | [`night.ts`](../../packages/crew/src/night.ts#L1452) | A module is never queued twice for the same attempt, also after a restart |
| `SqliteDurableRunStore`, `SqliteWorkflowRunStore`, `SqliteOmegaDurableTaskJournalStore` | [`durable.ts`](../../packages/core/src/durable.ts#L71-L73) | Runs, workflows and tool calls are on disk, not in the process |
| `setDefaultToolJournal`, `requireToolJournal` | [`durable.ts`](../../packages/core/src/durable.ts#L76-L77) | A run without a journal fails at its start. CI also fails if a stored log shows a missing journal |
| `createSqliteSideEffectLedger`, `commitOnce` | [`durable.ts`](../../packages/core/src/durable.ts#L74), [`effect.ts`](../../packages/core/src/effect.ts#L248) | The record of every write that left the machine. A recorded write is read back and not sent |
| `runOmegaDurableTaskEpoch` | [`saga.ts`](../../packages/saga/src/saga.ts#L337) | The merge as five durable steps: intent, reconcile, merge, verify, receipt |

### Tirion as a worker

| Omega part | Where | What it does for us |
| --- | --- | --- |
| `SubagentSupervisor`, `FileSubagentSessionStore` | [`supervisor-pool.ts`](../../packages/tools/src/tirion/supervisor-pool.ts#L64-L78), [`worker.ts`](../../packages/tools/src/tirion/worker.ts#L625-L640) | Starts, stops and records each Tirion session, and sweeps the ones a crash left open |
| `createShellSubagentProfile`, `LocalSandbox` | [`profile.ts`](../../packages/tools/src/tirion/profile.ts#L135-L164) | Tirion runs in the module's worktree and gets none of the crew's environment but what it needs |
| `createOmegaCodeWorkerAdapterManifest`, `omega delegated-work code-worker-admit` | [`admission.ts`](../../packages/tools/src/delegated/admission.ts#L255-L298) | Tirion passes an admission trial before it gets a module |
| `omega delegated-work` with `patch-capture`, `from-subagent`, `review`, `merge`, `rest`, `patch-release-gate` | [`release-gate.ts`](../../packages/tools/src/delegated/release-gate.ts#L267-L437) | Records the patch, the session that wrote it, the result of the tests the crew runs again, and the decision |

### Money, approvals, proof and memory

| Omega part | Where | What it does for us |
| --- | --- | --- |
| `createSpendBudgetLedger`, `createSpendBudgetedModelProvider` | [`budget.ts`](../../packages/core/src/budget.ts#L376-L404) | The model calls of the Clerk and Triage are reserved and settled in the ledger that holds Tirion's spending too |
| `PermissionController`, `FilePermissionStore` | [`approvals.ts`](../../packages/core/src/approvals.ts#L59-L62) | A merge that needs a yes waits in a store that other processes can answer |
| `createGroundTruthReceipt`, `decidePromotion`, `createPromotionLedger`, `createOmegaEvidenceProofReceipt` | [`receipts.ts`](../../packages/tools/src/github/receipts.ts#L49-L135) | Each merge leaves a receipt in a hash-chained ledger. Only checks that were executed count |
| `FileMemoryStore` | [`manifest-memory.ts`](../../packages/core/src/manifest-memory.ts#L64-L80) | Holds the hash of each module's frozen tests. Our write-once check on top refuses a second, different hash |
| `createMemoryWriteGate` | [`memory.ts`](../../packages/crew/src/learning/memory.ts#L188-L203) | Screens a lesson for secrets and poisoned text before it is stored |

### Built and not in use

Some parts are written and tested, and not yet connected to a night: worker recovery through `omega workers
recovery-plan`, the schedule through `omega durable-task due-run`, and the trace export to Future AGI, for
which no platform keys arrived either. A night is started with `scripts/supervise.sh` or cron. The lesson
memory is asked each time the Migrator takes a module, 306 times in the six runs, and had no lesson to give
yet.

## The best things it did

### It would not guess after a restart

On 23 December a day run was started three times, at 07:12, 07:43 and 08:33 UTC. After the second start Omega
found three modules whose tool call had begun and never ended, and three more after the third start. It wrote
for each ([`events.jsonl`](../../runs/2026-12-23/events.jsonl)):

> Durable tool step … is started; its external effect is indeterminate, so Omega will not execute it again.

That is the right answer. A call that may have reached GitHub must not be repeated blindly. The crew queued a
new attempt, asked GitHub what was already there and went on. For `kafka-connect-jdbc-sink` the
[log](../../runs/2026-12-23/night-shift.log) says "4 finished steps read from the journal, 0 repeated", and
after the third start "7 finished steps read from the journal, 0 repeated". [Its
migration](https://github.com/sunset-shift-fleet/kafka-connect-jdbc-sink/pull/1) was merged at 12:01 UTC the
same day.

### A kill in the worst place

`scripts/judge-kill.sh --seed 12` kills the crew after the remote has accepted a pull request and before the
crew has written that down. The restart finds the pull request, records it and carries on: "repeated side
effects 0". The output is in [JUDGES.md](../../JUDGES.md), and the test takes about two minutes without keys.

### A module went back twice and came out right

[para](https://github.com/sunset-shift-fleet/para/pull/1) is a server of five modules. These are its
[handoffs](../../runs/2026-12-22/events.jsonl) in the last night:

| UTC | Handoff | What was passed on |
| --- | --- | --- |
| 04:08 | Characterizer → Codemod → Migrator | The recorded behaviour, then what the recipes had left |
| 04:11 | Migrator → Gatekeeper | First patch, 35 files |
| 04:15 | Gatekeeper → Triage → Migrator | Refused by SonarQube and Gitar, with both findings |
| 04:17 | Migrator → Gatekeeper | Second patch |
| 04:21 | Gatekeeper → Triage → Migrator | Refused by SonarQube |
| 04:26 | Migrator → Gatekeeper | Third patch, 6 files. Merged at 04:34 |

Nobody passed anything along by hand. The approval at the end came from outside the crew.

### Two captures showed that a patch had moved

On 21 December the crew's release gate captured a patch with Omega, ran the tests and captured it again. The
two hashes differed, and the gate stopped: "the checks changed the patch: what was checked is not what would
be merged" ([`events.jsonl`](../../runs/2026-12-21/events.jsonl), 22:29 UTC). The cause was build output in
the worktree, a fault of ours, repaired in [#90](https://github.com/Prashant-thakur77/sunset-shift/pull/90).
The gate was right to stop.

### A whole night on one start

The controller started once on 22 December. 158 modules went through it, 470 writes left the machine, and the
window closed by itself at 05:10 UTC. The night before had also run its whole window, 6 h 44 min, without a
restart, and merged nothing because of [faults in the
crew](../build-journal.md#fleet-night-21-december-2026-utc).

## What would break without it

We measured one part of this. The control run switches off the reconcile step that stands on Omega's ledger:

| Run | Kills | Kills during a write | Writes repeated |
| --- | --- | --- | --- |
| [With reconcile](../../results/chaos.csv) | 200 | 44 | 0 |
| [Without reconcile](../../results/chaos-control.csv) | 5 | 3 | 3 |

Every kill that hit a write repeated that write. A real night makes hundreds of writes in other people's
repositories, so this is the difference between a restart and a mess.

Without the run store, a crash at 03:00 would leave no record of which modules were queued and which were
running. We know what lost progress costs, because our own code once caused it on a small scale: a restart began
a module again and three paid attempts were lost. Nothing was sent twice, since the ledger held.
[#109](https://github.com/Prashant-thakur77/sunset-shift/pull/109) added a checkpoint inside the module.

Without the supervisor and the release gate, a patch would be a set of changed files with no proof of which
session wrote it or that the tested version is the merged one. We would have had to write the queue, the
journal, the ledger, the session store, the approval store and the receipts ourselves, before the first
migration.

## What we would like to see next

- A `claim` beside `commitOnce`. The ledger records a finished act once, but two workers can still be in the
  middle of the same act. We put a claim table in front of it
  ([`effect.ts`](../../packages/core/src/effect.ts)).
- UUIDs left out of the credit-card detector in the memory write gate. Of 200,000 random UUIDs, 344 were
  changed.
- The path of the session store in the output of `code-worker-admit`. We looked for a trial's cost in the
  wrong file.
- Teams that can go back. `defineTeam` with `handoff: "previous"` is a straight line, and a refusal has to
  return to an earlier role. Our retry loop therefore lives in our own code ([deviation
  016](../deviations.md)).

The first three are described with examples in the [notes for the tool teams](../tool-notes.md#omega).

## Why a team keeps using it

A team that runs Sunset Shift runs Omega every night, because a night is a set of Omega runs. The state is
SQLite files on the team's own machine, and Omega needs no key for it. A new recipe pack, such as Java 21 or
Spring Boot 3, goes through the same runs, the same ledger and the same release gate. The receipts and the
journal also stay useful after a merge: they say which session wrote a patch, which checks ran on it and who
was asked.
