import type { Dirent } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { FileSubagentSessionStore, type SubagentSessionRecord } from "@future-agi/omega-core";
import {
  type AccountRefusal,
  appendEvent,
  appendJsonLine,
  assertWorktreeInHome,
  type Budget,
  type CommandRunner,
  checkTirion,
  defaultDeps,
  type EnvSource,
  ensureStoreKey,
  isAccountRefusalCause,
  type JsonObject,
  type JsonValue,
  readJsonLines,
  redact,
  runCommand,
  sunsetHome,
  type TirionCheckResult,
} from "@sunset-shift/core";
import { createGitRunner } from "../git/run.js";
import { holdWorktree } from "../git/worktree.js";
import {
  invocationProblem,
  type TirionInvocation,
  taskTooLarge,
  tirionProfile,
  tirionSandbox,
} from "./profile.js";
import {
  accountRefusalKind,
  isCostCapStop,
  parseRefusal,
  streamBrokenAttempts,
  TIRION_SCHEMA_VERSION,
  TirionStreamParser,
  type TirionStreamSummary,
  tirionOwnWords,
} from "./result.js";
import { clearScratch, ensureScratchDir } from "./scratch.js";
import { acquireSupervisor } from "./supervisor-pool.js";

export type WorkerOutcomeKind =
  | "patched"
  | "failed"
  | "misconfigured"
  | "retry"
  | "cancelled"
  | "too_large"
  | "budget_refused"
  /** Tirion stopped at the session cost cap, the run's reservation. */
  | "cost_cap";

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
  /** Tirion's session usage of this call, in tokens; absent when no run reported it. */
  inputTokens?: number;
  outputTokens?: number;
  /** Runs repeated after exit 75; not counted as attempts. */
  retries: number;
  /** The first run continued a session saved before a crash. */
  resumed: boolean;
  /**
   * The Omega subagent session of the last run, in {@link subagentSessionFile}; absent when no run
   * started. `omega delegated-work from-subagent` reads it.
   */
  subagentSessionId?: string;
  /**
   * The provider refused the account (task 104), with kind `retry`: no credit, a key that does not
   * work, or the provider overloaded after the worker's own retries. Not the module's fault.
   */
  accountRefused?: AccountRefusal;
  /**
   * The run ended because the provider stream broke and Tirion's reconnects were spent (kind `failed`).
   * Read from Tirion's own error text, never from the model's words. `sessionId` names the session to
   * resume. Not the module's failure.
   */
  streamBroken?: boolean;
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
  /** A hooks document for this launch (`--hooks-config`), such as the frozen-path guard. */
  hooksConfig?: string;
  /**
   * Continue this earlier Tirion session with `prompt` as the next message, in a run of its own
   * (own key, own reservation). `spentUsd` is what the session has cost so far under other keys.
   * Ignored when this key already has a journal: a restart resumes from the journal.
   */
  resumeSession?: { id: string; spentUsd: number };
}

/** Runs git in a worktree. */
export type WorkerGit = (cwd: string, args: readonly string[]) => Promise<string>;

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
  git?: WorkerGit;
  sleep?: (ms: number) => Promise<void>;
  /** First backoff after exit 75; doubled for each further retry. Default 30 s. */
  retryBaseMs?: number;
}

/** Retries after exit 75 (provider unreachable, safe to run again). */
export const MAX_RETRIES = 3;
export const DEFAULT_RETRY_BASE_MS = 30_000;
/** Lines of stderr kept as evidence. */
export const STDERR_TAIL_LINES = 20;

/** Sent instead of the whole task when a session is resumed after an interruption. */
export const RESUME_PROMPT =
  "The previous run was interrupted. Look at the current state of the worktree and finish the task you were given before.";

/** The worktree is outside `SUNSET_HOME`: a final refusal, not a failure of the worker. */
class WorktreeRefusedError extends Error {}

// The shared runner: 60 s and 16 MiB per call, the settings of `git/run.ts`.
const sharedGit = createGitRunner();

export const runGit: WorkerGit = async (cwd, args) => (await sharedGit({ cwd, args })).stdout;

// ---------------------------------------------------------------------------------------------
// Vortex gate

/** Emits a worker event of the caller that started a round of the gate. */
export type VortexEmit = (kind: string, data: JsonObject) => void;

export interface VortexGate {
  /**
   * The `tirion vortex status` check. A `pass` or `warn` is kept for the night; a `fail` is not, so
   * the next caller asks again. `emit` hears the second and later tries of a round it started.
   */
  check(emit?: VortexEmit): Promise<TirionCheckResult>;
}

