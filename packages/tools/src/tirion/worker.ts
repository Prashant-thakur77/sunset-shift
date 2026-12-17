import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import {
  FileSubagentSessionStore,
  type SubagentSessionRecord,
  SubagentSupervisor,
} from "@future-agi/omega-core";
import {
  appendEvent,
  appendJsonLine,
  type Budget,
  type CheckResult,
  type CommandRunner,
  checkTirion,
  defaultDeps,
  type EnvSource,
  type JsonObject,
  type JsonValue,
  readJsonLines,
  redact,
  runCommand,
  SYSTEM_PROGRAM_PATH,
  sunsetHome,
  systemProgram,
} from "@sunset-shift/core";
import {
  invocationProblem,
  type TirionInvocation,
  tirionProfile,
  tirionSandbox,
} from "./profile.js";
import {
  parseRefusal,
  TIRION_SCHEMA_VERSION,
  TirionStreamParser,
  type TirionStreamSummary,
} from "./result.js";

export type WorkerOutcomeKind =
  "patched" | "failed" | "misconfigured" | "retry" | "cancelled" | "too_large" | "budget_refused";

export interface WorkerOutcome {
  kind: WorkerOutcomeKind;
  /** Tirion's exit code; `null` when it never ran or was killed by the supervisor. */
  exitCode: number | null;
  sessionId: string | null;
  /** Why, in plain words, after redaction. */
  evidence: string;
  /** A tool call refused under `fail-on-ask`; `refusedCommand` names it when the stream shows it. */
  refused: boolean;
  refusedCommand?: string;
  /** Every module would fail the same way: the night stops. */
  stopNight: boolean;
  /** Dollars settled with the budget ledger. */
  costUsd: number;
  /** The cost is the full reservation, because Tirion reported none. */
  costEstimated: boolean;
  /** Runs repeated after exit 75; not counted as attempts. */
  retries: number;
  /** The first run continued a session saved before a crash. */
  resumed: boolean;
}

export interface TirionTask {
  repo: string;
  module: string;
  attempt: number;
  /** Stable for this attempt across crashes: the journal and the budget reservation key. */
  key: string;
  /** The task text, passed to `--prompt` as one argument. */
  prompt: string;
  worktree: string;
  /** Tirion's own `--timeout`, in seconds. */
  timeoutS: number;
  /** Dollars reserved for the attempt. */
  maxUsd: number;
  /** Tirion's `--config-set`, which picks the model. */
  configSet?: string;
}

/** Runs git in a worktree. */
export type GitRunner = (cwd: string, args: readonly string[]) => Promise<string>;

export interface TirionWorkerContext {
  epoch: string;
  /** `runs/<epoch>`: events, the session journal and the subagent session store. */
  runDir: string;
  budget: Budget;
  /** Answers whether the night may start; see {@link vortexGate}. */
  vortex: VortexGate;
  /** Where the worker's allowed variables and the redactor's secrets come from. Default `process.env`. */
  env?: EnvSource;
  /** The `tirion` executable. Default `tirion` on `PATH`. */
  command?: string;
  git?: GitRunner;
  sleep?: (ms: number) => Promise<void>;
  /** First backoff after exit 75; doubled for each further retry. Default 30 s. */
  retryBaseMs?: number;
}

/** Retries after exit 75 (provider unreachable, safe to run again). */
export const MAX_RETRIES = 3;
export const DEFAULT_RETRY_BASE_MS = 30_000;
/** Lines of stderr kept as evidence. */
export const STDERR_TAIL_LINES = 20;

const SUPERVISOR_ID = "sunset-tirion-worker";

/** Sent instead of the whole task when a session is resumed after an interruption. */
export const RESUME_PROMPT =
  "The previous run was interrupted. Look at the current state of the worktree and finish the task you were given before.";

// git: a status listing of a large worktree stays below 16 MiB; one minute covers a cold cache.
const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Settings that keep git from running anything the agent could have written into the worktree's
 * config: no hooks and no fsmonitor command.
 */
export const GIT_SAFE_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
] as const;

