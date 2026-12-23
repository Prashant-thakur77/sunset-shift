/**
 * The night controller: one epoch from the lease to the carry-over.
 *
 * Every module is one Omega durable run, keyed by epoch, repository and module (`submitIfAbsent`),
 * drained by `DurableRunWorker`s over the durable run store of `runs/<epoch>/`. The run's agent has
 * one tool, `run_module`, which calls `runModule`; a small local model provider asks for that tool
 * once and then answers, as recipe 40 stage 4 does with its own tool and model. The tool stores the
 * module's `ModuleOutcome` before it returns, so a restart reads an ended module back and never runs
 * it again. See `docs/deviations.md`, 016.
 *
 * The night ends at no work left, at the hard budget stop (100%) or at the end of the night window,
 * whichever comes first. At the soft stop (80%) nothing new is submitted and running modules finish.
 * At a hard stop or the end time the abort signal is raised: the pipeline sees it at its next budget
 * checkpoint, and the module stays carried over.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  missingSandboxMessage,
  type SandboxStatus,
  sandboxRequired,
} from "@sunset-shift/challenger";
import {
  ACCOUNT_LOOK_MS,
  ACCOUNT_PROBE_KIND,
  ACCOUNT_PUT_BACK_KIND,
  AccountHold,
  type AccountRefusal,
  type AgentSpec,
  acquireEpochLease,
  appendEvent,
  awaitNetwork,
  type Budget,
  type BudgetConfig,
  type BudgetStatus,
  budgetDir,
  type CrewEvent,
  clockTime,
  compareCodeUnits,
  countEffects,
  DEFAULT_MAX_FAULTS_IN_ROW,
  type Durable,
  DurableRunController,
  type DurableRunRecord,
  DurableRunWorker,
  type EnvSource,
  type JsonObject,
  leaseFile,
  type ModelProvider,
  NETWORK_LOOK_MS,
  NetworkOutage,
  type NetworkWatch,
  type NightlyConfig,
  nightEnd,
  nightStart,
  OmegaRuntime,
  openBudget,
  openDurable,
  ProviderRegistry,
  type RosterConfig,
  readEvents,
  redact,
  releaseEpochLease,
  SOFT_STOP_RATIO,
  sunsetHome,
  sunsetPath,
  ToolRegistry,
  tool,
  writeRunTimeZone,
} from "@sunset-shift/core";
import {
  breakCycles,
  type DispatcherDeps,
  dependencyGate,
  doneEntryOf,
  type NightPlan,
  type PlannedModule,
  plan,
  recordDone,
  saveCarryOver,
} from "./agents/dispatcher.js";
import { isGitarDeferred } from "./agents/gatekeeper.js";
import type { ScoutReport } from "./agents/scout.js";
import { checkpointFile, removeCheckpoint, worktreePatchHash } from "./checkpoint.js";
import { faultCause } from "./fault-cause.js";
import {
  type EffectiveOverrides,
  overrideEvents,
  type ResolvedOverrides,
  resolveOverrides,
} from "./overrides.js";
import {
  approvalKey,
  type ModuleEnd,
  type ModuleInput,
  type ModuleOutcome,
  type PipelineDeps,
  runModule,
} from "./pipeline.js";
import { fileHandoffJournal } from "./roles.js";

/**
 * Budget pacing (task 032, task 034): the share of the night's committed budget that may be used at
 * `nowMs`. The allowance paces toward the soft-stop line (`capUsd × SOFT_STOP_RATIO`), not the cap:
 * `allowed = headroom + max(0, target − headroom) × f`, where `f` is the share of the window gone,
 * `headroom` the per-repository cap and `target` the soft-stop line. It equals the headroom at the
 * window start and the soft-stop line at the window end; when the headroom is at or above the
 * soft-stop line the allowance is the headroom for the whole night. Also returns the time at which
 * the allowance first exceeds `committedUsd` (spent plus reserved). Pure: it needs the ledger's
 * numbers and the clock, nothing stored.
 */
export function paceAllowance(input: {
  nowMs: number;
  windowStartMs: number;
  windowEndMs: number;
  capUsd: number;
  headroomUsd: number;
  committedUsd: number;
}): { allowedUsd: number; blocked: boolean; resumeAtMs: number } {
  const span = input.windowEndMs - input.windowStartMs;
  const f = span <= 0 ? 1 : Math.min(1, Math.max(0, (input.nowMs - input.windowStartMs) / span));
  const target = input.capUsd * SOFT_STOP_RATIO;
  const ramp = Math.max(0, target - input.headroomUsd);
  const allowedUsd = input.headroomUsd + ramp * f;
  const blocked = !(input.committedUsd < allowedUsd);
  // Solve headroom + ramp * f = committed for f. With no ramp the allowance is flat: it covers what is
  // committed from the start when the headroom already does, and never otherwise (window end).
  // Past the window end the night is over anyway.
  const needed =
    ramp > 0
      ? (input.committedUsd - input.headroomUsd) / ramp
      : input.committedUsd < input.headroomUsd
        ? 0
        : 1;
  const resumeAtMs = input.windowStartMs + Math.min(1, Math.max(0, needed)) * Math.max(0, span);
  return { allowedUsd, blocked, resumeAtMs: Math.max(resumeAtMs, input.nowMs) };
}

export const HEARTBEAT_INTERVAL_MS = 60_000;
/** Time between looks at the budget, the clock and the run store. */
export const DEFAULT_POLL_MS = 1_000;
/** A run `running` for longer than this without a heartbeat is taken back from a dead process. */
export const DEFAULT_RECOVER_STALE_MS = 120_000;
/** After an abort, how long running modules get to reach a checkpoint before the night moves on. */
export const DEFAULT_GRACE_MS = 5 * 60_000;

export type NightEndReason =
  "no_work" | "soft_stop" | "budget_stop" | "window_end" | "error" | "fault" | "stopped";

/**
 * Put-backs of one module for a lost network in one night (task 096); its next fault while the
 * network is gone counts as any machine fault does, so the wait cannot loop for ever on one module.
 */
export const MAX_NETWORK_PUT_BACKS = 3;

/** An outcome the controller may put back while the network is gone (task 096). */
const putBackable = (outcome: ModuleOutcome): boolean =>
  outcome.machineFault === true || outcome.reason.startsWith("environment:");

/**
 * A machine fault of an outside service, not of the crew's machine (task 107): a scan job that kept
 * failing on a download. Restarting the process cannot mend it, so the controller does not count it.
 */
export const isOutsideServiceFault = (reason: string): boolean =>
  reason.startsWith("scan_download_failed:");

/** Modules in a row ended with `gitar_deferred` after which no new module starts in the night. */
export const MAX_GITAR_DEFERRALS = 3;

/** The row of deferred reviews after a module ended: one more for a deferral, else it starts again. */
export const deferralRow = (count: number, reason: string): number =>
  isGitarDeferred(reason) ? count + 1 : 0;

/** Tirion outcomes that say nothing about the model account: the run never reached the provider. */
const UNDECIDED_TIRION: ReadonlySet<string> = new Set(["retry", "budget_refused", "cancelled"]);

/** Exit code of a process that stopped for a machine fault; `scripts/supervise.sh` starts it again. */
export const EXIT_FAULT_RESTART = 75;
/** Fault stops with one first line in one epoch after which the night ends with `fault`. */
export const MAX_FAULT_STOPS = 3;

export interface NightOptions {
  /** `YYYY-MM-DD`, the date of the night. */
  epoch: string;
  roster: RosterConfig;
  nightly: NightlyConfig;
  /** Caps from `config/budget.json`, already merged with the environment (the lower wins). */
  budget: BudgetConfig;
  /** The Scout's report of each repository. */
  reports: Readonly<Record<string, ScoutReport>>;
  /** Only these repositories (`owner/name`). */
  repos?: readonly string[];
  /** Skip waiting for the start time. Nothing else changes. */
  compressed?: boolean;
  /**
   * A compressed night with nothing left but approvals a person has not decided stays open for them
   * until the window ends (`--wait-approvals`). Off by default: such a night ends with `no_work`. A
   * night that is not compressed always waits for them while its window is open.
   */
  waitApprovals?: boolean;
  env?: EnvSource;
}

/** Resets one module's worktree to its base commit; see `NightDeps.resetWorktree`. */
export type ResetWorktree = (
  input: ModuleInput,
  emit: (event: Omit<CrewEvent, "ts" | "epoch" | "agent">) => void,
) => Promise<number>;

/** What the pipeline needs besides what the controller supplies (`emit`, `budget`, `now`). */
export type NightPipelineDeps = Omit<PipelineDeps, "emit" | "budget" | "now">;