/** Tries of one round when the check could not be asked. */
export const VORTEX_TRIES = 3;
/** The wait before the second and the third try. */
export const VORTEX_WAITS_MS: readonly number[] = [5_000, 20_000];

export interface VortexGateOptions {
  /** Default {@link VORTEX_TRIES}. */
  tries?: number;
  /** The wait before try 2, 3, ...; the last one repeats. Default {@link VORTEX_WAITS_MS}. */
  waitsMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `tirion vortex status` before the first task of a night, with the decision of `preflight`:
 * ready passes, "not enabled for organization" is a warning, anything else fails. Only a `pass` or a
 * `warn` is kept. A check that could not be asked is tried again, up to `tries` times; an answer about
 * the settings is not. Callers that ask while a round runs share it. A `fail` goes to the callers of
 * its round and is dropped, so the next module asks again.
 */
export function vortexGate(
  run: CommandRunner = runCommand,
  env: EnvSource = process.env,
  timeoutMs = 20_000,
  options: VortexGateOptions = {},
): VortexGate {
  const tries = options.tries ?? VORTEX_TRIES;
  const waits = options.waitsMs ?? VORTEX_WAITS_MS;
  const sleep = options.sleep ?? realSleep;
  let kept: TirionCheckResult | undefined;
  let round: Promise<TirionCheckResult> | undefined;

  const ask = async (): Promise<TirionCheckResult> => {
    try {
      return await checkTirion({ ...defaultDeps(env), run, timeoutMs });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        name: "tirion",
        status: "fail",
        cause: "unreachable",
        message: `tirion vortex status could not be run: ${redact(message, env).slice(0, 200)}`,
      };
    }
  };

  const askRound = async (emit: VortexEmit | undefined): Promise<TirionCheckResult> => {
    let result = await ask();
    for (let next = 2; next <= tries && isUnreachable(result); next++) {
      const waitMs = waits[Math.min(next - 2, waits.length - 1)] ?? 0;
      emit?.("vortex_retry", { try: next, tries, waitMs, message: result.message });
      await sleep(waitMs);
      result = await ask();
    }
    if (result.status !== "fail") kept = result;
    return result;
  };

  return {
    check(emit) {
      if (kept !== undefined) return Promise.resolve(kept);
      round ??= askRound(emit).finally(() => {
        round = undefined;
      });
      return round;
    },
  };
}

/** A failed check that could not be asked, as opposed to an answer about the settings. */
export function isUnreachable(result: TirionCheckResult): boolean {
  return result.status === "fail" && result.cause === "unreachable";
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
  /**
   * The `HEAD` the first `starting` record saw: `undefined` when none recorded it (an old journal or
   * a first run), `null` when it was unborn (no commit yet), otherwise the commit.
   */
  baseHead: string | null | undefined;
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
  "cost_cap",
  ...NON_FINAL_OUTCOMES,
];

/** Whether a journaled outcome is the answer for its key, so the task is not run again. */
export function isFinalOutcome(outcome: WorkerOutcome): boolean {
  // A broken provider stream is not an answer: the same key runs (or resumes) again later.
  return !NON_FINAL_OUTCOMES.includes(outcome.kind) && outcome.streamBroken !== true;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A `WorkerOutcome` read back from the journal, or `null` when the record does not hold one. */
export function parseOutcome(value: JsonValue | undefined): WorkerOutcome | null {
  if (!isObject(value)) return null;
  const { kind, exitCode, sessionId, evidence, refused, refusedCommand, stopNight } = value;
  const { costUsd, costEstimated, retries, resumed, subagentSessionId } = value;
  const { inputTokens, outputTokens, accountRefused, streamBroken } = value;
  if (streamBroken !== undefined && typeof streamBroken !== "boolean") return null;
  let account: AccountRefusal | undefined;
  if (accountRefused !== undefined) {
    if (!isObject(accountRefused)) return null;
    const { cause, detail } = accountRefused;
    if (!isAccountRefusalCause(cause) || typeof detail !== "string") return null;
    account = { cause, detail };
  }
  if (inputTokens !== undefined && typeof inputTokens !== "number") return null;
  if (outputTokens !== undefined && typeof outputTokens !== "number") return null;
  if (typeof kind !== "string" || !OUTCOME_KINDS.some((k) => k === kind)) return null;
  if (exitCode !== null && typeof exitCode !== "number") return null;
  if (sessionId !== null && typeof sessionId !== "string") return null;
  if (refusedCommand !== undefined && typeof refusedCommand !== "string") return null;
  if (subagentSessionId !== undefined && typeof subagentSessionId !== "string") return null;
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
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    retries,
    resumed,
    ...(subagentSessionId === undefined ? {} : { subagentSessionId }),
    ...(account === undefined ? {} : { accountRefused: account }),
    ...(streamBroken === true ? { streamBroken: true } : {}),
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
    ...(outcome.inputTokens === undefined ? {} : { inputTokens: outcome.inputTokens }),
    ...(outcome.outputTokens === undefined ? {} : { outputTokens: outcome.outputTokens }),
    retries: outcome.retries,
    resumed: outcome.resumed,
    ...(outcome.subagentSessionId === undefined
      ? {}
      : { subagentSessionId: outcome.subagentSessionId }),
    ...(outcome.accountRefused === undefined
      ? {}
      : {
          accountRefused: {
            cause: outcome.accountRefused.cause,
            detail: redact(outcome.accountRefused.detail, env),
          },
        }),
    ...(outcome.streamBroken === true ? { streamBroken: true } : {}),
  };
}

