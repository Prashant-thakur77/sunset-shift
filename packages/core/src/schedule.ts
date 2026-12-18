import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compareCodeUnits } from "./compare.js";
import { holderAlive, processStart } from "./effect.js";
import { appendEvent } from "./events.js";
import { epochDate, type NightWindow, nightEnd, nightStart } from "./night.js";
import { type OmegaCommand, runOmega } from "./omega.js";
import type { EnvSource } from "./paths.js";
import { createRedactor } from "./redact.js";
import type { CrewEvent, JsonObject } from "./types.js";

export const SCHEDULE_FILE = "nightly.schedule.json";
export const SPEC_FILE = "omega.agent.json";
export const RUN_STORE = ".omega/runs.sqlite";
const DAY_MS = 24 * 60 * 60 * 1000;

interface ScheduleFile {
  scheduleId: string;
  taskId: string;
  cadence: "daily";
  lastRunAt?: string;
}

const readSchedule = (dir: string) =>
  JSON.parse(readFileSync(join(dir, SCHEDULE_FILE), "utf8")) as ScheduleFile;

export interface InitScheduleOptions {
  night: NightWindow;
  now?: Date;
  /** The Omega agent spec the worker runs, written to `omega.agent.json`. */
  spec: JsonObject;
  scheduleId?: string;
  taskId?: string;
}

/**
 * Sets up a schedule project: the agent spec and a schedule file whose `lastRunAt` is the start of the
 * night before the current one, so the current night is due from its start.
 */
export function initSchedule(dir: string, options: InitScheduleOptions): ScheduleFile {
  const file = join(dir, SCHEDULE_FILE);
  if (existsSync(file)) throw new Error(`${file} already exists; edit its lastRunAt instead`);
  mkdirSync(dir, { recursive: true });
  const epoch = epochDate(options.now ?? new Date(), options.night);
  const schedule: ScheduleFile = {
    scheduleId: options.scheduleId ?? "sunset-shift-nightly",
    taskId: options.taskId ?? "night",
    cadence: "daily",
    lastRunAt: new Date(nightStart(epoch, options.night).getTime() - DAY_MS).toISOString(),
  };
  writeFileSync(join(dir, SPEC_FILE), `${JSON.stringify(options.spec, null, 2)}\n`);
  writeFileSync(file, `${JSON.stringify(schedule, null, 2)}\n`);
  return schedule;
}

export interface LeaseHolder {
  pid: number;
  host: string;
}

export function leaseFile(dir: string): string {
  return join(dir, ".sunset", "leases.sqlite");
}

function openLeases(file: string): DatabaseSync {
  mkdirSync(join(file, ".."), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 10_000 });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(
    "CREATE TABLE IF NOT EXISTS leases (epoch TEXT PRIMARY KEY, pid INTEGER NOT NULL, host TEXT NOT NULL, proc_start TEXT NOT NULL, acquired_at TEXT NOT NULL)",
  );
  return db;
}

/**
 * Takes the lease on an epoch. A lease whose holder is alive (decided by `holderAlive`, as for
 * effect claims) is refused, whichever process asks; a dead holder's lease is taken over.
 */
export function acquireEpochLease(
  file: string,
  epoch: string,
): { acquired: true; tookOver?: LeaseHolder } | { acquired: false; holder: LeaseHolder } {
  const db = openLeases(file);
  try {
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("SELECT * FROM leases WHERE epoch = ?").get(epoch) as
        | { pid: number; host: string; proc_start: string }
        | undefined;
      if (row !== undefined && holderAlive(row)) {
        db.exec("COMMIT");
        return { acquired: false, holder: { pid: row.pid, host: row.host } };
      }
      db.prepare(
        "INSERT OR REPLACE INTO leases (epoch, pid, host, proc_start, acquired_at) VALUES (?, ?, ?, ?, ?)",
      ).run(epoch, process.pid, hostname(), processStart(process.pid), new Date().toISOString());
      db.exec("COMMIT");
      // A lease row whose holder is dead is a run that did not end cleanly: it never released it.
      return row === undefined
        ? { acquired: true }
        : { acquired: true, tookOver: { pid: row.pid, host: row.host } };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

/**
 * The holder of an epoch's lease, whether or not it is alive, or `undefined` when there is none (or
 * no lease file yet). Read only: nothing is created and nothing is taken over.
 */
export function readEpochLease(file: string, epoch: string): LeaseHolder | undefined {
  if (!existsSync(file)) return undefined;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 10_000 });
  try {
    const row = db.prepare("SELECT pid, host FROM leases WHERE epoch = ?").get(epoch) as
      | LeaseHolder
      | undefined;
    return row === undefined ? undefined : { pid: row.pid, host: row.host };
  } catch {
    // The table does not exist yet: nobody has taken a lease.
    return undefined;
  } finally {
    db.close();
  }
}