/**
 * The environment of a git call: the fixed system `PATH`, `HOME` from the crew, no prompts, no
 * system config.
 */
export function gitEnv(source: EnvSource = process.env): Record<string, string> {
  const env: Record<string, string> = {
    PATH: SYSTEM_PROGRAM_PATH,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const home = source.HOME;
  if (home !== undefined && home !== "") env.HOME = home;
  return env;
}

/**
 * Throws unless `worktree` is below `SUNSET_HOME`, comparing real paths: a worktree is only reset
 * or cleaned when it is a disposable copy inside the crew's own directory.
 */
export function assertWorktreeInHome(worktree: string, env: EnvSource = process.env): void {
  let real: string;
  let home: string;
  try {
    real = realpathSync(worktree);
    home = realpathSync(sunsetHome(env));
  } catch (error) {
    throw new Error(
      `refusing to reset or clean ${worktree}: its real path cannot be resolved (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const rel = relative(home, real);
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`refusing to reset or clean ${worktree}: it is not below SUNSET_HOME`);
  }
}

/** The worktree is outside `SUNSET_HOME`: a final refusal, not a failure of the worker. */
class WorktreeRefusedError extends Error {}

export const runGit: GitRunner = (cwd, args) =>
  new Promise((resolvePromise, reject) => {
    execFile(
      systemProgram("git"),
      [...GIT_SAFE_ARGS, "-C", cwd, ...args],
      {
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: "utf8",
        env: gitEnv(),
      },
      (error, stdout) => {
        if (error)
          reject(new Error(`git ${args[0] ?? ""} failed in the worktree: ${error.message}`));
        else resolvePromise(stdout);
      },
    );
  });

// ---------------------------------------------------------------------------------------------
// Vortex gate

export interface VortexGate {
  /** The `tirion vortex status` check, run once per gate. */
  check(): Promise<CheckResult>;
}

/**
 * Runs `tirion vortex status` once, before the first task of a night, with the decision of
 * `preflight`: ready passes, "not enabled for organization" is a warning, anything else fails.
 */
export function vortexGate(
  run: CommandRunner = runCommand,
  env: EnvSource = process.env,
  timeoutMs = 20_000,
): VortexGate {
  let pending: Promise<CheckResult> | undefined;
  return {
    check() {
      pending ??= checkTirion({ ...defaultDeps(env), run, timeoutMs });
      return pending;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Session journal

export interface SessionRecord extends JsonObject {
  key: string;
  state: "starting" | "session" | "finished";
  ts: string;
}

export function sessionJournalFile(runDir: string): string {
  return join(runDir, "tirion-sessions.jsonl");
}

interface JournalState {
  started: boolean;
  finished: boolean;
  sessionId: string | null;
  baseHead: string | null;
  /** The outcome of the last `finished` record, when it holds a whole one. */
  outcome: WorkerOutcome | null;
  /** The outcome of the last `finished` record, even when a later run has started since. */
  lastFinished: WorkerOutcome | null;
  /** How many `finished` records the key holds: each one was a run with its own reservation. */
  finishedRuns: number;
  /** Micro-dollars settled by the finished runs, per session id. */
  settledMicros: Map<string, number>;
}

/** The budget key of run number `finishedRuns` of a task: a run after a crash keeps its key. */
export function reservationKey(taskKey: string, finishedRuns: number): string {
  return `${taskKey}#run${finishedRuns}`;
}

/** Outcomes after which a later call with the same key runs Tirion again. */
export const NON_FINAL_OUTCOMES: readonly WorkerOutcomeKind[] = [
  "retry",
  "cancelled",
  "budget_refused",
];

const OUTCOME_KINDS: readonly WorkerOutcomeKind[] = [
  "patched",
  "failed",
  "misconfigured",
  "too_large",
  ...NON_FINAL_OUTCOMES,
];

/** Whether a journaled outcome is the answer for its key, so the task is not run again. */
export function isFinalOutcome(outcome: WorkerOutcome): boolean {
  return !NON_FINAL_OUTCOMES.includes(outcome.kind);
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A `WorkerOutcome` read back from the journal, or `null` when the record does not hold one. */
export function parseOutcome(value: JsonValue | undefined): WorkerOutcome | null {
  if (!isObject(value)) return null;
  const { kind, exitCode, sessionId, evidence, refused, refusedCommand, stopNight } = value;
  const { costUsd, costEstimated, retries, resumed } = value;
  if (typeof kind !== "string" || !OUTCOME_KINDS.some((k) => k === kind)) return null;
  if (exitCode !== null && typeof exitCode !== "number") return null;
  if (sessionId !== null && typeof sessionId !== "string") return null;
  if (refusedCommand !== undefined && typeof refusedCommand !== "string") return null;
  if (
    typeof evidence !== "string" ||
    typeof refused !== "boolean" ||
    typeof stopNight !== "boolean" ||
    typeof costUsd !== "number" ||
    typeof costEstimated !== "boolean" ||
    typeof retries !== "number" ||
    typeof resumed !== "boolean"
  ) {
    return null;
  }
  return {
    kind: kind as WorkerOutcomeKind,
    exitCode,
    sessionId,
    evidence,
    refused,
    ...(refusedCommand === undefined ? {} : { refusedCommand }),
    stopNight,
    costUsd,
    costEstimated,
    retries,
    resumed,
  };
}

/** The outcome as a journal value, every text field redacted. */
function outcomeRecord(outcome: WorkerOutcome, env: EnvSource): JsonObject {
  return {
    kind: outcome.kind,
    exitCode: outcome.exitCode,
    sessionId: outcome.sessionId,
    evidence: redact(outcome.evidence, env),
    refused: outcome.refused,
    ...(outcome.refusedCommand === undefined
      ? {}
      : { refusedCommand: redact(outcome.refusedCommand, env) }),
    stopNight: outcome.stopNight,
    costUsd: outcome.costUsd,
    costEstimated: outcome.costEstimated,
    retries: outcome.retries,
    resumed: outcome.resumed,
  };
}

/** What the journal knows about a task key: was it started, did it finish, which session. */
export function journalState(runDir: string, key: string): JournalState {
  const state: JournalState = {
    started: false,
    finished: false,
    sessionId: null,
    baseHead: null,
    outcome: null,
    lastFinished: null,
    finishedRuns: 0,
    settledMicros: new Map(),
  };
  for (const record of readJsonLines(sessionJournalFile(runDir))) {
    if (record.key !== key) continue;
    if (record.state === "starting") {
      state.started = true;
      state.finished = false;
      state.outcome = null;
      if (typeof record.baseHead === "string" && state.baseHead === null) {
        state.baseHead = record.baseHead;
      }
    }
    if (record.state === "session" && typeof record.sessionId === "string") {
      state.sessionId = record.sessionId;
    }
    if (record.state === "finished") {
      state.finished = true;
      state.outcome = parseOutcome(record.result);
      state.lastFinished = state.outcome;
      state.finishedRuns++;
      if (typeof record.sessionId === "string" && typeof record.settledMicros === "number") {
        const earlier = state.settledMicros.get(record.sessionId) ?? 0;
        state.settledMicros.set(record.sessionId, earlier + record.settledMicros);
      }
    }
  }
  return state;
}

function journal(runDir: string, key: string, state: SessionRecord["state"], data: JsonObject) {
  appendJsonLine(sessionJournalFile(runDir), {
    ...data,
    key,
    state,
    ts: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------------------------
// One run

interface RunReport {
  exitCode: number | null;
  status: SubagentSessionRecord["status"];
  summary: TirionStreamSummary;
  stderr: string;
  error: string | undefined;
  schemaMismatch: boolean;
}

async function runOnce(
  ctx: TirionWorkerContext,
  task: TirionTask,
  invocation: TirionInvocation,
  onSession: (sessionId: string) => void,
): Promise<RunReport> {
  const env = ctx.env ?? process.env;
  const supervisor = new SubagentSupervisor({
    store: new FileSubagentSessionStore(join(ctx.runDir, "tirion-subagent-sessions.json")),
    supervisorId: SUPERVISOR_ID,
  });
  let sessionId: string | undefined;
  let schemaMismatch = false;
  const parser = new TirionStreamParser((id, version) => {
    onSession(id);
    if (version !== TIRION_SCHEMA_VERSION) {
      schemaMismatch = true;
      if (sessionId !== undefined) void supervisor.cancel(sessionId, "unsupported stream schema");
    }
  });
  try {
    await supervisor.sweepStaleSessions("the crew process that ran it is gone");
    const started = await supervisor.start({
      task: invocation.prompt,
      profile: tirionProfile(invocation, env),
      sandbox: tirionSandbox(task.worktree),
      // The task goes in `--prompt`; Tirion would add anything on stdin to it.
      stdin: "",
      traceValueFree: true,
      metadata: { repo: task.repo, module: task.module, attempt: task.attempt, key: task.key },
      onStdoutChunk: (chunk) => parser.push(chunk),
    });
    sessionId = started.id;
    if (schemaMismatch) await supervisor.cancel(started.id, "unsupported stream schema");
    const done = await supervisor.wait(started.id);
    return {
      exitCode: done.result?.exitCode ?? null,
      status: done.status,
      summary: parser.finish(),
      stderr: done.result?.stderr ?? "",
      error: done.error,
      schemaMismatch,
    };
  } finally {
    supervisor.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
// Classification

function tail(text: string, env: EnvSource): string {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return redact(lines.slice(-STDERR_TAIL_LINES).join("\n"), env);
}

interface Verdict {
  kind: WorkerOutcomeKind;
  evidence: string;
  stopNight: boolean;
  refused?: boolean;
  refusedCommand?: string;
}

async function worktreeChanged(git: GitRunner, worktree: string, baseHead: string | null) {
  const status = await git(worktree, ["status", "--porcelain", "--untracked-files=all"]);
  if (status.trim() !== "") return true;
  if (baseHead === null) return false;
  const head = (await git(worktree, ["rev-parse", "HEAD"])).trim();
  return head !== baseHead;
}

async function classify(
  report: RunReport,
  env: EnvSource,
  changed: () => Promise<boolean>,
): Promise<Verdict> {
  const { summary } = report;
  const stderr = tail(report.stderr, env);
  if (
    report.schemaMismatch ||
    (summary.schemaVersion ?? TIRION_SCHEMA_VERSION) !== TIRION_SCHEMA_VERSION
  ) {
    return {
      kind: "misconfigured",
      stopNight: true,
      evidence: `Tirion's stream has schema_version ${String(summary.schemaVersion)}; this worker reads version ${TIRION_SCHEMA_VERSION}. Install the Tirion release the worker was tested with.`,
    };
  }
  if (report.status === "timed_out") {
    return {
      kind: "too_large",
      stopNight: false,
      evidence: "Tirion outlived its own --timeout and was stopped by the supervisor",
    };
  }
  if (report.exitCode === null) {
    return {
      kind: report.status === "cancelled" ? "cancelled" : "failed",
      stopNight: false,
      evidence: redact(report.error ?? `Tirion ended ${report.status} without an exit code`, env),
    };
  }
  switch (report.exitCode) {
    case 0: {
      if (summary.sessionId === null) {
        return {
          kind: "failed",
          stopNight: false,
          evidence: "exit 0 but the output has no valid JSON stream header",
        };
      }
      if (summary.outcomeStatus !== "completed") {
        return {
          kind: "failed",
          stopNight: false,
          evidence: `exit 0 but the run outcome is ${summary.outcomeStatus ?? "missing"}`,
        };
      }
      if (!(await changed())) {
        return {
          kind: "failed",
          stopNight: false,
          evidence: "exit 0 with no change in the worktree",
        };
      }
      return { kind: "patched", stopNight: false, evidence: redact(summary.text, env) };
    }
    case 1: {
      const refusal = parseRefusal(report.stderr);
      if (refusal === null) {
        return {
          kind: "failed",
          stopNight: false,
          refused: false,
          evidence: stderr === "" ? "exit 1 with no stderr" : stderr,
        };
      }
      const command = summary.openToolCall?.command;
      return {
        kind: "failed",
        stopNight: false,
        refused: true,
        evidence: redact(
          `refused under fail-on-ask: tool ${refusal.tool}; reason: ${refusal.reason}${
            command === undefined ? "" : `; command: ${command}`
          }`,
          env,
        ),
        ...(command === undefined ? {} : { refusedCommand: redact(command, env) }),
      };
    }
    case 2:
    case 3:
      return {
        kind: "misconfigured",
        stopNight: true,
        evidence:
          `exit ${report.exitCode}: ${report.exitCode === 2 ? "usage error" : "not found"}; every module would fail the same way. ${stderr}`.trim(),
      };
    case 75:
      return {
        kind: "retry",
        stopNight: false,
        evidence: `provider unreachable: ${stderr}`.trim(),
      };
    case 130:
      return {
        kind: "cancelled",
        stopNight: false,
        evidence: `exit 130 (SIGINT). ${stderr}`.trim(),
      };
    case 143:
      return {
        kind: "too_large",
        stopNight: false,
        evidence:
          `exit 143: timeout or SIGTERM; the task is too large for one run. ${stderr}`.trim(),
      };
    default:
      return {
        kind: "failed",
        stopNight: false,
        evidence: `exit ${report.exitCode}. ${stderr}`.trim(),
      };
  }
}

// ---------------------------------------------------------------------------------------------
// The worker

/**
 * Runs one task through Tirion and maps its exit to an outcome. Every step and failure emits a
 * `CrewEvent`. The session id is journaled as soon as Tirion prints it, so a run killed after that
 * resumes the session; a run killed before it starts again in a clean worktree.
 */
export async function runTirion(
  ctx: TirionWorkerContext,
  task: TirionTask,
): Promise<WorkerOutcome> {
  const env = ctx.env ?? process.env;
  const git = ctx.git ?? runGit;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const emit = (kind: string, data: JsonObject = {}) =>
    appendEvent(
      ctx.runDir,
      {
        ts: new Date().toISOString(),
        epoch: ctx.epoch,
        agent: "migrator",
        kind: `tirion.${kind}`,
        repo: task.repo,
        module: task.module,
        attempt: task.attempt,
        data: { key: task.key, ...data },
      },
      env,
    );
  const outcome = (verdict: Verdict, extra: Partial<WorkerOutcome> = {}): WorkerOutcome => ({
    kind: verdict.kind,
    exitCode: null,
    sessionId: null,
    evidence: verdict.evidence,
    refused: verdict.refused === true,
    ...(verdict.refusedCommand === undefined ? {} : { refusedCommand: verdict.refusedCommand }),
    stopNight: verdict.stopNight,
    costUsd: 0,
    costEstimated: false,
    retries: 0,
    resumed: false,
    ...extra,
  });
  const finish = (result: WorkerOutcome): WorkerOutcome => {
    emit("finished", {
      outcome: result.kind,
      exitCode: result.exitCode,
      sessionId: result.sessionId,
      evidence: result.evidence,
      refused: result.refused,
      stopNight: result.stopNight,
      costUsd: result.costUsd,
      costEstimated: result.costEstimated,
      retries: result.retries,
      resumed: result.resumed,
    });
    return result;
  };

  emit("received", { worktree: task.worktree, timeoutS: task.timeoutS });

  const previous = journalState(ctx.runDir, task.key);
  if (previous.finished && previous.outcome !== null && isFinalOutcome(previous.outcome)) {
    // The task finished before a crash took the caller: answer from the journal, and settle in
    // case the crash came between the `finished` line and the settlement. Settling is idempotent.
    const stored = previous.outcome;
    emit("reused", { outcome: stored.kind, sessionId: stored.sessionId });
    const storedKey = reservationKey(task.key, Math.max(0, previous.finishedRuns - 1));
    await settleUsd(ctx, storedKey, stored.costUsd, stored.costEstimated, stored.sessionId, emit);
    return finish(stored);
  }

  if (previous.lastFinished !== null && previous.finishedRuns > 0) {
    // The last finished run may have crashed between its `finished` line and its settlement: settle
    // its reservation from the record before a new one is reserved. Settling twice is harmless.
    const last = previous.lastFinished;
    const lastKey = reservationKey(task.key, previous.finishedRuns - 1);
    emit("settling_previous", { reservation: lastKey, outcome: last.kind });
    await settleUsd(ctx, lastKey, last.costUsd, last.costEstimated, last.sessionId, emit);
  }

  const base: TirionInvocation = {
    prompt: task.prompt,
    worktree: task.worktree,
    timeoutS: task.timeoutS,
    ...(task.configSet === undefined ? {} : { configSet: task.configSet }),
    ...(ctx.command === undefined ? {} : { command: ctx.command }),
  };
  const problem = invocationProblem(base);
  if (problem !== undefined) {
    return finish(outcome({ kind: "misconfigured", stopNight: false, evidence: problem }));
  }

  const vortex = await ctx.vortex.check();
  emit("vortex_checked", { status: vortex.status, message: vortex.message });
  if (vortex.status === "fail") {
    return finish(
      outcome({
        kind: "misconfigured",
        stopNight: true,
        evidence: `the night does not start: ${vortex.message}`,
      }),
    );
  }

  // Every run has its own reservation: an earlier run's is settled, and settling twice is ignored.
  const runKey = reservationKey(task.key, previous.finishedRuns);
  const reservation = await ctx.budget.reserve(
    runKey,
    { repo: task.repo, module: task.module },
    task.maxUsd,
  );
  if ("refused" in reservation) {
    return finish(
      outcome({
        kind: "budget_refused",
        stopNight: false,
        evidence: `budget refused: ${reservation.refused}`,
      }),
    );
  }
  emit("reserved", { maxUsd: reservation.maxUsd });

  // Cost of this run alone (scopes other than `session`), and the largest whole-session cost seen.
  let micros = 0;
  let sessionMicros = 0;
  let priced = true;
  let sessionId: string | null = null;
  let retries = 0;
  let resumed = false;
  // Whether Tirion was launched in this run; a resumed session was launched by an earlier one.
  let launched = false;
  try {
    let resumeId: string | undefined;
    // The prompt of the next run: the whole task, or after an interruption a short reminder.
    let prompt = task.prompt;
    if (previous.started && previous.sessionId !== null) {
      // Killed after Tirion named its session, or ended with an outcome that is not final.
      resumeId = previous.sessionId;
      sessionId = previous.sessionId;
      resumed = true;
      launched = true;
      prompt = RESUME_PROMPT;
      emit("resuming", { sessionId: resumeId, after: previous.outcome?.kind ?? "crash" });
    } else if (previous.started) {
      // Killed before Tirion named its session: whatever it wrote is unknown; start clean.
      try {
        assertWorktreeInHome(task.worktree, env);
      } catch (error) {
        const refusal = redact(error instanceof Error ? error.message : String(error), env);
        emit("worktree_refused", { message: refusal });
        throw new WorktreeRefusedError(refusal);
      }
      await git(task.worktree, ["reset", "--hard", "HEAD"]);
      await git(task.worktree, ["clean", "-ffdx"]);
      emit("worktree_cleaned", { reason: "a previous run ended before reporting its session" });
    }
    const baseHead = previous.baseHead ?? (await git(task.worktree, ["rev-parse", "HEAD"])).trim();
    journal(ctx.runDir, task.key, "starting", { baseHead, worktree: task.worktree });

    for (;;) {
      const invocation: TirionInvocation = {
        ...base,
        prompt,
        ...(resumeId === undefined ? {} : { resumeSessionId: resumeId }),
      };
      // From here Tirion may spend money: an error after this point is charged as an estimate.
      launched = true;
      emit("started", { resume: resumeId ?? null, retry: retries });
      const report = await runOnce(ctx, task, invocation, (id) => {
        sessionId = id;
        journal(ctx.runDir, task.key, "session", { sessionId: id });
        emit("session", { sessionId: id });
      });
      const cost = report.summary.cost?.estimatedUsdMicros ?? null;
      if (cost === null) priced = false;
      else if (report.summary.cost?.scope === "session")
        sessionMicros = Math.max(sessionMicros, cost);
      else micros += cost;
      const verdict = await classify(report, env, () =>
        worktreeChanged(git, task.worktree, baseHead),
      );
      emit("exited", { exitCode: report.exitCode, status: report.status, outcome: verdict.kind });
      if (verdict.kind === "retry" && retries < MAX_RETRIES) {
        const waitMs = (ctx.retryBaseMs ?? DEFAULT_RETRY_BASE_MS) * 2 ** retries;
        retries++;
        emit("retry", { retry: retries, waitMs, evidence: verdict.evidence });
        await sleep(waitMs);
        resumeId = sessionId ?? resumeId;
        continue;
      }
      // Without a reported cost the whole reservation is spent, marked as an estimate.
      const costEstimated = !priced;
      // A resumed session reports the cost of the whole session: settle only what finished runs
      // of it have not settled, never below zero.
      const earlier = sessionId === null ? 0 : (previous.settledMicros.get(sessionId) ?? 0);
      const costUsd = costEstimated
        ? task.maxUsd
        : (micros + Math.max(0, sessionMicros - earlier)) / 1_000_000;
      const result = outcome(verdict, {
        exitCode: report.exitCode,
        sessionId,
        retries,
        resumed,
        costUsd,
        costEstimated,
      });
      // The whole outcome is journaled before settling, so a crash after this line is answered
      // from the journal instead of running and paying for the task again.
      journal(ctx.runDir, task.key, "finished", {
        sessionId,
        outcome: verdict.kind,
        settledMicros: Math.round(costUsd * 1_000_000),
        result: outcomeRecord(result, env),
      });
      await settleUsd(ctx, runKey, costUsd, costEstimated, sessionId, emit);
      return finish(result);
    }
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : String(error), env);
    emit("error", { message });
    if (error instanceof WorktreeRefusedError) {
      // Refused for good: nothing ran, nothing is charged, and a later call returns this again.
      const refused = outcome(
        { kind: "misconfigured", stopNight: false, evidence: `worker error: ${message}` },
        { sessionId, resumed },
      );
      journal(ctx.runDir, task.key, "finished", {
        sessionId,
        outcome: refused.kind,
        settledMicros: 0,
        result: outcomeRecord(refused, env),
      });
      await settleUsd(ctx, runKey, 0, false, sessionId, emit);
      return finish(refused);
    }
    // After a launch the cost of an interrupted worker is unknown: the whole reservation, as an
    // estimate. Before a launch nothing was spent: settle 0.
    const charged = launched ? task.maxUsd : 0;
    const failed = outcome(
      { kind: "failed", stopNight: false, evidence: `worker error: ${message}` },
      { sessionId, retries, resumed, costUsd: charged, costEstimated: launched },
    );
    // The run count advances so the next run has its own reservation key, but the record is not
    // final: a later call runs the task again.
    journal(ctx.runDir, task.key, "finished", {
      sessionId,
      outcome: "retry",
      settledMicros: Math.round(charged * 1_000_000),
      result: outcomeRecord({ ...failed, kind: "retry" }, env),
    });
    await settleUsd(ctx, runKey, charged, launched, sessionId, emit);
    return finish(failed);
  }
}

async function settleUsd(
  ctx: TirionWorkerContext,
  budgetKey: string,
  usd: number,
  estimated: boolean,
  sessionId: string | null,
  emit: (kind: string, data?: JsonObject) => void,
): Promise<void> {
  try {
    await ctx.budget.settle(budgetKey, usd, {
      source: "tirion",
      sessionId,
      estimated,
      usdMicros: Math.round(usd * 1_000_000),
    });
    emit("settled", { usd, estimated });
  } catch (error) {
    emit("settle_failed", { message: error instanceof Error ? error.message : String(error) });
  }
}