/**
 * The id of the Tirion session of `key` that `runTirion` can still resume, or `null`: the run was
 * started, Tirion named its session, and no final outcome was journaled. A caller that rebuilds a
 * worktree decides from this whether the worktree holds work to keep.
 */
export function resumableSession(runDir: string, key: string): string | null {
  const state = journalState(runDir, key);
  if (!state.started || state.sessionId === null) return null;
  if (state.finished && state.outcome !== null && isFinalOutcome(state.outcome)) return null;
  return state.sessionId;
}

/** What the journal knows about a task key: was it started, did it finish, which session. */
export function journalState(runDir: string, key: string): JournalState {
  const state: JournalState = {
    started: false,
    finished: false,
    sessionId: null,
    baseHead: undefined,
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
      // The first recorded value wins, also a recorded unborn `HEAD` (`null`).
      if (
        state.baseHead === undefined &&
        (typeof record.baseHead === "string" || record.baseHead === null)
      ) {
        state.baseHead = record.baseHead;
      }
      if (typeof record.priorSessionId === "string" && typeof record.priorMicros === "number") {
        const earlier = state.settledMicros.get(record.priorSessionId) ?? 0;
        state.settledMicros.set(record.priorSessionId, earlier + record.priorMicros);
      }
    }
    if (record.state === "session" && typeof record.sessionId === "string") {
      state.sessionId = record.sessionId;
    }
    // A session the provider refused before it did anything is not resumed (task 104).
    if (record.state === "session" && record.sessionId === null) state.sessionId = null;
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
  subagentSessionId: string | undefined;
}

/** The `FileSubagentSessionStore` every Tirion run of a night writes its session to. */
export function subagentSessionFile(runDir: string): string {
  return join(runDir, "tirion-subagent-sessions.json");
}

/**
 * Opens the session store of `runDir`. The store key is set first, in `process.env` where Omega reads
 * it, so the store is never written with another key than the one the process keeps. The entry points
 * set it already; this is the second guard.
 */
export function openSubagentSessionStore(runDir: string): FileSubagentSessionStore {
  ensureStoreKey();
  return new FileSubagentSessionStore(subagentSessionFile(runDir));
}

const EPOCH_FOLDER = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True when the store file `file` holds `sessionId`. `get` of `FileSubagentSessionStore` goes through
 * the store's file lock (a `<file>.lock` folder and a `mkdir` of the parent), so this is only called
 * for the current run's own store or for a private copy, never for an older night's file.
 */
async function storeHolds(file: string, sessionId: string): Promise<boolean> {
  try {
    const info = await lstat(file);
    if (!info.isFile()) return false;
    ensureStoreKey();
    return (await new FileSubagentSessionStore(file).get(sessionId)) !== undefined;
  } catch {
    // Missing, damaged or written with another key: this store cannot answer, so it is skipped.
    return false;
  }
}

/** The marker Omega leaves beside an encrypted store (`<file>.encrypted`; not exported by Omega). */
function storeEncryptedMarkerPath(file: string): string {
  return `${file}.encrypted`;
}

/** Root of the private copies, below `SUNSET_HOME`. */
function copiesRoot(): string {
  return join(sunsetHome(), "session-copies");
}