/** Gives up this process's lease on an epoch. */
export function releaseEpochLease(file: string, epoch: string): void {
  const db = openLeases(file);
  try {
    db.prepare("DELETE FROM leases WHERE epoch = ? AND pid = ? AND host = ?").run(
      epoch,
      process.pid,
      hostname(),
    );
  } finally {
    db.close();
  }
}

export interface TickOptions {
  /** The schedule project, set up by `initSchedule`. */
  dir: string;
  /** The CLI's own home, under `SUNSET_HOME`. */
  home: string;
  night: NightWindow;
  now?: Date;
  env?: EnvSource;
  command?: OmegaCommand;
  /**
   * Time limit for the worker drain in ms. The drain is always bounded by the end of the epoch's night
   * window; this can only shorten that limit. Zero, a negative or a non-finite value is an error.
   */
  workerTimeoutMs?: number;
  /** Where tick events are appended (`events.jsonl`, `night.log`); defaults to `<dir>/.sunset`. */
  eventsDir?: string;
  /** Time limit in ms for every other omega call; omitted means the runner's own 120 s default. */
  commandTimeoutMs?: number;
  /** Called after the epoch is queued and before it is drained. */
  afterQueue?: () => void;
}

export interface TickRun {
  epochId: string;
  status: string;
}

export type StopReason = "window_ended" | "worker_timeout";

export type TickResult =
  | { status: "held"; epoch: string; holder: LeaseHolder; message: string }
  /** No time was left in the night window, so nothing was started. */
  | { status: "skipped"; epoch: string; message: string }
  /**
   * The window ended while the worker was draining; the worker was killed and the lease released. The
   * durable run stays in the run store and the next night resumes it.
   */
  | {
      status: "cut_short";
      epoch: string;
      message: string;
      windowEnd: string;
      /** The limit that stopped the worker, or that left no time to start it. */
      reason: StopReason;
    }
  | {
      status: "ran";
      epoch: string;
      message: string;
      dueReason: string;
      queued: number;
      alreadyQueued: number;
      /** Omega epoch ids `due-run` named this tick. */
      epochIds: string[];
      runs: TickRun[];
      exitCode: number;
      lastRunAt: string | undefined;
    };

interface DueRunJson {
  receipt?: {
    records?: { dueReason?: string; nextEpochId?: string }[];
    counts?: { due?: number; queued?: number; alreadyQueued?: number };
  };
}

interface WorkerJson {
  worker?: {
    runs?: {
      status?: string;
      metadata?: {
        durableTaskScheduleId?: string;
        durableTaskEpochId?: string;
        durableTaskScheduleDueState?: { nextRunAt?: string };
      };
    }[];
  };
}

/**
 * The time limit of the worker drain in ms: the time from `now` to the end of the epoch's night window,
 * shortened to `workerTimeoutMs` when that is smaller. Zero or less means no time is left.
 */
export function drainLimitMs(
  epoch: string,
  night: NightWindow,
  now: Date,
  workerTimeoutMs?: number,
): number {
  if (workerTimeoutMs !== undefined && !(Number.isFinite(workerTimeoutMs) && workerTimeoutMs > 0)) {
    throw new Error("workerTimeoutMs must be a positive number of ms");
  }
  const left = nightEnd(epoch, night).getTime() - now.getTime();
  return Math.ceil(Math.min(left, workerTimeoutMs ?? left));
}

function emitTick(
  options: TickOptions,
  now: Date,
  epoch: string,
  kind: string,
  data: JsonObject,
): void {
  const event: CrewEvent = { ts: now.toISOString(), epoch, agent: "controller", kind, data };
  appendEvent(options.eventsDir ?? join(options.dir, ".sunset"), event, options.env);
}

/** The error `tick` rethrows: the same kind of failure with the secrets taken out of it. */
function redactedError(error: unknown, env: EnvSource | undefined): Error {
  const apply = createRedactor(env);
  if (!(error instanceof Error)) return new Error(apply(String(error)));
  const safe = new Error(apply(error.message));
  safe.name = error.name;
  if (error.stack !== undefined) safe.stack = apply(error.stack);
  for (const [key, value] of Object.entries(error)) {
    (safe as unknown as Record<string, unknown>)[key] =
      typeof value === "string" ? apply(value) : value;
  }
  return safe;
}

