import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compareCodeUnits } from "./compare.js";
import { holderAlive, processStart } from "./effect.js";
import { epochDate, type NightWindow, nightStart } from "./night.js";
import { type OmegaCommand, runOmega } from "./omega.js";
import type { EnvSource } from "./paths.js";
import type { JsonObject } from "./types.js";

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
): { acquired: true } | { acquired: false; holder: LeaseHolder } {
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
      return { acquired: true };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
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
  /** Time limit for the worker drain in ms; 0 means none (the epoch lease bounds the run). */
  workerTimeoutMs?: number;
  /** Time limit in ms for every other omega call; omitted means the runner's own 120 s default. */
  commandTimeoutMs?: number;
  /** Called after the epoch is queued and before it is drained. */
  afterQueue?: () => void;
}

export interface TickRun {
  epochId: string;
  status: string;
}

export type TickResult =
  | { status: "held"; epoch: string; holder: LeaseHolder; message: string }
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
 * The nightly tick: take the epoch lease, queue the epoch with `omega durable-task due-run` (at most
 * once per night), drain it with `omega worker`, then move `lastRunAt` to the newest succeeded run.
 */
export function tick(options: TickOptions): TickResult {
  const now = options.now ?? new Date();
  const epoch = epochDate(now, options.night);
  const lease = leaseFile(options.dir);
  const taken = acquireEpochLease(lease, epoch);
  if (!taken.acquired) {
    return {
      status: "held",
      epoch,
      holder: taken.holder,
      message: `epoch ${epoch} is held by pid ${taken.holder.pid} on ${taken.holder.host}`,
    };
  }
  try {
    return runTick(options, epoch, now);
  } finally {
    releaseEpochLease(lease, epoch);
  }
}

function runTick(options: TickOptions, epoch: string, now: Date): TickResult {
  const omega = (args: string[], timeoutMs?: number) =>
    runOmega(args, {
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

  const drained = omega(
    ["worker", "--run-store", RUN_STORE, "--max-runs", "10", "--json"],
    options.workerTimeoutMs ?? 0,
  );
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
 * epoch, saying who; otherwise with the worker's exit code.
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
  io.out(`${result.message}\n`);
  return result.status === "held" ? 0 : result.exitCode;
}