/**
 * Copies the store file `src` (and the `.encrypted` marker beside it when there is one: a plain file
 * is refused without it while the marker is there, and the encrypted content is bound to its store
 * kind, not to its path) into a new private folder (0700, files 0600). Only reads `src`. Returns the
 * copy and its folder, or undefined when `src` is not a plain file or cannot be copied (the folder is
 * removed then).
 */
async function copyStore(src: string): Promise<{ file: string; dir: string } | undefined> {
  let dir: string | undefined;
  try {
    const info = await lstat(src);
    if (!info.isFile()) return undefined;
    const bytes = await readFile(src);
    let marker: Buffer | undefined;
    try {
      marker = await readFile(storeEncryptedMarkerPath(src));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Anything else at the marker's path still counts as a marker to Omega.
      if (code !== "ENOENT" && code !== "ENOTDIR") marker = Buffer.alloc(0);
    }
    await mkdir(copiesRoot(), { recursive: true, mode: 0o700 });
    dir = await mkdtemp(join(copiesRoot(), "s-"));
    await chmod(dir, 0o700);
    const file = join(dir, "tirion-subagent-sessions.json");
    await writeFile(file, bytes, { mode: 0o600, flag: "wx" });
    if (marker !== undefined) {
      await writeFile(storeEncryptedMarkerPath(file), marker, { mode: 0o600, flag: "wx" });
    }
    return { file, dir };
  } catch {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    return undefined;
  }
}

/** The store that holds a session: `release` removes a private copy and does nothing otherwise. */
export interface FoundSessionFile {
  file: string;
  epoch?: string;
  release(): Promise<void>;
}

/**
 * Finds the store that holds `sessionId`: the one of `runDir` first (used in place), then those of the
 * epoch folders beside it that are earlier nights (names `YYYY-MM-DD` that sort before the folder name
 * of `runDir`, newest first; when that name is no ISO date no other folder is searched). A carried
 * module's worker session was written by the night that made its patch. An older night's file is never
 * opened by Omega's store (that takes a lock and makes folders): it is copied into a private folder
 * below `SUNSET_HOME`, and the copy is searched and returned. Copies that do not hold the session
 * are removed at once; `release` removes the one returned. Symlinks are not followed.
 */