/**
 * The nightly tick: take the epoch lease, queue the epoch with `omega durable-task due-run` (at most
 * once per night), drain it with `omega worker`, then move `lastRunAt` to the newest succeeded run.
 *
 * The drain is bounded by the end of the epoch's night window, not by the lease: the lease only stops
 * a second tick of the same epoch while this process lives. The limit is the time from now to the end
 * of the window, or `workerTimeoutMs` when that is shorter. With no time left nothing starts and a
 * `tick.skipped` event is recorded. When the limit stops the worker it is killed with SIGKILL and its
 * process group is killed too, so the worker and any children that stayed in its group are gone before
 * the lease is released; a child that left the group (its own session) is not signalled and may
 * outlive the worker. A `tick.window_ended` event is emitted, the lease is released and the result has
 * status `cut_short`; the durable run stays in the run store and the next night resumes it.
 * Every other failure emits `tick.failed` and is rethrown.
 */
export function tick(options: TickOptions): TickResult {
  const now = options.now ?? new Date();
  const epoch = epochDate(now, options.night);
  const startedMono = performance.now();
  try {
    return tickEpoch(options, epoch, now, startedMono);
  } catch (error) {
    const safe = redactedError(error, options.env);
    emitTick(options, now, epoch, "tick.failed", { message: safe.message });
    throw safe;
  }
}

function tickEpoch(
  options: TickOptions,
  epoch: string,
  now: Date,
  startedMono: number,
): TickResult {
  // Validates workerTimeoutMs before the lease is taken.
  const limit = drainLimitMs(epoch, options.night, now, options.workerTimeoutMs);
  const lease = leaseFile(options.dir);
  const taken = acquireEpochLease(lease, epoch);
  if (!taken.acquired) {
    const message = `epoch ${epoch} is held by pid ${taken.holder.pid} on ${taken.holder.host}`;
    emitTick(options, now, epoch, "tick.skipped", { reason: "held", message });
    return { status: "held", epoch, holder: taken.holder, message };
  }
  try {
    const windowEnd = nightEnd(epoch, options.night);
    if (limit <= 0) {
      const message = `epoch ${epoch}: the window ended at ${windowEnd.toISOString()}, nothing started`;
      emitTick(options, now, epoch, "tick.skipped", {
        reason: "window_ended",
        windowEnd: windowEnd.toISOString(),
      });
      return { status: "skipped", epoch, message };
    }
    return runTick(options, epoch, now, windowEnd, startedMono);
  } finally {
    releaseEpochLease(lease, epoch);
  }
}