export interface NightDeps {
  lessons: DispatcherDeps["lessons"];
  approvals: DispatcherDeps["approvals"];
  /** The pipeline's agents and contexts; it gets the open durable stores. */
  pipeline: (durable: Durable) => NightPipelineDeps;
  /**
   * The worktree, branch and pack of a planned module. `start.fromStart` says the module starts again
   * from its first step in this epoch, so its worktree follows the branch's newest commit even after a
   * run of this epoch made it at an older one.
   */
  moduleInput: (module: PlannedModule, start?: ModuleStart) => ModuleInput | Promise<ModuleInput>;
  /**
   * Brings a module's worktree back to its base commit before a run that starts from the beginning
   * (task 101), answering the number of changed files thrown away. Without it the worktree is taken
   * as it is, and a codemod patch of a carried module that a Migrator worked on counts as a worker's.
   */
  resetWorktree?: ResetWorktree;
  /** Called once with the epoch after the carry-over is written; it runs the Clerk. */
  clerk: (epoch: string) => Promise<unknown>;
  /** The night's budget; by default `openBudget` over `SUNSET_HOME/budget`. */
  budget?: Pick<Budget, "status"> & Partial<Pick<Budget, "close" | "limitRepo">>;
  /**
   * The text of a repository's `.sunset.yml` at its base commit (see `readOverridesText`); `undefined`
   * when there is none. Without it no repository has overrides. A failure parks that repository.
   */
  readOverrides?: (repo: string) => Promise<string | undefined>;
  openDurable?: typeof openDurable;
  /** The clock; tests pass a fake one. */
  now?: () => Date;
  /** Interval of `controller.heartbeat`, default 60 s. */
  heartbeatMs?: number;
  pollMs?: number;
  recoverStaleAfterMs?: number;
  graceMs?: number;
  /** Time between two looks at the approval of one waiting module, default 30 s of `now()`. */
  approvalLookMs?: number;
  /**
   * The state of a module's test pull request (task 074), a remote read through the gateway. Without
   * it a module parked for its test pull request waits for the next night, as before.
   */
  testPullRequestState?: (
    repo: string,
    pullRequest: string,
  ) => Promise<"open" | "merged" | "closed">;
  /** Time between two looks at the test pull request of one waiting module, default 60 s of `now()`. */
  testPullRequestLookMs?: number;
  /**
   * Whether a person already merged or closed the pull request a module waits for an approval of: at
   * most one GitHub read per call. Without it only the crew's approval store ends the wait.
   */
  approvalPullRequest?: (
    repo: string,
    module: string,
    patchHash: string,
  ) => Promise<"merged" | "closed" | undefined>;
  /** Also receives every event, after it is written. */
  onEvent?: (event: CrewEvent) => void;
  /**
   * The file sandbox of the builds (`buildSandbox`). Said once per night as `build_sandbox`; with
   * `SUNSET_REQUIRE_SANDBOX=1` a missing one ends the night before any work. Without it, no event.
   */
  sandbox?: () => Promise<SandboxStatus>;
  /**
   * The network watch (task 096). A module that ends with a machine fault while it finds no service
   * is put back unended and the night waits for the network. Without it, no wait.
   */
  network?: Pick<NetworkWatch, "look">;
  /** Real time between two looks at a lost network, default 30 s. */
  networkLookMs?: number;
  /**
   * Time of `now()` between two waiting modules let through as the test while the model account is
   * held (task 104), default 10 minutes.
   */
  accountLookMs?: number;
  /**
   * Tells the person once per hold of the model account, in the chat through `effect()` with the
   * notice's own key (`chatAccountNotifier`). A failure is its own event, never a stop.
   */
  accountNotice?: (notice: AccountNotice) => Promise<void>;
  /**
   * A stop asked for while the night runs (a drain). Running modules get the grace to reach a
   * checkpoint, nothing new starts, and the night ends with reason `stopped`; it acts at once, also
   * while the night waits for the network.
   */
  stop?: AbortSignal;
}

/** The one chat message of a hold of the model account (task 104). */
export interface AccountNotice {
  epoch: string;
  /** The hold's own effect key: the same after a restart, another for the next hold. */
  key: string;
  refusal: AccountRefusal;
  since: Date;
}

/** The event that says the notice of a hold was handed to the chat. */
const ACCOUNT_NOTIFIED_KIND = "controller.account_notified";

export interface NightCounts {
  merged: number;
  refused: number;
  parked: number;
  skipped: number;
  /** Running when the night ended, stopped at a checkpoint. */
  stopped: number;
  /** Planned but never started. */
  notStarted: number;
}

export type NightResult =
  | { status: "held"; epoch: string; holder: { pid: number; host: string } }
  | {
      /**
       * Stopped for machine faults in a row (task 067): nothing new started, the faulted modules
       * were put back unended, and the process should exit with `exitCode` to be started again.
       */
      status: "restart";
      epoch: string;
      exitCode: typeof EXIT_FAULT_RESTART;
      fault: FaultStop;
    }
  | {
      status: "finished";
      epoch: string;
      reason: NightEndReason;
      counts: NightCounts;
      /** Modules the plan itself carried over or retired before the night began. */
      planCarried: number;
      carryOverPath: string | undefined;
      outcomes: ModuleOutcome[];
    };

/** A row of machine faults that stopped the process. */
export interface FaultStop {
  /** Faults in the row. */
  count: number;
  /** `owner/name/module` of each faulted module, in the order they ended. */
  modules: string[];
  /** The first line of the first fault's reason. */
  message: string;
  /** The row's one cause: the first line without repository, module, paths, numbers and ids. */
  cause: string;
  /** This stop's number among the epoch's stops with the same cause, from 1. */
  stop: number;
}

const MODEL_ID = "sunset-module-driver";
const TOOL_NAME = "run_module";
const KEY_META = "moduleKey";
/**
 * Runs per module: a run Omega cannot resume after a kill is followed by a new one. They are counted
 * from the run's `base` (the attempts before it), so a run started for a person's decision gets the
 * same number of crash retries and waiting for a person never uses one up.
 */
const MAX_RUN_ATTEMPTS = 3;
/** Time between two looks at the approval of a module parked for one (a local read). */
export const APPROVAL_LOOK_MS = 30_000;
/** Time between two looks at the test pull request of a waiting module (a remote read). */
export const TEST_PR_LOOK_MS = 60_000;
/** Remote looks at test pull requests in one round of the controller, at most. */
export const MAX_TEST_PR_LOOKS_PER_ROUND = 10;

/** How a run of a module starts, told to `NightDeps.moduleInput`. */
export interface ModuleStart {
  /** The module starts again from its first step in the same epoch (after its test pull request). */
  fromStart: boolean;
}

/** A module parked by the characterizer until a person merges its test pull request. */
function awaitsTestPullRequest(outcome: ModuleOutcome): boolean {
  return (
    outcome.state === "parked" &&
    outcome.awaiting === "merge" &&
    outcome.testPullRequest !== undefined &&
    outcome.testPullRequest !== ""
  );
}

/** A parked outcome the controller may go on with in the same night once a person decides. */
function awaitsApproval(outcome: ModuleOutcome): boolean {
  return (
    outcome.state === "parked" &&
    outcome.awaiting === "approval" &&
    outcome.verdict !== undefined &&
    outcome.patchHash !== undefined
  );
}

/** The key of a module's durable run: epoch, repository and module. */
export function moduleRunKey(epoch: string, repo: string, module: string): string {
  return createHash("sha256")
    .update(JSON.stringify([epoch, repo, module]))
    .digest("hex");
}

/** The night's state folder of `epoch`: `<SUNSET_HOME>/runs/<epoch>`. */
export function nightStateDir(epoch: string, env: EnvSource = process.env): string {
  return sunsetPath(["runs", epoch], env);
}

/** The folder the night writes its module outcomes to, below its state folder `dir`. */
export function nightOutcomesDir(dir: string): string {
  return join(dir, "outcomes");
}

function outcomeFile(dir: string, key: string): string {
  return join(nightOutcomesDir(dir), `${key}.json`);
}

/** Writes a module's outcome, every string redacted: refusals carry Maven and test output. */
function writeOutcome(dir: string, key: string, outcome: ModuleOutcome, env: EnvSource): void {
  const file = outcomeFile(dir, key);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(
    tmp,
    JSON.stringify(outcome, (_key, value: unknown) =>
      typeof value === "string" ? redact(value, env) : value,
    ),
  );
  renameSync(tmp, file);
}

/**
 * The marker beside a module's checkpoint: the test pull request whose start (after its merge or
 * close) began. A later run of the module for the same pull request, with any attempt number (a
 * restart resubmits it with the next one), goes on from its worktree and checkpoint; another test
 * pull request starts from the first step.
 */
function startMarkerFile(checkpointPath: string): string {
  return `${checkpointPath}.started`;
}

function startBegun(checkpointPath: string, testPullRequest: string): boolean {
  try {
    return readFileSync(startMarkerFile(checkpointPath), "utf8") === testPullRequest;
  } catch {
    return false;
  }
}

/** Written once the start's worktree is ready; a crash before this starts from the first step again. */
function markStartBegun(checkpointPath: string, testPullRequest: string): void {
  const file = startMarkerFile(checkpointPath);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, testPullRequest);
  renameSync(tmp, file);
}

function readOutcome(dir: string, key: string): ModuleOutcome | undefined {
  const file = outcomeFile(dir, key);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as ModuleOutcome;
  } catch {
    // A torn file cannot happen with the rename; anything unreadable counts as not ended.
    return undefined;
  }
}

/** A local model provider that asks for `run_module` with the run's input as the key, then answers. */
function driverModel(): ModelProvider {
  return {
    id: MODEL_ID,
    supports: ["text"],
    async generate(request) {
      // One call per run: once a tool result is in the conversation the run answers, so a module is
      // never run twice by the same run (a parked outcome may be one a run goes on from).
      if (request.messages.some((m) => m.role === "tool")) return { content: "module ended" };
      const user = request.messages.findLast((m) => m.role === "user");
      const key = typeof user?.content === "string" ? user.content : "";
      return {
        content: "",
        toolCalls: [{ id: "call_run_module", name: TOOL_NAME, arguments: { key } }],
      };
    },
  };
}