export async function findSubagentSessionFile(
  runDir: string,
  sessionId: string,
): Promise<FoundSessionFile | undefined> {
  const own = subagentSessionFile(runDir);
  if (await storeHolds(own, sessionId)) return { file: own, release: async () => undefined };
  const current = basename(runDir);
  if (!EPOCH_FOLDER.test(current)) return undefined;
  let entries: Dirent[];
  try {
    entries = await readdir(dirname(runDir), { withFileTypes: true });
  } catch {
    return undefined;
  }
  const epochs = entries
    .filter((e) => e.isDirectory() && EPOCH_FOLDER.test(e.name) && e.name < current)
    .map((e) => e.name)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  for (const epoch of epochs) {
    const copy = await copyStore(subagentSessionFile(join(dirname(runDir), epoch)));
    if (copy === undefined) continue;
    const { dir, file } = copy;
    if (await storeHolds(file, sessionId)) {
      return {
        file,
        epoch,
        release: async () => {
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        },
      };
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return undefined;
}

async function runOnce(
  ctx: TirionWorkerContext,
  task: TirionTask,
  invocation: TirionInvocation,
  onSession: (sessionId: string) => void,
  onSwept: (count: number, supervisorId: string) => void,
): Promise<RunReport> {
  const env = ctx.env ?? process.env;
  // One supervisor per session file in the process, shared by concurrent modules and swept once when
  // it is made; Omega refuses a second supervisor with the same id while one is active.
  const lease = await acquireSupervisor(subagentSessionFile(ctx.runDir), {
    openStore: () => openSubagentSessionStore(ctx.runDir),
    onSwept: (count, supervisorId) => onSwept(count, supervisorId),
  });
  const { supervisor } = lease;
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
      subagentSessionId: started.id,
    };
  } finally {
    lease.release();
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
  accountRefused?: AccountRefusal;
  streamBroken?: boolean;
}

/** The first line of Tirion's own words, redacted, without a request id: no key, no request id. */
export function accountDetail(words: string, env: EnvSource): string {
  const first = words.split("\n").find((line) => line.trim() !== "") ?? "";
  const cut = first.indexOf("(request_id");
  const plain = (cut < 0 ? first : first.slice(0, cut)).trim();
  return redact(plain, env).slice(0, 300);
}

/**
 * The commit `HEAD` names, or `null` for an unborn `HEAD`: a repository made with `git init` and no
 * commit (the codemod's `ensureOwnGitRoot`). Any other failure of `rev-parse` is thrown. A worktree
 * on a detached `HEAD` always has a commit.
 */
export async function headCommit(git: WorkerGit, worktree: string): Promise<string | null> {
  try {
    return (await git(worktree, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  } catch (error) {
    let branch: string;
    try {
      branch = (await git(worktree, ["symbolic-ref", "--quiet", "HEAD"])).trim();
    } catch {
      throw error;
    }
    if (!branch.startsWith("refs/heads/")) throw error;
    // `for-each-ref` names nothing, with success, for a branch that has no commit yet.
    const found = await git(worktree, ["for-each-ref", "--format=%(objectname)", branch]);
    if (found.trim() === "") return null;
    throw error;
  }
}

async function worktreeChanged(git: WorkerGit, worktree: string, baseHead: string | null) {
  const status = await git(worktree, ["status", "--porcelain", "--untracked-files=all"]);
  if (status.trim() !== "") return true;
  // Started on an unborn `HEAD`: any commit since then is a change; still unborn, the status decides.
  if (baseHead === null) return (await headCommit(git, worktree)) !== null;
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
  // A cap stop is a failed run: a run that exited 0 with a patch is a success, whatever its stderr says.
  if (report.exitCode !== 0 && isCostCapStop(summary, report.stderr)) {
    return {
      kind: "cost_cap",
      stopNight: false,
      evidence: `Tirion stopped at the session cost cap of this run (cost_cap). ${stderr}`.trim(),
    };
  }
  if (report.exitCode === null) {
    return {
      kind: report.status === "cancelled" ? "cancelled" : "failed",
      stopNight: false,
      evidence: redact(report.error ?? `Tirion ended ${report.status} without an exit code`, env),
    };
  }
  // A broken provider stream (task 123): Tirion's own error text, with a session to resume.
  if (report.exitCode !== 0 && parseRefusal(report.stderr) === null) {
    const reconnects = streamBrokenAttempts(summary, report.stderr);
    if (reconnects !== null) {
      return {
        kind: "failed",
        stopNight: false,
        refused: false,
        streamBroken: true,
        evidence: `provider stream broken: gave up after ${reconnects} reconnect attempts`,
      };
    }
  }
  // The provider refused the account (task 104). A permission refusal is never one.
  if (report.exitCode !== 0 && parseRefusal(report.stderr) === null) {
    const cause = accountRefusalKind(summary, report.stderr);
    if (cause !== null) {
      const detail = accountDetail(tirionOwnWords(summary, report.stderr), env);
      return {
        kind: "retry",
        stopNight: false,
        evidence: `the provider refused the account (${cause}): ${detail}`,
        accountRefused: { cause, detail },
      };
    }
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
  // No worktree is removed or made again while a session of this process works in it.
  const release = holdWorktree(task.worktree);
  try {
    return await runHeld(ctx, task);
  } finally {
    release();
  }
}

async function runHeld(ctx: TirionWorkerContext, task: TirionTask): Promise<WorkerOutcome> {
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
    ...(verdict.accountRefused === undefined ? {} : { accountRefused: verdict.accountRefused }),
    ...(verdict.streamBroken === true ? { streamBroken: true } : {}),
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
      ...(result.inputTokens === undefined ? {} : { inputTokens: result.inputTokens }),
      ...(result.outputTokens === undefined ? {} : { outputTokens: result.outputTokens }),
      retries: result.retries,
      resumed: result.resumed,
      ...(result.accountRefused === undefined
        ? {}
        : { accountRefused: result.accountRefused.cause }),
      ...(result.streamBroken === true ? { streamBroken: true } : {}),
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
    ...(task.hooksConfig === undefined ? {} : { hooksConfig: task.hooksConfig }),
    ...(ctx.command === undefined ? {} : { command: ctx.command }),
  };
  const problem = invocationProblem(base);
  if (problem !== undefined && taskTooLarge(base.prompt) !== undefined) {
    // The task text comes from the module (its evidence and repository text): its own problem,
    // never a fault of the machine or of the settings. Nothing ran and nothing is charged.
    emit("task_too_large", { message: problem });
    return finish(outcome({ kind: "too_large", stopNight: false, evidence: problem }));
  }
  if (problem !== undefined) {
    return finish(outcome({ kind: "misconfigured", stopNight: false, evidence: problem }));
  }

  const vortex = await ctx.vortex.check(emit);
  emit("vortex_checked", {
    status: vortex.status,
    message: vortex.message,
    ...(vortex.cause === undefined ? {} : { cause: vortex.cause }),
    ...(vortex.reason === undefined ? {} : { reason: vortex.reason }),
  });
  if (isUnreachable(vortex)) {
    // A fault of the machine or the network, not of the settings: the same outcome as a worker that
    // failed before a session, so the crew runs the module again under its environment limit.
    return finish(
      outcome({
        kind: "retry",
        stopNight: false,
        evidence: `worker error: Vortex could not be asked: ${vortex.message}`,
      }),
    );
  }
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
  // Tokens like the cost: the largest whole-session count seen, plus the runs of other scopes.
  let sessionIn = 0;
  let sessionOut = 0;
  let otherIn = 0;
  let otherOut = 0;
  let tokensKnown = false;
  const tokenUsage = (): { inputTokens?: number; outputTokens?: number } =>
    tokensKnown ? { inputTokens: otherIn + sessionIn, outputTokens: otherOut + sessionOut } : {};
  let priced = true;
  let sessionId: string | null = null;
  let retries = 0;
  let resumed = false;
  // Whether Tirion was launched in this run; a resumed session was launched by an earlier one.
  let launched = false;
  // What this call has spent and not yet settled under its own reservation key: the cost of its runs,
  // or the whole reservation when a run reported no cost. A resumed session reports the cost of the
  // whole session, so what finished runs of it settled earlier is taken off, never below zero.
  /** Removes the worktree's scratch folder (see `clearScratch`); true when it was removed. */
  const removeScratch = async (baseHead: string | null): Promise<boolean> => {
    const result = await clearScratch(git, task.worktree, baseHead, env);
    if (result.status === "removed") emit("scratch_removed", { link: result.link });
    else if (result.status === "tracked") emit("scratch_kept", { reason: "tracked at the base" });
    else if (result.status === "failed") {
      emit("scratch_remove_failed", { message: redact(result.message, env) });
    }
    return result.status === "removed";
  };
  const callUsd = (): number => {
    if (!priced) return task.maxUsd;
    const earlier = sessionId === null ? 0 : (previous.settledMicros.get(sessionId) ?? 0);
    return (micros + Math.max(0, sessionMicros - earlier)) / 1_000_000;
  };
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
    } else if (task.resumeSession !== undefined) {
      // A continuation of a session another key started: the task's prompt is the next message.
      resumeId = task.resumeSession.id;
      sessionId = resumeId;
      resumed = true;
      launched = true;
      previous.settledMicros.set(resumeId, Math.round(task.resumeSession.spentUsd * 1_000_000));
      journal(ctx.runDir, task.key, "session", { sessionId: resumeId });
      emit("resuming", { sessionId: resumeId, after: "continuation" });
    } else if (previous.started && previous.lastFinished?.accountRefused === undefined) {
      // Killed before Tirion named its session: whatever it wrote is unknown; start clean.
      try {
        assertWorktreeInHome(task.worktree, env);
      } catch (error) {
        const refusal = redact(error instanceof Error ? error.message : String(error), env);
        emit("worktree_refused", { message: refusal });
        throw new WorktreeRefusedError(refusal);
      }
      // `reset --hard HEAD` fails in a repository without any commit (an unborn `HEAD`): there it is
      // skipped and `clean` still removes what the killed run wrote. Any other git failure is thrown.
      const head = await headCommit(git, task.worktree);
      if (head !== null) await git(task.worktree, ["reset", "--hard", "HEAD"]);
      await git(task.worktree, ["clean", "-ffdx"]);
      emit("worktree_cleaned", {
        reason: "a previous run ended before reporting its session",
        reset: head !== null,
      });
    }
    // `HEAD` is read only when no earlier run recorded it; a recorded `null` (unborn) stays the base.
    const baseHead =
      previous.baseHead === undefined ? await headCommit(git, task.worktree) : previous.baseHead;
    if (baseHead === null) emit("worktree_unborn", { reason: "HEAD has no commit yet" });
    let scratchCleared = false;
    journal(ctx.runDir, task.key, "starting", {
      baseHead,
      worktree: task.worktree,
      ...(task.resumeSession !== undefined && !previous.started
        ? {
            priorSessionId: task.resumeSession.id,
            priorMicros: Math.round(task.resumeSession.spentUsd * 1_000_000),
          }
        : {}),
    });

    for (;;) {
      // What is left of the reservation: this run's cost so far and what earlier runs of the
      // resumed session settled are spent. Tirion stops any request that could pass the cap.
      // An earlier run settled as an estimate (no cost reported) tells nothing about what was spent,
      // so it counts as fully spent: what is left for this run is then the rest of the reservation.
      let settledEarlier = 0;
      if (resumeId !== undefined) {
        settledEarlier =
          previous.lastFinished?.costEstimated === true
            ? Math.round(task.maxUsd * 1_000_000)
            : (previous.settledMicros.get(resumeId) ?? 0);
      }
      // What the resumed session itself has spent: the part of `spentMicros` that is its own.
      const sessionSpentMicros =
        resumeId === undefined ? 0 : Math.max(settledEarlier, sessionMicros);
      const spentMicros = micros + sessionSpentMicros;
      const capUsd = Math.max(0, task.maxUsd - spentMicros / 1_000_000);
      if (capUsd < 0.000001) {
        // Nothing is left: starting Tirion would only be refused or overspend. What this call spent
        // and has not settled yet is settled now, so the outcome and the ledger agree.
        const cappedUsd = callUsd();
        const cappedEstimated = !priced;
        const capped = outcome(
          {
            kind: "cost_cap",
            stopNight: false,
            evidence: "the reservation is spent; Tirion was not started again (cost_cap)",
          },
          { sessionId, retries, resumed, costUsd: cappedUsd, costEstimated: cappedEstimated },
        );
        journal(ctx.runDir, task.key, "finished", {
          sessionId,
          outcome: capped.kind,
          settledMicros: Math.round(cappedUsd * 1_000_000),
          result: outcomeRecord(capped, env),
        });
        emit("cost_cap", {
          maxUsd: task.maxUsd,
          spentUsd: spentMicros / 1_000_000,
          launched: false,
        });
        await settleUsd(ctx, runKey, cappedUsd, cappedEstimated, sessionId, emit);
        return finish(capped);
      }
      const invocation: TirionInvocation = {
        ...base,
        // Tirion's session cap counts all the session has spent, also before a resume: it gets what
        // is left plus the session's own spend, so that spend is not taken off twice. A new session
        // gets what is left. Never more than the run's `maxUsd`.
        // Counted in whole micros, so that $0.62 left plus $0.38 spent is exactly $1.00.
        sessionCostCapUsd: Math.min(
          task.maxUsd,
          (Math.round(capUsd * 1_000_000) + sessionSpentMicros) / 1_000_000,
        ),
        prompt,
        ...(resumeId === undefined ? {} : { resumeSessionId: resumeId }),
      };
      // From here Tirion may spend money: an error after this point is charged as an estimate.
      launched = true;
      // A retry after a removal gets its scratch folder (TMPDIR) again.
      if (scratchCleared) await ensureScratchDir(task.worktree);
      emit("started", { resume: resumeId ?? null, retry: retries });
      let report: Awaited<ReturnType<typeof runOnce>>;
      try {
        report = await runOnce(
          ctx,
          task,
          invocation,
          (id) => {
            sessionId = id;
            journal(ctx.runDir, task.key, "session", { sessionId: id });
            emit("session", { sessionId: id });
          },
          (count, supervisorId) => emit("sessions_swept", { count, supervisorId }),
        );
      } finally {
        // The session has ended: what Tirion left in the scratch folder is not part of the patch.
        scratchCleared = await removeScratch(baseHead);
      }
      let verdict = await classify(report, env, () =>
        worktreeChanged(git, task.worktree, baseHead),
      );
      const usage = report.summary.cost;
      // Refused before any token (task 104): no tokens, no cost. What earlier runs reported is
      // settled, not estimated, and never the reservation.
      const noUsage =
        usage === null ||
        (usage.inputTokens === null &&
          usage.outputTokens === null &&
          usage.estimatedUsdMicros === null);
      const refusedEarly =
        (verdict.accountRefused !== undefined || report.exitCode === 75) &&
        (report.summary.refusedBeforeTokens || noUsage) &&
        (usage?.estimatedUsdMicros ?? null) === null;
      if (usage !== null && usage !== undefined) {
        if (usage.inputTokens !== null || usage.outputTokens !== null) tokensKnown = true;
        if (usage.scope === "session") {
          sessionIn = Math.max(sessionIn, usage.inputTokens ?? 0);
          sessionOut = Math.max(sessionOut, usage.outputTokens ?? 0);
        } else {
          otherIn += usage.inputTokens ?? 0;
          otherOut += usage.outputTokens ?? 0;
        }
      }
      const cost = report.summary.cost?.estimatedUsdMicros ?? null;
      if (cost === null) {
        if (!refusedEarly) priced = false;
      } else if (report.summary.cost?.scope === "session")
        sessionMicros = Math.max(sessionMicros, cost);
      else micros += cost;
      // Exit 75 still there after the worker's own retries: the provider is unavailable (task 104).
      if (
        verdict.kind === "retry" &&
        verdict.accountRefused === undefined &&
        report.exitCode === 75 &&
        retries >= MAX_RETRIES
      ) {
        const detail = accountDetail(
          tirionOwnWords(report.summary, report.stderr) || "provider unreachable",
          env,
        );
        verdict = { ...verdict, accountRefused: { cause: "unavailable", detail } };
      }
      emit("exited", { exitCode: report.exitCode, status: report.status, outcome: verdict.kind });
      if (verdict.kind === "cost_cap") {
        emit("cost_cap", { maxUsd: task.maxUsd, capUsd, launched: true, priced });
      }
      // Credit and credentials are not retried: another try in 30 seconds is refused too.
      const retryable =
        verdict.accountRefused === undefined || verdict.accountRefused.cause === "unavailable";
      if (verdict.kind === "retry" && retryable && retries < MAX_RETRIES) {
        const waitMs = (ctx.retryBaseMs ?? DEFAULT_RETRY_BASE_MS) * 2 ** retries;
        retries++;
        emit("retry", { retry: retries, waitMs, evidence: verdict.evidence });
        await sleep(waitMs);
        resumeId = sessionId ?? resumeId;
        continue;
      }
      // Without a reported cost the whole reservation is spent, marked as an estimate.
      const costEstimated = !priced;
      const costUsd = callUsd();
      // A refused account keeps the session only when the run made changes or reported a cost, so
      // that session is resumed as the retry path does; otherwise the next run starts a new one.
      let keptSession = sessionId;
      if (verdict.accountRefused !== undefined && sessionId !== null) {
        const worked =
          costUsd > 0 || (await worktreeChanged(git, task.worktree, baseHead).catch(() => true));
        if (!worked) {
          keptSession = null;
          journal(ctx.runDir, task.key, "session", { sessionId: null });
        }
      }
      if (verdict.accountRefused !== undefined) {
        emit("account_refused", {
          cause: verdict.accountRefused.cause,
          detail: verdict.accountRefused.detail,
          sessionKept: keptSession !== null,
        });
      }
      const result = outcome(verdict, {
        exitCode: report.exitCode,
        sessionId: keptSession,
        retries,
        resumed,
        costUsd,
        costEstimated,
        ...tokenUsage(),
        ...(report.subagentSessionId === undefined
          ? {}
          : { subagentSessionId: report.subagentSessionId }),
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
    // After Tirion announced a session the cost of an interrupted worker is unknown: the whole
    // reservation, as an estimate. Launched without a session id announced, nothing reached the
    // provider: settle what runs reported (0 when none did), not estimated, and answer `retry` so the
    // failure is the machine's and not an attempt of the module. Before a launch nothing was spent.
    const noSession = launched && sessionId === null;
    const estimated = launched && !noSession;
    let charged = 0;
    if (estimated) charged = task.maxUsd;
    else if (noSession) charged = (micros + sessionMicros) / 1_000_000;
    const kind: WorkerOutcomeKind = noSession ? "retry" : "failed";
    if (noSession) emit("no_session", { message, settledUsd: charged });
    const failed = outcome(
      { kind, stopNight: false, evidence: `worker error: ${message}` },
      { sessionId, retries, resumed, costUsd: charged, costEstimated: estimated },
    );
    // The run count advances so the next run has its own reservation key, but the record is not
    // final: a later call runs the task again.
    journal(ctx.runDir, task.key, "finished", {
      sessionId,
      outcome: "retry",
      settledMicros: Math.round(charged * 1_000_000),
      result: outcomeRecord({ ...failed, kind: "retry" }, env),
    });
    await settleUsd(ctx, runKey, charged, estimated, sessionId, emit);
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