function runTick(
  options: TickOptions,
  epoch: string,
  now: Date,
  windowEnd: Date,
  startedMono: number,
): TickResult {
  const omega = (args: string[], timeoutMs?: number, returnOnTimeout = false) =>
    runOmega(args, {
      returnOnTimeout,
      cwd: options.dir,
      home: options.home,
      ...((timeoutMs ?? options.commandTimeoutMs) !== undefined
        ? { timeoutMs: (timeoutMs ?? options.commandTimeoutMs) as number }
        : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.command !== undefined ? { command: options.command } : {}),
    });
  const due = omega([
    "durable-task",
    "due-run",
    "--spec",
    SPEC_FILE,
    "--schedule-file",
    SCHEDULE_FILE,
    "--run-store",
    RUN_STORE,
    "--input-template",
    "Run the night of {epochId}.",
    "--now",
    now.toISOString(),
    "--json",
  ]);
  if (due.status !== 0 || due.json === undefined) {
    throw new Error(`omega durable-task due-run exited ${due.status}: ${due.stderr.trim()}`);
  }
  const receipt = (due.json as DueRunJson).receipt;
  const records = receipt?.records ?? [];
  options.afterQueue?.();

  // due-run may have taken minutes: the window left is measured on a monotonic clock from the tick's
  // start, so the drain cannot pass the end of the window. workerTimeoutMs only bounds the worker itself.
  const windowLeftMs = Math.ceil(
    windowEnd.getTime() - now.getTime() - (performance.now() - startedMono),
  );
  const timeoutMs = options.workerTimeoutMs;
  const reason: StopReason =
    timeoutMs !== undefined && timeoutMs < windowLeftMs ? "worker_timeout" : "window_ended";
  const drainLimitMs = reason === "worker_timeout" ? (timeoutMs as number) : windowLeftMs;
  const cutShort = (message: string): TickResult => {
    emitTick(options, new Date(), epoch, "tick.window_ended", {
      windowEnd: windowEnd.toISOString(),
      limitMs: drainLimitMs,
      reason,
      message,
    });
    return {
      status: "cut_short",
      epoch,
      message,
      windowEnd: windowEnd.toISOString(),
      reason,
    };
  };
  if (drainLimitMs <= 0) {
    return cutShort(
      `epoch ${epoch}: the window ended at ${windowEnd.toISOString()} before the worker could start; the run resumes next night`,
    );
  }
  const drained = omega(
    ["worker", "--run-store", RUN_STORE, "--max-runs", "10", "--json"],
    drainLimitMs,
    true,
  );
  if (drained.timedOut) {
    return cutShort(
      reason === "window_ended"
        ? `epoch ${epoch}: the window ended at ${windowEnd.toISOString()} while the worker drained; it was killed and the run resumes next night`
        : `epoch ${epoch}: workerTimeoutMs (${drainLimitMs} ms) stopped the worker before the window ended at ${windowEnd.toISOString()}; it was killed and the run resumes next night`,
    );
  }
  if (drained.json === undefined) {
    throw new Error(`omega worker exited ${drained.status}: ${drained.stderr.trim()}`);
  }
  const { scheduleId, ...rest } = readSchedule(options.dir);
  const runs = ((drained.json as WorkerJson).worker?.runs ?? []).filter(
    (run) => run.metadata?.durableTaskScheduleId === scheduleId,
  );
  const ranUntil = runs
    .filter((run) => run.status === "succeeded")
    .map((run) => run.metadata?.durableTaskScheduleDueState?.nextRunAt)
    .filter((at): at is string => at !== undefined)
    .sort(compareCodeUnits)
    .at(-1);
  if (ranUntil !== undefined && ranUntil > (rest.lastRunAt ?? "")) {
    writeFileSync(
      join(options.dir, SCHEDULE_FILE),
      `${JSON.stringify({ scheduleId, ...rest, lastRunAt: ranUntil }, null, 2)}\n`,
    );
  }
  const counts = receipt?.counts ?? {};
  const result = {
    epoch,
    dueReason: records[0]?.dueReason ?? "unknown",
    queued: counts.queued ?? 0,
    alreadyQueued: counts.alreadyQueued ?? 0,
    epochIds: records
      .map((record) => record.nextEpochId)
      .filter((id): id is string => id !== undefined && (counts.due ?? 0) > 0),
    runs: runs.map((run) => ({
      epochId: run.metadata?.durableTaskEpochId ?? "",
      status: run.status ?? "unknown",
    })),
    exitCode: drained.status ?? 1,
    lastRunAt: readSchedule(options.dir).lastRunAt,
  };
  emitTick(options, new Date(), epoch, "tick.ran", {
    queued: result.queued,
    runs: result.runs.length,
    exitCode: result.exitCode,
  });
  return {
    status: "ran",
    ...result,
    message: `epoch ${epoch}: ${result.dueReason}, queued ${result.queued}, already queued ${result.alreadyQueued}, ran ${result.runs.length}, worker exit ${result.exitCode}`,
  };
}

export interface TickIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

/**
 * `tick <project dir> <omega home> <nightly.json> [--now <iso>]`. Exits 0 when another crew holds the
 * epoch, saying who, or when the tick was skipped or cut short by the end of the window; otherwise with
 * the worker's exit code.
 */
export async function tickMain(
  args: readonly string[],
  io: TickIo,
  extra: Partial<TickOptions> = {},
): Promise<number> {
  const [dir, home, nightly] = args;
  if (dir === undefined || home === undefined || nightly === undefined) {
    io.err("usage: tick <project dir> <omega home> <nightly.json> [--now <iso>]\n");
    return 2;
  }
  const at = args.indexOf("--now");
  const now = at === -1 ? undefined : args[at + 1];
  const night = JSON.parse(readFileSync(nightly, "utf8")) as NightWindow;
  const result = tick({
    ...extra,
    dir,
    home,
    night,
    ...(now !== undefined ? { now: new Date(now) } : {}),
  });
  io.out(`${createRedactor(extra.env)(result.message)}\n`);
  return result.status === "ran" ? result.exitCode : 0;
}