const AGENT: AgentSpec = {
  id: "sunset-module",
  name: "Sunset module run",
  instructions: "Call run_module with the key you are given.",
  model: MODEL_ID,
  tools: [TOOL_NAME],
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n", 1)[0] ?? "";
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

const TERMINAL_RUN = new Set(["succeeded", "failed", "cancelled"]);

function emptyCounts(): NightCounts {
  return { merged: 0, refused: 0, parked: 0, skipped: 0, stopped: 0, notStarted: 0 };
}

/** An event kind that ends a step of a module, for the count of steps a restart does not repeat. */
const STEP_END = /(?:_done|_finished|_passed|_opened|_captured|\.finished)$/;

/**
 * A lease of a dead holder means the previous run did not end cleanly (a SIGKILL cannot be caught, so
 * nothing else says so). The step it stopped at is the last heartbeat's first module in progress;
 * the finished steps are that module's step-end events, and the repeats are the performances beyond
 * the first of an effect key, as `count-effects` counts them. Both facts are events, so the report
 * and `night-shift.log` read them.
 */
export function recordTakeover(
  dir: string,
  epoch: string,
  holder: { pid: number; host: string },
  emit: (event: CrewEvent) => void,
  at: Date,
): void {
  const earlier = readEvents(dir);
  const lastTs = earlier.at(-1)?.ts;
  // The kill happened after the last thing the dead process wrote.
  const stoppedAt = lastTs ?? at.toISOString();
  const beat = earlier.findLast((e) => e.kind === "controller.heartbeat");
  const inProgress = beat?.data?.inProgress;
  const first = Array.isArray(inProgress) ? inProgress[0] : undefined;
  const key =
    first !== null && typeof first === "object" && !Array.isArray(first) ? first.module : undefined;
  const step =
    first !== null && typeof first === "object" && !Array.isArray(first) ? first.step : undefined;
  // `owner/name/module`: a repository is two segments, a module path may hold more.
  const parts = typeof key === "string" ? key.split("/") : [];
  const repo = parts.length > 2 ? parts.slice(0, 2).join("/") : undefined;
  const mod = parts.slice(2).join("/");
  const own = earlier.filter((e) => e.repo === repo && e.module === mod);
  const finished = own.filter((e) => STEP_END.test(e.kind)).length;
  emit({
    ts: stoppedAt,
    epoch,
    agent: "controller",
    kind: "process_killed",
    data: { pid: holder.pid, host: holder.host },
  });
  const data: JsonObject = {
    finishedSteps: finished,
    repeated: countEffects(dir).repeated,
    step: finished + 1,
    ...(typeof step === "string" ? { stepKind: step } : {}),
    ...(own.at(-1) === undefined ? {} : { agent: own.at(-1)?.agent ?? "" }),
  };
  emit({
    ts: at.toISOString(),
    epoch,
    agent: "controller",
    kind: "night_restarted",
    ...(repo !== undefined && mod !== "" ? { repo, module: mod } : {}),
    data,
  });
}

/** Runs the night of one epoch. See the file comment. */
export async function runNight(options: NightOptions, deps: NightDeps): Promise<NightResult> {
  const { epoch } = options;
  const env = options.env ?? process.env;
  const now = deps.now ?? (() => new Date());
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_INTERVAL_MS;
  const pollMs = deps.pollMs ?? DEFAULT_POLL_MS;
  const graceMs = deps.graceMs ?? DEFAULT_GRACE_MS;
  const dir = nightStateDir(epoch, env);
  mkdirSync(dir, { recursive: true });
  writeRunTimeZone(dir, options.nightly.timezone);

  const progress = new Map<string, string>();
  let budgetHandle: Pick<Budget, "status"> | undefined;
  const emit = (event: CrewEvent): void => {
    if (event.repo !== undefined && event.module !== undefined) {
      progress.set(`${event.repo}/${event.module}`, event.kind);
    }
    try {
      appendEvent(dir, event, env);
    } catch (error) {
      // The event log itself failed; stderr is the only place left to say so.
      process.stderr.write(`controller: cannot write event ${event.kind}: ${describe(error)}\n`);
    }
    deps.onEvent?.(event);
  };
  const log = (kind: string, data?: JsonObject, repo?: string, module?: string): void =>
    emit({
      ts: now().toISOString(),
      epoch,
      agent: "controller",
      kind,
      ...(repo === undefined ? {} : { repo }),
      ...(module === undefined ? {} : { module }),
      ...(data === undefined ? {} : { data }),
    });

  const windowEnd = nightEnd(epoch, options.nightly);
  const timeLeftMs = () => Math.max(0, windowEnd.getTime() - now().getTime());

  // 1. The lease.
  const leasePath = leaseFile(sunsetHome(env));
  let taken: ReturnType<typeof acquireEpochLease>;
  try {
    taken = acquireEpochLease(leasePath, epoch);
  } catch (error) {
    log("controller.failed", { step: "lease", message: describe(error) });
    return finishedError();
  }
  if (!taken.acquired) {
    log("controller.held", { pid: taken.holder.pid, host: taken.holder.host });
    return { status: "held", epoch, holder: taken.holder };
  }
  // The chaos report tells a restarted crew from the one that died by this event and its pid.
  log("controller.started", { pid: process.pid });

  if (taken.tookOver !== undefined) recordTakeover(dir, epoch, taken.tookOver, emit, now());

  // The network (task 096): an outage open in the night's events goes on in this process.
  const outage = new NetworkOutage(readEvents(dir), (kind, data) => log(kind, data), now);
  const networkLookMs = deps.networkLookMs ?? NETWORK_LOOK_MS;
  const stopAsked = (): boolean => deps.stop?.aborted === true;
  const networkFailed = (error: unknown): void =>
    log("controller.failed", { step: "network_look", message: describe(error) });
  /** One look at the network; a watch that throws counts as up, as the night was before it. */
  const networkUp = async (watch: Pick<NetworkWatch, "look">): Promise<boolean> => {
    try {
      return await outage.look(watch);
    } catch (error) {
      networkFailed(error);
      return true;
    }
  };

  // The model account (task 104): a hold open in the night's events goes on in this process.
  const accountHold = new AccountHold(readEvents(dir), (kind, data) => log(kind, data), now);
  const accountLookMs = deps.accountLookMs ?? ACCOUNT_LOOK_MS;
  /** The chat message of the open hold, once: a restart sends it only when no earlier process did. */
  const notifyAccount = async (): Promise<void> => {
    const refusal = accountHold.refusal;
    const since = accountHold.since;
    if (refusal === undefined || since === undefined) return;
    const key = `account-hold:${epoch}:${since.toISOString()}`;
    if (readEvents(dir).some((e) => e.kind === ACCOUNT_NOTIFIED_KIND && e.data?.key === key)) {
      return;
    }
    if (deps.accountNotice === undefined) {
      log("controller.account_notice_skipped", { key, reason: "no chat is configured" });
      return;
    }
    try {
      await deps.accountNotice({ epoch, key, refusal, since });
      log(ACCOUNT_NOTIFIED_KIND, { key, cause: refusal.cause });
    } catch (error) {
      log("controller.failed", { step: "account_notice", message: describe(error) });
    }
  };

  const beat = (): void => {
    const inProgress: JsonObject[] = [...progress.entries()]
      .filter(([key]) => running.has(key))
      .map(([key, step]) => ({ module: key, step }));
    log("controller.heartbeat", {
      inProgress,
      spentUsd: budgetHandle?.status().spentUsd ?? 0,
      timeLeftMs: timeLeftMs(),
      // The night is not hung: it waits for the network.
      // The network comes first: with both gone, the night waits for the network.
      ...(outage.since !== undefined
        ? { waitingFor: "network", networkLostSince: outage.since.toISOString() }
        : accountHold.since !== undefined
          ? {
              waitingFor: "model account",
              accountHeldSince: accountHold.since.toISOString(),
              accountCause: accountHold.refusal?.cause ?? "unavailable",
            }
          : {}),
    });
  };
  const running = new Set<string>();
  const timer = setInterval(() => {
    try {
      beat();
    } catch (error) {
      log("controller.heartbeat_failed", { message: describe(error) });
    }
  }, heartbeatMs);

  let reason: NightEndReason = "no_work";
  let nightPlan: NightPlan | undefined;
  const counts = emptyCounts();
  const outcomes: ModuleOutcome[] = [];
  const carry: ModuleOutcome[] = [];
  let carryOverPath: string | undefined;
  let durable: Durable | undefined;
  let ownBudget: Budget | undefined;
  const overridesByRepo = new Map<string, EffectiveOverrides>();
  // Set when the process stops for machine faults in a row and is to be started again.
  let restart: FaultStop | undefined;
  // The first line of the fault that ended the night (reason `fault`), for the end event.
  let faultEnd: string | undefined;

  try {
    try {
      if (deps.sandbox !== undefined) {
        const sandbox = await deps
          .sandbox()
          .catch((error: unknown): SandboxStatus => ({ active: false, reason: describe(error) }));
        log(
          "build_sandbox",
          sandbox.active ? { active: true } : { active: false, reason: sandbox.reason },
        );
        // Before any work: the catch below says `controller.failed` and the night ends as an error.
        if (!sandbox.active && sandboxRequired(env))
          throw new Error(missingSandboxMessage(sandbox.reason));
      }
      // Wait for the start of the night; `compressed` skips only this wait.
      if (options.compressed !== true) {
        const start = nightStart(epoch, options.nightly);
        while (now().getTime() < start.getTime() && now().getTime() < windowEnd.getTime()) {
          await sleep(pollMs);
        }
      }
      // No network at the start: wait for it before the stores, the plan and the first module. The
      // window's end and a stop end the wait at once; the loop below then ends the night.
      if (deps.network !== undefined) {
        await awaitNetwork({
          watch: deps.network,
          outage,
          lookMs: networkLookMs,
          pollMs,
          open: () => now().getTime() < windowEnd.getTime() && !stopAsked(),
          sleep,
          onFailed: networkFailed,
        });
      }

      // 2. The stores and the plan.
      durable = await (deps.openDurable ?? openDurable)(dir, `night-${epoch}`);
      let budget = deps.budget;
      if (budget === undefined) {
        ownBudget = openBudget(budgetDir(env), epoch, {
          nightUsd: options.budget.nightUsd,
          repoUsd: options.budget.repoUsd,
        });
        budget = ownBudget;
      }
      budgetHandle = budget;
      const roster =
        options.repos === undefined
          ? options.roster
          : {
              ...options.roster,
              repos: options.roster.repos.filter((r) => options.repos?.includes(r.repo)),
            };
      const resolvedOverrides: Record<string, ResolvedOverrides> = {};
      for (const entry of deps.readOverrides === undefined ? [] : roster.repos) {
        const crew = {
          attempts: options.nightly.maxAttemptsPerModule,
          budgetUsd: options.budget.repoUsd,
          parallel: options.nightly.parallelModules,
          packs: entry.packs,
        };
        let resolved: ResolvedOverrides;
        try {
          resolved = resolveOverrides(await deps.readOverrides?.(entry.repo), crew);
        } catch (error) {
          const why = `cannot be read: ${describe(error)}`;
          resolved = {
            ok: false,
            key: "(file)",
            line: 1,
            reason: `overrides: (file) at line 1: ${why}`,
          };
        }
        for (const event of overrideEvents(resolved, {
          ts: now().toISOString(),
          epoch,
          repo: entry.repo,
        })) {
          emit(event);
        }
        resolvedOverrides[entry.repo] = resolved;
        if (resolved.ok) {
          overridesByRepo.set(entry.repo, resolved.overrides);
          budget.limitRepo?.(entry.repo, resolved.overrides.budgetUsd);
        }
      }
      nightPlan = await plan(
        {
          epoch,
          roster,
          overrides: resolvedOverrides,
          reports: options.reports,
          budget: budget.status(),
          maxModulesPerNight: options.nightly.maxModulesPerNight,
        },
        { emit, lessons: deps.lessons, approvals: deps.approvals, env, now },
      );
      log("controller.planned", {
        repositories: new Set(nightPlan.modules.map((m) => m.repo)).size,
        capUsd: budget.status().capUsd,
        modules: nightPlan.modules.length,
        carriedOver: nightPlan.carriedOver.length,
        retired: nightPlan.retired.length,
      });

      const end = await drive(nightPlan, durable, budget, counts, outcomes, carry, running);
      if (typeof end === "string") reason = end;
      else restart = end;
    } catch (error) {
      reason = "error";
      log("controller.failed", { step: "night", message: describe(error) });
    }

    // 6. The carry-over, the night's end event, the Clerk, the lease.
    // A fault stop is not the night's end: the next process goes on with this epoch's state.
    if (restart !== undefined) {
      log("controller.fault_restart", { exitCode: EXIT_FAULT_RESTART, stop: restart.stop });
    } else if (nightPlan !== undefined) {
      try {
        carryOverPath = saveCarryOver(
          epoch,
          [...nightPlan.carriedOver, ...nightPlan.retired, ...carry],
          env,
        );
        log("controller.carry_over_saved", {
          path: carryOverPath,
          modules: carry.length + nightPlan.carriedOver.length,
        });
      } catch (error) {
        reason = "error";
        log("controller.failed", { step: "carry_over", message: describe(error) });
      }
    }
    let finalStatus: ReturnType<Budget["status"]> | undefined;
    try {
      finalStatus = budgetHandle?.status();
    } catch {
      // The ledger failed (it is why the night may have ended); the end event goes without spend.
    }
    if (restart === undefined) {
      log("controller.night_ended", {
        reason,
        ...counts,
        ...(finalStatus === undefined
          ? {}
          : { spentUsd: finalStatus.spentUsd, capUsd: finalStatus.capUsd }),
        ...(faultEnd === undefined ? {} : { fault: faultEnd }),
      });
    }
  } finally {
    clearInterval(timer);
    closeQuietly(durable);
    if (ownBudget !== undefined) closeQuietly(ownBudget);
  }
  if (restart === undefined) {
    try {
      await deps.clerk(epoch);
    } catch (error) {
      log("controller.failed", { step: "clerk", message: describe(error) });
    }
  }
  try {
    releaseEpochLease(leasePath, epoch);
  } catch (error) {
    log("controller.failed", { step: "release_lease", message: describe(error) });
  }
  if (restart !== undefined) {
    return { status: "restart", epoch, exitCode: EXIT_FAULT_RESTART, fault: restart };
  }
  return {
    status: "finished",
    epoch,
    reason,
    counts,
    planCarried: (nightPlan?.carriedOver.length ?? 0) + (nightPlan?.retired.length ?? 0),
    carryOverPath,
    outcomes,
  };

  function finishedError(): NightResult {
    return {
      status: "finished",
      epoch,
      reason: "error",
      counts: emptyCounts(),
      planCarried: 0,
      carryOverPath: undefined,
      outcomes: [],
    };
  }

  function closeQuietly(handle: { close?: () => void } | undefined): void {
    try {
      handle?.close?.();
    } catch (error) {
      log("controller.failed", { step: "close", message: describe(error) });
    }
  }

  /** The scheduling loop: submit, watch, stop. Fills `counts`, `outcomes` and `carry`. */
  async function drive(
    nightPlan: NightPlan,
    durable: Durable,
    budget: Pick<Budget, "status">,
    counts: NightCounts,
    outcomes: ModuleOutcome[],
    carry: ModuleOutcome[],
    running: Set<string>,
  ): Promise<NightEndReason | FaultStop> {
    const abort = new AbortController();
    const maxFaults = options.nightly.maxFaultsInRow ?? DEFAULT_MAX_FAULTS_IN_ROW;
    // Machine faults in a row (task 067), by module key in the order they ended. Their outcomes are
    // held back: written when the row breaks or the night ends, never when the process stops for it.
    // A row counts only faults of one cause: a fault of another cause starts a row of its own.
    const row = new Map<string, { m: PlannedModule; outcome: ModuleOutcome }>();
    let rowCause: string | undefined;
    let faultRow: Omit<FaultStop, "stop"> | undefined;
    // Modules in a row that ended with a deferred Gitar review (none could merge), and whether that
    // stopped new modules from starting in this night.
    let deferredRow = 0;
    let deferredStop = false;
    const flushRow = (): void => {
      for (const [key, held] of row) writeOutcome(dir, key, held.outcome, env);
      row.clear();
      rowCause = undefined;
    };
    // Modules an earlier stop of this epoch put back: after a restart, fresh modules start first.
    const putBack = new Set<string>();
    for (const e of readEvents(dir)) {
      const names = e.kind === "controller.fault_stop" ? e.data?.modules : undefined;
      if (!Array.isArray(names)) continue;
      for (const n of names) if (typeof n === "string") putBack.add(n);
    }
    // Put-backs for a lost network (task 096), from the night's events so a restart keeps them: how
    // many each module had, and the attempt of the run each was put back from (that run is held until
    // the network is back, then followed by a run whose crash retries count from 1 again).
    const networkPutBacks = new Map<string, number>();
    const networkHeld = new Map<string, number>();
    for (const e of readEvents(dir)) {
      if (e.kind !== "controller.network_put_back" || e.repo === undefined) continue;
      if (e.module === undefined) continue;
      const k = moduleRunKey(epoch, e.repo, e.module);
      networkPutBacks.set(k, (networkPutBacks.get(k) ?? 0) + 1);
      const attempt = e.data?.attempt;
      if (typeof attempt === "number") networkHeld.set(k, attempt);
    }
    // Put-backs for the model account (task 104), from the night's events so a restart keeps them: the
    // attempt of the run each module was put back from, and its turn (the order of its last put-back),
    // so the waiting modules are let through as the test in turn. No limit: one is tried per look.
    const accountHeld = new Map<string, number>();
    const accountTurn = new Map<string, number>();
    let accountSeq = 0;
    for (const e of readEvents(dir)) {
      if (e.kind !== ACCOUNT_PUT_BACK_KIND || e.repo === undefined || e.module === undefined) {
        continue;
      }
      const k = moduleRunKey(epoch, e.repo, e.module);
      const attempt = e.data?.attempt;
      if (typeof attempt === "number") accountHeld.set(k, attempt);
      accountSeq += 1;
      accountTurn.set(k, accountSeq);
    }
    // The module let through as the test of the account, and where its events begin.
    let accountProbe: string | undefined;
    let accountProbeFrom = 0;
    let lastAccountLook = now().getTime();
    // A hold opened by an earlier process whose message was not handed to the chat yet.
    if (accountHold.isOpen) await notifyAccount();
    /** Ends the hold: the test module's Tirion run was accepted. */
    const accountBack = (): void => {
      accountProbe = undefined;
      accountHold.back();
    };
    /**
     * Whether a Tirion run of the test module was accepted: a `tirion.finished` without
     * `accountRefused` that reached the provider, or one that reported tokens.
     */
    const probeAccepted = (key: string): boolean => {
      const m = byKey.get(key);
      if (m === undefined) return false;
      return readEvents(dir)
        .slice(accountProbeFrom)
        .some((e) => {
          if (e.kind !== "tirion.finished" || e.repo !== m.repo || e.module !== m.module) {
            return false;
          }
          if (e.data?.accountRefused !== undefined) return false;
          const tokens = e.data?.inputTokens;
          if (typeof tokens === "number" && tokens > 0) return true;
          const kind = e.data?.outcome;
          return typeof kind === "string" && !UNDECIDED_TIRION.has(kind);
        });
    };
    let lastNetworkLook = Date.now();
    const parallel = Math.max(1, options.nightly.parallelModules);
    // A plan stored before cycles were broken still holds them: the later links are not waited for.
    const broken = breakCycles(nightPlan.modules);
    const modules = broken.modules;
    for (const link of broken.dropped) {
      log(
        "controller.cycle_link_dropped",
        { dependency: link.dependency, reason: "dependency cycle: later module not waited for" },
        link.repo,
        link.module,
      );
    }
    const keyOf = (m: Pick<PlannedModule, "repo" | "module">) =>
      moduleRunKey(epoch, m.repo, m.module);
    const byKey = new Map(modules.map((m) => [keyOf(m), m]));
    const ended = new Map<string, ModuleOutcome>();
    const stopped = new Set<string>();
    const outcomeStates = new Map<string, Map<string, ModuleEnd>>();
    const setState = (repo: string, module: string, state: ModuleEnd) => {
      const map = outcomeStates.get(repo) ?? new Map<string, ModuleEnd>();
      map.set(module, state);
      outcomeStates.set(repo, map);
    };
    for (const s of nightPlan.skipped) setState(s.repo, s.module, "skipped");
    for (const d of nightPlan.done) setState(d.repo, d.module, d.state);
    /** Writes the ledger entry of a module that ended merged or skipped; safe to repeat. */
    const markDone = (m: PlannedModule, outcome: ModuleOutcome): void => {
      const entry = doneEntryOf(epoch, m.packs[0] ?? "", outcome);
      if (entry === undefined) return;
      try {
        recordDone(entry, env);
        log("controller.done_recorded", { state: entry.state, pack: entry.pack }, m.repo, m.module);
      } catch (error) {
        log(
          "controller.failed",
          { step: "done_ledger", message: describe(error) },
          m.repo,
          m.module,
        );
      }
    };
    for (const o of [...nightPlan.carriedOver, ...nightPlan.retired]) {
      setState(o.repo, o.module, o.state);
    }

    // The budget the pipeline sees: at an abort it reports a hard stop, which is the checkpoint.
    const gate: Pick<Budget, "status"> = {
      status: (): BudgetStatus =>
        abort.signal.aborted ? { ...budget.status(), level: "hard_stop" } : budget.status(),
    };
    const pipelineDeps: PipelineDeps = {
      ...deps.pipeline(durable),
      emit: (event) => {
        emit(event);
      },
      budget: gate,
      // The repository's modules of tonight's plan that have not ended: the Migrator shares the
      // repository's budget left among them.
      openModules: (repo) =>
        Math.max(
          1,
          modules.filter((o) => o.repo === repo && !ended.has(keyOf(o)) && !stopped.has(keyOf(o)))
            .length,
        ),
      now,
    };

    // The Omega side: one tool that runs a module, one local model that calls it.
    // A tool that throws fails its run ("raise"), so the controller sees a run that ended without an
    // outcome and retries it; with Omega's default ("return") the model would get the error and the
    // run would succeed without one.
    const tools = new ToolRegistry({ toolErrors: "raise" });
    tools.register(
      tool({
        name: TOOL_NAME,
        description: "Runs one module of tonight's plan to its end state.",
        inputSchema: { key: "string" },
        execute: async ({ key: call }: { key: string }) => {
          // The argument is `<module key>:<attempt>`; the attempt keeps Omega's tool journal apart.
          const key = call.split(":", 1)[0] ?? "";
          const planned = byKey.get(key);
          if (planned === undefined) return { state: "unknown" };
          const name = `${planned.repo}/${planned.module}`;
          const stored = readOutcome(dir, key);
          // A module parked for a person goes on from the decision, read here again so a run started
          // before a restart goes on from it too; any other stored outcome is the module's end.
          let decided: ModuleOutcome | undefined;
          // Only after a test pull request does a module start again from its first step in the same
          // epoch. An approval (approved or refused) goes on from the approved patch on its recorded
          // base; a crash retry of a run and the environment retries inside the pipeline go on in
          // the same worktree; a module carried from an earlier night is in a new epoch anyway.
          let fromStart = false;
          let startPullRequest = "";
          if (stored !== undefined && awaitsTestPullRequest(stored)) {
            // Goes on only in a run submitted for a merged or closed test pull request; the run's own
            // record says so, also after a restart. The run starts again at the characterizer, on
            // the commit the merge made, which holds the new tests.
            const seen = await testDecisionOf(key, call, stored.testPullRequest ?? "");
            if (seen === undefined) return { state: stored.state };
            // A start for this very test pull request that was already begun (a restart, with any
            // attempt number) goes on like any module.
            startPullRequest = stored.testPullRequest ?? "";
            fromStart = !startBegun(checkpointFile(dir, key), startPullRequest);
          } else if (stored !== undefined) {
            if (!awaitsApproval(stored)) return { state: stored.state };
            const state = await deps.approvals.state(
              approvalKey(planned.repo, planned.module, stored.patchHash ?? ""),
            );
            // A run submitted because a person merged or closed the pull request on GitHub goes on
            // too; the pipeline reads the pull request again before it pushes anything.
            const onGithub =
              state === "approved" || state === "denied"
                ? undefined
                : await approvalDecisionOf(key, call);
            if (state !== "approved" && state !== "denied" && onGithub === undefined) {
              return { state: stored.state };
            }
            decided = stored;
          }
          // A held fault of the row is ended for this process, as a stored outcome is.
          if (row.has(key)) return { state: "fault" };
          running.add(name);
          // The module's place in this night (task 100): a run after a crash goes on from it.
          const checkpointPath = checkpointFile(dir, key);
          try {
            let outcome: ModuleOutcome;
            let lastBase: string | undefined;
            try {
              const input = await deps.moduleInput(planned, { fromStart });
              if (fromStart) {
                try {
                  markStartBegun(checkpointPath, startPullRequest);
                } catch (error) {
                  log(
                    "controller.checkpoint_failed",
                    { step: "start_marker", reason: firstLine(describe(error)) },
                    planned.repo,
                    planned.module,
                  );
                }
              }
              lastBase = input.baseCommit;
              const own = overridesByRepo.get(planned.repo);
              const reset = deps.resetWorktree;
              outcome = await runModule(
                {
                  ...input,
                  ...(own === undefined
                    ? {}
                    : {
                        overrides: {
                          attempts: own.attempts,
                          approveEverything: own.approveEverything,
                        },
                      }),
                  ...(decided !== undefined
                    ? { carried: decided }
                    : input.carried === undefined && planned.carried !== undefined
                      ? { carried: planned.carried }
                      : {}),
                },
                {
                  ...pipelineDeps,
                  handoffs: fileHandoffJournal(join(dir, "handoffs", `${key}.json`)),
                  checkpoint: {
                    path: checkpointPath,
                    presentPatchHash: () => worktreePatchHash(input.dir, input.baseCommit),
                    ...(reset === undefined
                      ? {}
                      : {
                          resetToBase: () =>
                            reset(input, (e) => log(e.kind, e.data, planned.repo, planned.module)),
                        }),
                    // A module this process may put back keeps its place; see below.
                    keep: (o) =>
                      stored === undefined &&
                      (o.accountRefused !== undefined ||
                        (deps.network !== undefined && putBackable(o))),
                  },
                },
              );
            } catch (error) {
              log(
                "module_parked",
                { reason: `error: ${describe(error)}` },
                planned.repo,
                planned.module,
              );
              // The crew's own step failed, not the repository: a machine fault (task 067).
              outcome = {
                ...failedOutcome(planned, `error: ${describe(error)}`),
                machineFault: true,
              };
            }
            if (abort.signal.aborted && outcome.awaiting === "budget") {
              stopped.add(key);
              log("controller.module_stopped", { at: "checkpoint" }, planned.repo, planned.module);
              return { state: "stopped" };
            }
            outcome = {
              ...outcome,
              pack: outcome.pack ?? planned.packs[0] ?? "",
              ...(outcome.baseCommit === undefined && lastBase !== undefined
                ? { baseCommit: lastBase }
                : {}),
            };
            // The provider refused the model account (task 104): the module goes back unended, its
            // checkpoint, patch and place kept, and the night holds. No attempt is counted.
            if (outcome.accountRefused !== undefined && stored === undefined) {
              const attempt = Number(call.slice(key.length + 1));
              accountHeld.set(key, attempt);
              accountSeq += 1;
              accountTurn.set(key, accountSeq);
              const opened = accountHold.refuse(outcome.accountRefused);
              log(
                ACCOUNT_PUT_BACK_KIND,
                {
                  attempt,
                  cause: outcome.accountRefused.cause,
                  reason: firstLine(outcome.reason),
                },
                planned.repo,
                planned.module,
              );
              if (accountProbe === key) {
                // The test was refused: the hold goes on, the next look in `accountLookMs`.
                accountProbe = undefined;
                lastAccountLook = now().getTime();
              }
              if (opened) {
                lastAccountLook = now().getTime();
                await notifyAccount();
              }
              return { state: "account" };
            }
            if (accountProbe === key) {
              // The test ended otherwise: accepted when its Tirion run was; a module that ended
              // without needing Tirion decides nothing, and the next one is let through at once.
              if (probeAccepted(key)) accountBack();
              else {
                accountProbe = undefined;
                lastAccountLook = Number.NEGATIVE_INFINITY;
              }
            }
            // A machine fault, or environment retries used up, while no service can be reached: the
            // module goes back unended (task 096). Nothing is written, so neither the row, its
            // environment retries nor its crash retries see it. A module parked for a person (a stored
            // outcome) ends as it does today.
            const putBacks = networkPutBacks.get(key) ?? 0;
            if (
              deps.network !== undefined &&
              stored === undefined &&
              (outcome.machineFault === true || outcome.reason.startsWith("environment:")) &&
              putBacks < MAX_NETWORK_PUT_BACKS &&
              (outage.lost || !(await networkUp(deps.network)))
            ) {
              lastNetworkLook = Date.now();
              const attempt = Number(call.slice(key.length + 1));
              networkPutBacks.set(key, putBacks + 1);
              networkHeld.set(key, attempt);
              log(
                "controller.network_put_back",
                {
                  attempt,
                  putBacks: putBacks + 1,
                  limit: MAX_NETWORK_PUT_BACKS,
                  reason: firstLine(outcome.reason),
                },
                planned.repo,
                planned.module,
              );
              return { state: "network" };
            }
            // Not put back: the module ended, and its place goes with it.
            if (putBackable(outcome)) {
              try {
                removeCheckpoint(checkpointPath);
              } catch (error) {
                log(
                  "controller.checkpoint_failed",
                  { step: "remove", reason: firstLine(describe(error)) },
                  planned.repo,
                  planned.module,
                );
              }
            }
            deferredRow = deferralRow(deferredRow, outcome.reason);
            if (deferredRow >= MAX_GITAR_DEFERRALS && !deferredStop) {
              deferredStop = true;
              log("controller.gitar_deferred_stop", {
                count: deferredRow,
                reason: firstLine(outcome.reason),
              });
            }
            // A scan job that kept failing on a download (task 107) is the outside service's fault,
            // not this machine's: it neither counts towards the faults in a row nor breaks the row.
            if (outcome.machineFault === true && isOutsideServiceFault(outcome.reason)) {
              log(
                "controller.fault_not_counted",
                { reason: firstLine(outcome.reason), cause: "outside_service" },
                planned.repo,
                planned.module,
              );
              writeOutcome(dir, key, outcome, env);
              markDone(planned, outcome);
              return { state: outcome.state };
            }
            if (outcome.machineFault === true) {
              const cause = faultCause(outcome.reason, planned.repo, planned.module);
              if (row.size > 0 && cause !== rowCause) {
                if (faultRow !== undefined) {
                  // The row already stopped the process; a fault of another cause ends as it is.
                  log(
                    "controller.fault_counted",
                    { count: 1, limit: maxFaults, cause, outsideRow: true },
                    planned.repo,
                    planned.module,
                  );
                  writeOutcome(dir, key, outcome, env);
                  markDone(planned, outcome);
                  return { state: outcome.state };
                }
                // Another cause breaks the row: its held outcomes are written, a new row starts.
                flushRow();
              }
              rowCause = cause;
              row.set(key, { m: planned, outcome });
              log(
                "controller.fault_counted",
                { count: row.size, limit: maxFaults, cause },
                planned.repo,
                planned.module,
              );
              if (faultRow === undefined && row.size >= maxFaults) {
                const first = [...row.values()][0]?.outcome.reason ?? outcome.reason;
                faultRow = {
                  count: row.size,
                  modules: [...row.values()].map((h) => `${h.m.repo}/${h.m.module}`),
                  message: firstLine(first),
                  cause,
                };
              }
              return { state: "fault" };
            }
            // Any other end breaks the row; after a stop the row stays held for the restart.
            if (faultRow === undefined) flushRow();
            writeOutcome(dir, key, outcome, env);
            markDone(planned, outcome);
            return { state: outcome.state };
          } finally {
            running.delete(name);
          }
        },
      }),
    );
    const runtime = new OmegaRuntime({
      tools,
      providers: new ProviderRegistry().register(driverModel()),
      maxTurns: 2,
      toolTimeoutMs: Math.max(60_000, timeLeftMs() + graceMs),
    });
    const controller = new DurableRunController({ runtime, store: durable.runs });
    const recoverStaleAfterMs = deps.recoverStaleAfterMs ?? DEFAULT_RECOVER_STALE_MS;

    let draining = true;
    const workers = Array.from({ length: parallel }, (_, index) =>
      (async () => {
        const worker = new DurableRunWorker({
          controller,
          workerId: `night-${epoch}-${process.pid}-${index}`,
          recoverStaleAfterMs,
        });
        while (draining) {
          try {
            if ((await worker.runOnce()) === undefined) await sleep(pollMs);
          } catch (error) {
            log("controller.worker_failed", { worker: index, message: describe(error) });
            await sleep(pollMs);
          }
        }
      })(),
    );

    const attemptOf = (r: DurableRunRecord): number => {
      const n = r.metadata?.attempt;
      return typeof n === "number" ? n : 1;
    };
    /** The attempts before the run's own count of crash retries began (0, or those before a decision). */
    const baseOf = (r: DurableRunRecord): number => {
      const n = r.metadata?.base;
      return typeof n === "number" ? n : 0;
    };
    /** The run's place among its crash retries, from 1; compared with `MAX_RUN_ATTEMPTS`. */
    const retriesOf = (r: DurableRunRecord): number => attemptOf(r) - baseOf(r);
    /** What a crash retry of a run keeps: its base, and the decision it was started for. */
    const retryMeta = (r: DurableRunRecord): JsonObject => {
      const meta: JsonObject = {};
      if (baseOf(r) > 0) meta.base = baseOf(r);
      const approval = r.metadata?.approval;
      const patchHash = r.metadata?.patchHash;
      if (typeof approval === "string") meta.approval = approval;
      if (typeof patchHash === "string") meta.patchHash = patchHash;
      const testPullRequest = r.metadata?.testPullRequest;
      const testPullRequestState = r.metadata?.testPullRequestState;
      if (typeof testPullRequest === "string") meta.testPullRequest = testPullRequest;
      if (typeof testPullRequestState === "string") {
        meta.testPullRequestState = testPullRequestState;
      }
      return meta;
    };
    /**
     * The test pull request state a run of the module was submitted for (`<key>:<attempt>`), when it
     * was submitted for `pullRequest`; read from the durable run record, a local read.
     */
    const testDecisionOf = async (
      key: string,
      call: string,
      pullRequest: string,
    ): Promise<string | undefined> => {
      const attempt = Number(call.slice(key.length + 1));
      const runs = await durable.runs.list();
      const run = runs.find((r) => r.metadata?.[KEY_META] === key && attemptOf(r) === attempt);
      const state = run?.metadata?.testPullRequestState;
      if (run?.metadata?.testPullRequest !== pullRequest) return undefined;
      return state === "merged" || state === "closed" ? state : undefined;
    };
    /** The pull request decision (`pull_request_*`) the run `call` was submitted for; a local read. */
    const approvalDecisionOf = async (key: string, call: string): Promise<string | undefined> => {
      const attempt = Number(call.slice(key.length + 1));
      const runs = await durable.runs.list();
      const run = runs.find((r) => r.metadata?.[KEY_META] === key && attemptOf(r) === attempt);
      const approval = run?.metadata?.approval;
      return typeof approval === "string" && approval.startsWith("pull_request_")
        ? approval
        : undefined;
    };
    /** Queues the run of a module for an attempt, unless one exists for that key and attempt. */
    const submit = (m: PlannedModule, attempt: number, extra: JsonObject = {}) => {
      const key = keyOf(m);
      return controller.submitIfAbsent(
        AGENT,
        { input: `${key}:${attempt}` },
        (existing) =>
          existing.some((r) => r.metadata?.[KEY_META] === key && attemptOf(r) === attempt),
        {
          metadata: { ...extra, [KEY_META]: key, attempt, repo: m.repo, module: m.module, epoch },
        },
      );
    };

    // Modules parked for a person this round, and the modules that wait on one of them, by key (the
    // value is the module awaited). Both are computed again every round.
    let approvalWaits = new Set<string>();
    let approvalHolds = new Map<string, string>();
    const lastLook = new Map<string, number>();
    const approvalLookMs = deps.approvalLookMs ?? APPROVAL_LOOK_MS;
    const windowOpen = (): boolean => now().getTime() < windowEnd.getTime();
    /**
     * Ends a module whose run, going on with a decision (`what`), ended without an outcome after every
     * attempt, as any such run does. The outcome keeps what it waits for (verdict, patch hash,
     * `awaiting`, test pull request), so the next night goes on from the decision already seen. A
     * restart finds the same outcome stored and records it again without a second event.
     */
    const endExhausted = (
      m: PlannedModule,
      stored: ModuleOutcome,
      run: DurableRunRecord,
      what: string,
    ): "ended" => {
      const failure: ModuleOutcome = {
        ...stored,
        reason: `error: the run for ${what} ${run.status} without an outcome after ${retriesOf(run)} attempts${run.error === undefined ? "" : ` (${firstLine(run.error)})`}`,
        carryOver: true,
      };
      if (stored.reason !== failure.reason) {
        log("module_parked", { reason: failure.reason }, m.repo, m.module);
        writeOutcome(dir, keyOf(m), failure, env);
      }
      record(m, failure);
      return "ended";
    };
    /**
     * One round of a module whose stored outcome waits for a person: `running` when a run goes on with
     * the decision, `ended` when that run ended without an outcome after every attempt, `waiting`
     * otherwise. The approval is looked at once every `approvalLookMs`.
     */
    const approvalRound = async (
      m: PlannedModule,
      stored: ModuleOutcome,
      run: DurableRunRecord | undefined,
      slotFree: boolean,
    ): Promise<"running" | "waiting" | "ended"> => {
      const key = keyOf(m);
      if (run !== undefined && !TERMINAL_RUN.has(run.status)) return "running";
      const decision = run?.metadata?.approval;
      if (
        run !== undefined &&
        typeof decision === "string" &&
        run.metadata?.patchHash === stored.patchHash
      ) {
        // A run already went on with this decision. When it ended with an outcome, that outcome waits
        // for another approval (a moved head): the next night looks at it, as before.
        if (run.status === "succeeded") return "waiting";
        if (retriesOf(run) >= MAX_RUN_ATTEMPTS) {
          return endExhausted(m, stored, run, `the ${decision} decision`);
        }
        if (!slotFree) return "waiting";
        // It ended without one (a crash): a crash retry, as for any run.
        log(
          "controller.resubmitted",
          { attempt: attemptOf(run) + 1, status: run.status, approval: decision },
          m.repo,
          m.module,
        );
        await submit(m, attemptOf(run) + 1, retryMeta(run));
        return "running";
      }
      if (!slotFree) return "waiting";
      const at = now().getTime();
      const last = lastLook.get(key);
      if (last !== undefined && at - last < approvalLookMs) return "waiting";
      lastLook.set(key, at);
      let state: string;
      try {
        state = await deps.approvals.state(approvalKey(m.repo, m.module, stored.patchHash ?? ""));
      } catch (error) {
        log(
          "controller.failed",
          { step: "approval_look", message: describe(error) },
          m.repo,
          m.module,
        );
        return "waiting";
      }
      if (state !== "approved" && state !== "denied" && deps.approvalPullRequest !== undefined) {
        // A person may have merged or closed the pull request on GitHub: that ends the wait too, and
        // the run reads the pull request again before it pushes anything.
        try {
          const onGithub = await deps.approvalPullRequest(m.repo, m.module, stored.patchHash ?? "");
          if (onGithub !== undefined) state = `pull_request_${onGithub}`;
        } catch (error) {
          log(
            "controller.failed",
            { step: "approval_pull_request_look", message: describe(error) },
            m.repo,
            m.module,
          );
        }
      }
      if (state === "none" || state === "pending") return "waiting";
      // The next attempt keeps Omega's tool journal apart; its crash retries count from it.
      const attempt = (run === undefined ? 0 : attemptOf(run)) + 1;
      log("controller.approval_seen", { decision: state, attempt }, m.repo, m.module);
      await submit(m, attempt, {
        base: attempt - 1,
        approval: state,
        patchHash: stored.patchHash ?? "",
      });
      return "running";
    };
    const lastTestLook = new Map<string, number>();
    const testLookFailed = new Set<string>();
    const testLookMs = deps.testPullRequestLookMs ?? TEST_PR_LOOK_MS;
    // Remote looks made in the current round; set to 0 at the start of every round.
    let testLooks = 0;
    /**
     * One round of a module whose stored outcome waits for the merge of its test pull request (task
     * 074): `running` when a run goes on with a merged or closed pull request, `ended` when that run
     * ended without an outcome after every attempt, `waiting` otherwise. The
     * pull request is a remote read: once every `testLookMs` per module, at most
     * `MAX_TEST_PR_LOOKS_PER_ROUND` in a round.
     */
    const testPullRequestRound = async (
      m: PlannedModule,
      stored: ModuleOutcome,
      run: DurableRunRecord | undefined,
      slotFree: boolean,
    ): Promise<"running" | "waiting" | "ended"> => {
      const key = keyOf(m);
      const look = deps.testPullRequestState;
      if (look === undefined) return "waiting";
      if (run !== undefined && !TERMINAL_RUN.has(run.status)) return "running";
      const pullRequest = stored.testPullRequest ?? "";
      const decision = run?.metadata?.testPullRequestState;
      if (
        run !== undefined &&
        typeof decision === "string" &&
        run.metadata?.testPullRequest === pullRequest
      ) {
        // A run already went on with this pull request and state: the decision is used once.
        if (run.status === "succeeded") return "waiting";
        if (retriesOf(run) >= MAX_RUN_ATTEMPTS) {
          return endExhausted(m, stored, run, `test pull request ${pullRequest} (${decision})`);
        }
        if (!slotFree) return "waiting";
        log(
          "controller.resubmitted",
          {
            attempt: attemptOf(run) + 1,
            status: run.status,
            testPullRequest: pullRequest,
            ...(run.error === undefined ? {} : { error: run.error.split("\n", 1)[0] ?? "" }),
          },
          m.repo,
          m.module,
        );
        await submit(m, attemptOf(run) + 1, retryMeta(run));
        return "running";
      }
      if (!slotFree || testLooks >= MAX_TEST_PR_LOOKS_PER_ROUND) return "waiting";
      const at = now().getTime();
      const last = lastTestLook.get(key);
      if (last !== undefined && at - last < testLookMs) return "waiting";
      lastTestLook.set(key, at);
      testLooks += 1;
      let state: string;
      try {
        state = await look(m.repo, pullRequest);
      } catch (error) {
        if (!testLookFailed.has(key)) {
          testLookFailed.add(key);
          log(
            "controller.failed",
            { step: "test_pull_request_look", pullRequest, message: describe(error) },
            m.repo,
            m.module,
          );
        }
        return "waiting";
      }
      if (state !== "merged" && state !== "closed") return "waiting";
      const attempt = (run === undefined ? 0 : attemptOf(run)) + 1;
      log(
        "controller.test_pull_request_seen",
        { pullRequest, decision: state, attempt },
        m.repo,
        m.module,
      );
      await submit(m, attempt, {
        base: attempt - 1,
        testPullRequest: pullRequest,
        testPullRequestState: state,
      });
      return "running";
    };
    /** The module, at any depth of `m`'s dependencies, that waits for a person; `undefined` if none. */
    const awaitedBy = (m: PlannedModule, seen = new Set<string>()): string | undefined => {
      for (const dep of m.dependsOn) {
        if (seen.has(dep)) continue;
        seen.add(dep);
        const o = modules.find((x) => x.repo === m.repo && x.module === dep);
        if (o === undefined || ended.has(keyOf(o))) continue;
        if (approvalWaits.has(keyOf(o))) return dep;
        const deeper = awaitedBy(o, seen);
        if (deeper !== undefined) return deeper;
      }
      return undefined;
    };

    const record = (m: PlannedModule, outcome: ModuleOutcome): void => {
      ended.set(keyOf(m), outcome);
      setState(m.repo, m.module, outcome.state);
      // A stored outcome from before a restart reaches the ledger here.
      markDone(m, outcome);
    };

    /** Stops the workers; at an abort, running modules first get the grace to reach a checkpoint. */
    let workersStopped = false;
    const stopWorkers = async (end: NightEndReason | "fault_stop"): Promise<void> => {
      // A fault stop at its limit stops the workers before it ends the night: once is enough.
      if (workersStopped) return;
      workersStopped = true;
      const aborting =
        end === "budget_stop" ||
        end === "window_end" ||
        end === "fault" ||
        end === "fault_stop" ||
        end === "stopped";
      if (aborting) {
        abort.abort();
        log("controller.abort", { reason: end });
        const deadline = Date.now() + graceMs;
        while (running.size > 0 && Date.now() < deadline) await sleep(Math.min(pollMs, 50));
        if (running.size > 0) {
          log("controller.grace_expired", { modules: [...running].sort(compareCodeUnits) });
        }
      }
      draining = false;
      const settled = Promise.all(workers);
      // The losing timer is cleared: left pending it would keep the process alive for the whole
      // grace period after the night has ended.
      let graceTimer: NodeJS.Timeout | undefined;
      const waited = await Promise.race([
        settled.then(() => true),
        new Promise<boolean>((resolve) => {
          graceTimer = setTimeout(
            () => resolve(false),
            aborting ? graceMs : Math.max(graceMs, pollMs * 4),
          );
        }),
      ]);
      clearTimeout(graceTimer);
      if (!waited) log("controller.workers_abandoned");
    };

    /**
     * Machine faults in a row reached the limit (task 067). The stop is counted against earlier stops of
     * the epoch with the same first line: below `MAX_FAULT_STOPS` the process stops with the row put
     * back (its outcomes are never written, so the modules run again after the restart); at it the
     * night ends with `fault`. The record is built from the row once the workers have stopped: a
     * module of the same cause that faults while the running ones finish is held and put back too.
     */
    const stopForFault = async (
      found: Omit<FaultStop, "stop">,
    ): Promise<NightEndReason | FaultStop> => {
      const earlier = readEvents(dir).filter(
        (e) => e.kind === "controller.fault_stop" && e.data?.cause === found.cause,
      ).length;
      const stop = earlier + 1;
      await stopWorkers(stop >= MAX_FAULT_STOPS ? "fault" : "fault_stop");
      const held = [...row.values()];
      const first = held[0]?.outcome.reason;
      const fault: FaultStop = {
        count: Math.max(held.length, found.count),
        modules: held.length > 0 ? held.map((h) => `${h.m.repo}/${h.m.module}`) : found.modules,
        message: first === undefined ? found.message : firstLine(first),
        cause: found.cause,
        stop,
      };
      log("controller.fault_stop", {
        count: fault.count,
        modules: fault.modules,
        message: fault.message,
        cause: fault.cause,
        stop: fault.stop,
        limit: MAX_FAULT_STOPS,
      });
      if (fault.stop >= MAX_FAULT_STOPS) {
        faultEnd = fault.message;
        log("controller.fault_ended", {
          message: fault.message,
          stops: fault.stop,
          modules: fault.modules,
        });
        return finalize("fault");
      }
      // The row goes back: not ended, not written. Modules that ended otherwise keep their outcomes.
      for (const key of row.keys()) ended.delete(key);
      return fault;
    };

    const finalize = async (end: NightEndReason): Promise<NightEndReason> => {
      await stopWorkers(end);
      // The night ends here: a row held back is a real end of its modules now.
      flushRow();
      // Sort every module into an end state, a stop or never started.
      const level = budget.status().level;
      for (const m of modules) {
        const key = keyOf(m);
        const done = ended.get(key) ?? readOutcome(dir, key);
        if (done !== undefined) {
          ended.set(key, done);
          markDone(m, done);
          outcomes.push(done);
          counts[done.state] += 1;
          if (done.carryOver) carry.push(done);
          continue;
        }
        const base = m.carried ?? failedOutcome(m, "");
        const hadRun = runsByKey.has(key);
        if (stopped.has(key) || (hadRun && running.has(`${m.repo}/${m.module}`))) {
          counts.stopped += 1;
          carry.push({ ...base, state: "parked", reason: `stopped at ${end}`, carryOver: true });
        } else {
          counts.notStarted += 1;
          const awaited = approvalHolds.get(key);
          const why =
            awaited !== undefined
              ? `waited for the approval of ${awaited}, not started: ${end}`
              : hadRun
                ? `queued, not started: ${end}`
                : `not started: ${end}`;
          carry.push({
            ...base,
            state: "parked",
            reason: why,
            carryOver: true,
            ...(end === "budget_stop" || end === "soft_stop" || level !== "ok"
              ? { awaiting: "budget" as const }
              : {}),
          });
        }
      }
      return end;
    };

    // Pacing holds. A restart reads the run's own events: a `budget_paced` with no `budget_unpaced`
    // after it is the same hold, so it gets no second event (it is computed again, not stored).
    const pacing = options.nightly.paceBudget === true;
    // A compressed night runs its window from the run's own first event, so a restart keeps the
    // original start; `now()` only starts a run with no record yet.
    const priorEvents = readEvents(dir);
    const firstEvent = priorEvents.find((e) => e.kind === "night_started") ?? priorEvents.at(0);
    const windowStartMs =
      options.compressed === true
        ? (firstEvent === undefined ? now() : new Date(firstEvent.ts)).getTime()
        : nightStart(epoch, options.nightly).getTime();
    // An open hold in the run's record stays open after a restart, even when pacing is now off.
    const lastPaced = priorEvents
      .filter((e) => e.kind === "budget_paced" || e.kind === "budget_unpaced")
      .at(-1);
    let pacedActive = lastPaced?.kind === "budget_paced";
    let runsByKey = new Map<string, DurableRunRecord>();
    // Set after a round with nothing running and nothing acted on, when modules wait on a dependency
    // cycle ("cycle": the cycle members go through the gate next round, which says `dependency <name>
    // waiting`) or on nothing held back ("all": every waiting module goes through the gate).
    let idleRound: "none" | "cycle" | "all" = "none";
    // True when `start`'s own dependencies lead back to it through modules not yet ended.
    const onCycle = (start: PlannedModule): boolean => {
      const seen = new Set<string>();
      const stack = [...start.dependsOn];
      for (let dep = stack.pop(); dep !== undefined; dep = stack.pop()) {
        if (dep === start.module) return true;
        if (seen.has(dep)) continue;
        seen.add(dep);
        for (const o of modules) {
          if (o.repo === start.repo && o.module === dep && !ended.has(keyOf(o))) {
            stack.push(...o.dependsOn);
          }
        }
      }
      return false;
    };
    // 3 to 5. The loop.
    for (;;) {
      const records = await durable.runs.list();
      runsByKey = new Map();
      for (const r of records) {
        const key = r.metadata?.[KEY_META];
        if (typeof key !== "string" || !byKey.has(key)) continue;
        const seen = runsByKey.get(key);
        if (seen === undefined || attemptOf(r) >= attemptOf(seen)) runsByKey.set(key, r);
      }
      let inflight = 0;
      const deferred: { m: PlannedModule; run: DurableRunRecord }[] = [];
      const networkWaits: { m: PlannedModule; run: DurableRunRecord }[] = [];
      const accountWaits: { m: PlannedModule; run: DurableRunRecord }[] = [];
      approvalWaits = new Set();
      const waitingNow: { m: PlannedModule; stored: ModuleOutcome }[] = [];
      for (const m of modules) {
        const key = keyOf(m);
        if (ended.has(key) || stopped.has(key)) continue;
        const held = row.get(key);
        if (held !== undefined) {
          record(m, held.outcome);
          continue;
        }
        const stored = readOutcome(dir, key);
        if (stored !== undefined) {
          // Parked for a person while the window is open: not ended yet (see below).
          const forTestPullRequest =
            awaitsTestPullRequest(stored) && deps.testPullRequestState !== undefined;
          if ((awaitsApproval(stored) || forTestPullRequest) && windowOpen()) {
            waitingNow.push({ m, stored });
            continue;
          }
          record(m, stored);
          continue;
        }
        const run = runsByKey.get(key);
        if (run === undefined) continue;
        // Put back for the network: held until it is back, then run again below.
        if (TERMINAL_RUN.has(run.status) && networkHeld.get(key) === attemptOf(run)) {
          networkWaits.push({ m, run });
          continue;
        }
        // While the network is gone nothing new starts, a crash retry neither.
        if (outage.lost && TERMINAL_RUN.has(run.status)) continue;
        // Put back for the model account (task 104): held until a test run is accepted.
        if (TERMINAL_RUN.has(run.status) && accountHeld.get(key) === attemptOf(run)) {
          accountWaits.push({ m, run });
          continue;
        }
        if (accountHold.isOpen && TERMINAL_RUN.has(run.status)) {
          // The test ended without an outcome (a crash): it decides nothing; it waits for the end of
          // the hold like a crash retry, and the next waiting module is let through at once.
          if (key === accountProbe) {
            accountProbe = undefined;
            lastAccountLook = Number.NEGATIVE_INFINITY;
          }
          continue;
        }
        // A test run submitted before a restart is still the test.
        if (
          accountHold.isOpen &&
          accountProbe === undefined &&
          run.metadata?.accountProbe === true
        ) {
          accountProbe = key;
          accountProbeFrom = readEvents(dir).length;
        }
        if (
          TERMINAL_RUN.has(run.status) &&
          retriesOf(run) < MAX_RUN_ATTEMPTS &&
          putBack.has(`${m.repo}/${m.module}`)
        ) {
          // Put back by a fault stop: queued after the fresh modules this round can start, so one
          // restart shows whether the fault is still there on modules that have not faulted.
          deferred.push({ m, run });
        } else if (TERMINAL_RUN.has(run.status) && retriesOf(run) < MAX_RUN_ATTEMPTS) {
          // Omega will not run a tool step again whose journal says it started (its effect is
          // indeterminate to Omega). `runModule` is safe to repeat (`effect()` and the outcome store),
          // so the module gets a new run with the next attempt number.
          log(
            "controller.resubmitted",
            {
              attempt: attemptOf(run) + 1,
              status: run.status,
              ...(run.error === undefined ? {} : { error: run.error.split("\n", 1)[0] ?? "" }),
            },
            m.repo,
            m.module,
          );
          await submit(m, attemptOf(run) + 1, retryMeta(run));
          inflight += 1;
        } else if (TERMINAL_RUN.has(run.status)) {
          // The run ended without an outcome after every attempt.
          const failure = failedOutcome(
            m,
            `error: run ${run.status} without an outcome${run.error === undefined ? "" : ` (${run.error.split("\n", 1)[0]})`}`,
          );
          log("module_parked", { reason: failure.reason }, m.repo, m.module);
          writeOutcome(dir, key, failure, env);
          record(m, failure);
        } else {
          inflight += 1;
        }
      }
      // Modules parked for a person hold no slot and no budget while they wait; a decision takes a
      // free slot, and the module runs again with its stored outcome as `carried`.
      testLooks = 0;
      for (const { m, stored } of waitingNow) {
        const free =
          inflight < parallel && faultRow === undefined && !outage.lost && !accountHold.isOpen;
        const run = runsByKey.get(keyOf(m));
        const round = awaitsTestPullRequest(stored)
          ? await testPullRequestRound(m, stored, run, free)
          : await approvalRound(m, stored, run, free);
        if (round === "running") inflight += 1;
        else if (round === "waiting") approvalWaits.add(keyOf(m));
      }

      // Start no further module once the crew's own machine is at fault.
      if (faultRow !== undefined) return stopForFault(faultRow);
      if (stopAsked()) return finalize("stopped");

      // The network is gone (task 096): running modules go on, nothing new starts. One look every
      // `networkLookMs`; the window's end, the budget and a stop act at once.
      if (outage.lost && deps.network !== undefined) {
        if (budget.status().level === "hard_stop") return finalize("budget_stop");
        if (!windowOpen()) return finalize("window_end");
        if (Date.now() - lastNetworkLook >= networkLookMs) {
          lastNetworkLook = Date.now();
          await networkUp(deps.network);
        }
        if (outage.lost) {
          await sleep(pollMs);
          continue;
        }
      }
      // The model account is held (task 104): modules in work go on, nothing new starts. Every
      // `accountLookMs` one waiting module, in turn, is let through as the test; the window's end,
      // the budget and a stop act at once. With no module waiting, one new module is the test.
      if (accountProbe !== undefined && probeAccepted(accountProbe)) accountBack();
      let freshProbe = false;
      if (accountHold.isOpen) {
        if (budget.status().level === "hard_stop") return finalize("budget_stop");
        if (!windowOpen()) return finalize("window_end");
        const due = now().getTime() - lastAccountLook >= accountLookMs;
        if (accountProbe === undefined && due && inflight < parallel) {
          const turnOf = (w: { m: PlannedModule }): number => accountTurn.get(keyOf(w.m)) ?? 0;
          const next = accountWaits.toSorted((a, b) => turnOf(a) - turnOf(b))[0];
          if (next === undefined) freshProbe = true;
          else {
            lastAccountLook = now().getTime();
            accountProbe = keyOf(next.m);
            accountProbeFrom = readEvents(dir).length;
            const attempt = attemptOf(next.run) + 1;
            log(
              ACCOUNT_PROBE_KIND,
              { attempt, waiting: accountWaits.length },
              next.m.repo,
              next.m.module,
            );
            await submit(next.m, attempt, {
              ...retryMeta(next.run),
              base: attempt - 1,
              accountProbe: true,
            });
          }
        }
        if (!freshProbe) {
          await sleep(pollMs);
          continue;
        }
      }
      // Back: the modules put back for the account take the free places first, then those of the
      // network. Their new run's crash retries count from 1 (`base`), so the hold used up none.
      let resumed = false;
      for (const { m, run } of accountWaits) {
        if (inflight >= parallel) break;
        const attempt = attemptOf(run) + 1;
        log(
          "controller.resubmitted",
          { attempt, status: run.status, account: true },
          m.repo,
          m.module,
        );
        await submit(m, attempt, { ...retryMeta(run), base: attempt - 1 });
        inflight += 1;
        resumed = true;
      }
      for (const { m, run } of networkWaits) {
        if (inflight >= parallel) break;
        const attempt = attemptOf(run) + 1;
        log(
          "controller.resubmitted",
          { attempt, status: run.status, network: true },
          m.repo,
          m.module,
        );
        await submit(m, attempt, { ...retryMeta(run), base: attempt - 1 });
        inflight += 1;
        resumed = true;
      }

      const status = budget.status();
      if (status.level === "hard_stop") return finalize("budget_stop");
      if (now().getTime() >= windowEnd.getTime()) return finalize("window_end");
      const soft = status.level === "soft_stop";

      const pace = pacing
        ? paceAllowance({
            nowMs: now().getTime(),
            windowStartMs,
            windowEndMs: windowEnd.getTime(),
            capUsd: status.capUsd,
            headroomUsd: options.budget.repoUsd,
            committedUsd: status.spentUsd + status.reservedUsd,
          })
        : undefined;
      let held = false;
      let acted = resumed;
      let waiting = false;
      let cycleWaiting = false;
      const forceGate = idleRound;
      idleRound = "none";
      // Set again here, so a night that ends before this point keeps what the last round saw.
      approvalHolds = new Map();
      for (const m of modules) {
        const key = keyOf(m);
        if (ended.has(key) || stopped.has(key) || runsByKey.has(key)) continue;
        if (approvalWaits.has(key)) continue;
        // A dependency waits for a person: this module waits too, instead of being parked.
        const awaited = awaitedBy(m);
        if (awaited !== undefined) {
          approvalHolds.set(key, awaited);
          continue;
        }
        const states = outcomeStates.get(m.repo) ?? new Map<string, ModuleEnd>();
        const pendingDep = m.dependsOn.some(
          (dep) =>
            !states.has(dep) &&
            modules.some((o) => o.repo === m.repo && o.module === dep && !ended.has(keyOf(o))),
        );
        if (pendingDep) {
          const cyclic = onCycle(m);
          if (!(forceGate === "all" || (forceGate === "cycle" && cyclic))) {
            waiting = true;
            if (cyclic) cycleWaiting = true;
            continue;
          }
        }
        const verdict = dependencyGate(m, states);
        if (!verdict.run) {
          log("module_parked", { reason: verdict.outcome.reason }, m.repo, m.module);
          writeOutcome(dir, key, verdict.outcome, env);
          record(m, verdict.outcome);
          acted = true;
          continue;
        }
        if (soft || inflight >= parallel || faultRow !== undefined || deferredStop) continue;
        if (pace?.blocked === true) {
          held = true;
          continue;
        }
        // While the account is held only one new module starts, as the test.
        if (accountHold.isOpen && (!freshProbe || accountProbe !== undefined)) continue;
        const created = await submit(m, 1, accountHold.isOpen ? { accountProbe: true } : {});
        if (accountHold.isOpen) {
          accountProbe = key;
          accountProbeFrom = readEvents(dir).length;
          lastAccountLook = now().getTime();
          log(ACCOUNT_PROBE_KIND, { attempt: 1, waiting: 0 }, m.repo, m.module);
        }
        log(
          created === undefined ? "controller.already_submitted" : "controller.submitted",
          {},
          m.repo,
          m.module,
        );
        inflight += 1;
        acted = true;
      }
      // Modules put back by a fault stop take the places left, in plan order; with no module running
      // one always starts, so the night goes on when nothing fresh can.
      for (const { m, run } of deferred) {
        if (inflight >= parallel) break;
        log(
          "controller.resubmitted",
          { attempt: attemptOf(run) + 1, status: run.status, putBack: true },
          m.repo,
          m.module,
        );
        await submit(m, attemptOf(run) + 1, retryMeta(run));
        inflight += 1;
        acted = true;
      }

      // The hold ends at the first round that holds nothing back: the held module was submitted,
      // parked by the gate, or pacing is off now.
      if (pacedActive && !held) {
        pacedActive = false;
        log("budget_unpaced", { spentUsd: status.spentUsd, allowedUsd: pace?.allowedUsd ?? 0 });
      }
      const unended = modules.filter((m) => !ended.has(keyOf(m)));
      if (unended.length === 0) return finalize("no_work");
      if (held && pace !== undefined && !pacedActive) {
        pacedActive = true;
        const resumeAt = new Date(pace.resumeAtMs);
        log("budget_paced", {
          spentUsd: status.spentUsd,
          allowedUsd: pace.allowedUsd,
          resumeAt: resumeAt.toISOString(),
          resumeClock: clockTime(resumeAt.toISOString(), options.nightly.timezone),
        });
      }
      // Modules in progress have finished and no new one starts: nothing is left to do tonight.
      if (deferredStop && inflight === 0 && !acted) return finalize("no_work");
      if (inflight === 0 && !acted) {
        if (soft) return finalize("soft_stop");
        // A cycle parks through the gate next round, whatever pacing holds.
        if (cycleWaiting) {
          idleRound = "cycle";
          continue;
        }
        if (waiting && !held) {
          idleRound = "all";
          continue;
        }
        // A held module keeps the night open: the allowance will admit it.
        if (!waiting && !held) {
          // Nothing left but approvals: the night waits for them until the window ends, unless it is
          // compressed and not asked to wait.
          const forPeople = approvalWaits.size > 0;
          if (!forPeople) return finalize("no_work");
          if (options.compressed === true && options.waitApprovals !== true) {
            return finalize("no_work");
          }
        }
      }
      await sleep(pollMs);
    }
  }

  function failedOutcome(
    m: Pick<PlannedModule, "repo" | "module" | "carried">,
    reasonText: string,
  ): ModuleOutcome {
    return {
      repo: m.repo,
      module: m.module,
      state: "parked",
      reason: reasonText,
      carryOver: true,
      attempts: m.carried?.attempts ?? 0,
      refusals: [],
      environmentRetries: m.carried?.environmentRetries ?? 0,
      ...(m.carried?.nightsCarried === undefined ? {} : { nightsCarried: m.carried.nightsCarried }),
    };
  }
}
