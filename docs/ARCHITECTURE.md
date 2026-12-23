# Architecture

Sunset Shift is a TypeScript workspace of seven packages. The crew runs on Omega
(`@future-agi/omega-core`, `omega-sdk`, `omega-memory`), hands every code change it cannot make
mechanically to Tirion, and merges nothing until SonarQube, Gitar and its own checks accept it.

```mermaid
flowchart TB
  subgraph night["One night: pnpm sunset night"]
    L[Lease in leases.sqlite] --> CTRL[Night controller]
    CTRL --> DISP[Dispatcher]
    DISP -->|one durable run per module| RUNS[(Omega durable run store\nruns/epoch/)]
    RUNS --> W[DurableRunWorker]
    W --> PIPE[runModule]
  end
  PIPE --> CH[Characterizer] --> CM[Codemod] --> MG[Migrator]
  MG -->|task + evidence| TI[Tirion, headless, in an Omega LocalSandbox]
  TI -->|patch| CHAL[Challenger]
  CHAL --> GK[Gatekeeper]
  GK -->|pull request| GH[GitHub]
  GH --> SQ[SonarQube Cloud gate]
  GH --> GT[Gitar review]
  GK -->|refused| TR[Triage] -->|retry with evidence| MG
  GK -->|merge saga| MAIN[(main)]
  PIPE --> CLERK[Clerk: morning report]
  subgraph core["Every write"]
    EF["effect(): journal, reconcile, act, record"]
  end
  GK -.-> EF
  CLERK -.-> EF
```

## Packages

| Package | What it holds |
| --- | --- |
| `packages/core` | Shared types, config and env loading, the `effect()` gateway, budget ledger, nightly schedule, approvals store, events and the plain night log, tracing, and the only imports of Omega (`runs.ts`, `durable.ts`, `memory.ts`) |
| `packages/crew` | The night controller (`night.ts`), the module pipeline (`pipeline.ts`), the agents in `agents/`, failure memory and autonomy in `learning/`, chaos mode in `chaos/`, recipe packs in `recipes/`, and the `sunset` CLI |
| `packages/tools` | Clients for the outside world: Tirion (`tirion/`), GitHub, git worktrees, SonarQube (Web API and MCP), chat (Slack and Discord), the delegated-worker admission and release gate, and the prompt-injection guard |
| `packages/challenger` | The checks that do not trust the patch: frozen test inventory, golden outputs, behaviour recording and replay, mutation score, fuzzing and class-file versions |
| `packages/saga` | The merge saga: the steps of a merge, each with its compensation |
| `packages/report` | Facts, rendering and email for the morning report |
| `packages/dashboard` | Night Control: a local board of the running night, with approve and reject |

## How a night maps to Omega

- The night controller takes a lease, so only one crew runs an epoch at a time.
- Each module is one Omega durable run, submitted with `DurableRunController.submitIfAbsent` and keyed
  by epoch, repository and module. `DurableRunWorker`s drain the run store under `runs/<epoch>/`.
- The run's agent, `sunset-module`, has one tool, `run_module`. A small local model provider asks for
  that tool once and then answers, so the agent costs nothing and needs no network. The tool calls
  `runModule`, which runs the roles in order, with the retry loop between Gatekeeper, Triage and
  Migrator. Five of the roles, Characterizer, Codemod, Migrator, Gatekeeper and Triage, are Omega agents of
  their own (`packages/crew/src/roles.ts`), started inside that one run. The others are steps of it.
- The tool stores the module's outcome before it returns. After a restart an ended module is read
  back and never run again; a module that was cut off is picked up by a worker once its claim is stale.
- Tirion runs under Omega's `SubagentSupervisor` in a `LocalSandbox` with `inheritEnv: false` and only
  the variables it needs. Tirion is admitted as a worker through Omega's delegated-worker admission,
  and for a patch it wrote, the release gate runs the tests again at the pull request's head commit
  before the Gatekeeper merges.
- Failure memory uses `@future-agi/omega-memory`: a lesson becomes usable only after its fix merged.

## The `effect()` gateway

Every write to the outside world (a branch, a pull request, a comment, a merge, a chat message, an
email) goes through `effect()` in `packages/core/src/effect.ts`:

1. It journals the intent in `runs/<epoch>/effects.jsonl` before acting.
2. It asks the remote whether the write already happened (`reconcile`), using the trace every write
   leaves: a branch name, a body marker or a comment marker.
3. Only if the remote has nothing does it act, then it records the result.

A kill between the act and the record is the dangerous moment. After the restart, `reconcile` finds
the write on the remote and records it instead of writing again. `scripts/judge-kill.sh` kills the
crew at that moment and counts repeated writes from the remote's own request log.

## Budget and approvals

- Caps come from `config/budget.json` and `NIGHT_BUDGET_USD` / `REPO_BUDGET_USD`; the lower wins, and a
  cap set in neither is an error. At 80% of the night cap no new module starts; at 100% the night stops
  at its next checkpoint.
- The first merge, and any change the crew has not yet earned the right to merge alone, waits for a
  person. Approvals live in an encrypted Omega store; the request is posted to chat, and the dashboard or
  `omega permissions approve` answers it.
- With `MODEL_PROVIDER=claude_code` no `MODEL_API_KEY` is needed: every model call of the night goes
  through Tirion and its sign-in. The dollar figures are then Tirion's estimate, not a bill, and the
  caps work the same: each call reserves in the night's ledger and settles what Tirion reports.

## Logs

- `runs/<epoch>/events.jsonl`: every event in full.
- `runs/<epoch>/night-shift.log`: one plain line per step, `HH:MM agent message`.
- `runs/<epoch>/report.html`, `report.txt`, `report.chat.txt`: the morning report.
- `runs/<epoch>/supervise.log`: restarts by `scripts/supervise.sh`.
