/**
 * The chaos monkey: a separate process that SIGKILLs the crew (and its Tirion worker) on a schedule
 * derived from a seed, and writes one JSON line per kill to `<runs>/<epoch>/chaos.jsonl` so each kill
 * can be compared with the crew's own events. It finds the crew by the lease the night already
 * writes, checks the command line of every pid before it sends a signal, and stops when the night
 * ends or its parent (the supervisor) is gone.
 *
 * Started by `sunset night --chaos <seed>` as a detached child with its own log; run directly with
 * `tsx packages/crew/src/chaos/monkey.ts <json options>`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  appendEvent,
  appendJsonLine,
  type CrewEvent,
  type EnvSource,
  type JsonObject,
  leaseFile,
  readEpochLease,
  readEvents,
  SYSTEM_PROGRAM_PATH,
  sunsetHome,
  systemProgram,
} from "@sunset-shift/core";
import { pick, seeded } from "./prng.js";

export type MonkeyTarget = "crew" | "tirion";

export interface KillEntry {
  /** Seconds after the night started. */
  at: number;
  target: MonkeyTarget;
}

/** One kill every 20 to 40 minutes by default. */
export const DEFAULT_MIN_S = 20 * 60;
export const DEFAULT_MAX_S = 40 * 60;
/** The schedule covers one night of this length; a night window is at most this long. */
export const HORIZON_S = 12 * 3600;

export interface Interval {
  minS: number;
  maxS: number;
}

/**
 * The interval between kills. `SUNSET_CHAOS_EVERY_S` may only lower it: the longest gap becomes that
 * many seconds and the shortest half of it. A value that is not a positive number, or that is not
 * lower than the default, changes nothing.
 */
export function intervalFrom(env: EnvSource): Interval {
  const text = env.SUNSET_CHAOS_EVERY_S?.trim() ?? "";
  const every = /^\d{1,9}(\.\d{1,3})?$/.test(text) ? Number(text) : Number.NaN;
  if (!(every > 0) || every >= DEFAULT_MAX_S) return { minS: DEFAULT_MIN_S, maxS: DEFAULT_MAX_S };
  return { minS: Math.min(DEFAULT_MIN_S, every / 2), maxS: every };
}

/** A cap on the number of kills, for tests only (`SUNSET_CHAOS_MAX_KILLS`); it can only lower it. */
export function maxKillsFrom(env: EnvSource): number {
  const text = env.SUNSET_CHAOS_MAX_KILLS?.trim() ?? "";
  return /^\d{1,6}$/.test(text) && Number(text) > 0 ? Number(text) : Number.POSITIVE_INFINITY;
}

/** The kill schedule of a seed: the same seed always gives the same list. */
export function killSchedule(
  seed: number,
  interval: Interval,
  horizonS = HORIZON_S,
  maxKills = Number.POSITIVE_INFINITY,
): KillEntry[] {
  const next = seeded(seed);
  const targets: readonly MonkeyTarget[] = ["crew", "tirion"];
  const out: KillEntry[] = [];
  let at = 0;
  while (out.length < maxKills) {
    at += interval.minS + next() * (interval.maxS - interval.minS);
    if (at > horizonS) break;
    out.push({ at: Math.round(at * 1000) / 1000, target: pick(targets, next) });
  }
  return out;
}

const CREW_ENTRIES: readonly string[] = ["packages/crew/src/cli.ts", "packages/crew/dist/cli.js"];
const CREW_COMMANDS: readonly string[] = ["night", "resume"];

/**
 * The arguments of a process that is the crew: it runs the crew's own entry file (the source or the
 * build) with the `night` or `resume` command. Any other process below `packages/crew/` is not it.
 */
export function isCrewCommand(args: readonly string[]): boolean {
  const program = basename(args[0] ?? "").replace(/\.exe$/i, "");
  if (program !== "node" && program !== "tsx") return false;
  let i = 1;
  while (i < args.length) {
    const a = args[i] ?? "";
    if (NODE_VALUE_OPTIONS.includes(a)) i += 2;
    else if (a.startsWith("-")) i += 1;
    else break;
  }
  const script = args[i];
  if (script === undefined) return false;
  if (!CREW_ENTRIES.some((e) => script === e || script.endsWith(`/${e}`))) return false;
  return args.slice(i + 1).some((a) => CREW_COMMANDS.includes(a));
}

/** Node and tsx options that take the next argument as their value. */
const NODE_VALUE_OPTIONS: readonly string[] = [
  "--import",
  "--require",
  "-r",
  "--loader",
  "--experimental-loader",
];

/** The arguments of a process that is a Tirion worker: a program named for Tirion. */
export function isTirionCommand(args: readonly string[]): boolean {
  return args.some((a) => basename(a).toLowerCase().includes("tirion"));
}

/**
 * The arguments of a process from one line of `ps -o args=`. `ps` does not quote, so a path with
 * spaces cannot be split on whitespace. The crew's entry file is found in the line (followed by a
 * space or the end). An absolute script path starts at the last " /" before the entry (or at a
 * leading "/") and is kept whole; the text before and after it is split on whitespace runs. A
 * candidate is used only when it is a crew command; otherwise the line is split on whitespace.
 */
export function parsePsArgs(line: string): string[] {
  const text = line.trim();
  const words = (s: string): string[] => s.split(/\s+/).filter((w) => w !== "");
  for (const entry of CREW_ENTRIES) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(entry, from);
      if (at < 0) break;
      from = at + 1;
      const end = at + entry.length;
      if (end !== text.length && text[end] !== " ") continue;
      const rest = words(text.slice(end));
      let parsed: string[] | undefined;
      if (at === 0 || text[at - 1] === " ") {
        parsed = [...words(text.slice(0, at)), entry, ...rest];
      } else if (text[at - 1] === "/") {
        // Absolute path: it starts at the last " /" before the entry, or at a leading "/".
        const space = text.lastIndexOf(" /", at);
        const start = space >= 0 ? space + 1 : text.startsWith("/") ? 0 : -1;
        if (start >= 0) {
          parsed = [...words(text.slice(0, start)), text.slice(start, end), ...rest];
        }
      }
      if (parsed !== undefined && isCrewCommand(parsed)) return parsed;
    }
  }
  return words(text);
}

/** The operating-system calls, replaceable in tests. */
export interface System {
  /** The command line of `pid`, or `undefined` when it is gone. */
  command(pid: number): string[] | undefined;
  /** Every process below `pid`, children first or last, not `pid` itself. */
  descendants(pid: number): number[];
  kill(pid: number): void;
  alive(pid: number): boolean;
}

/** `ps` lists a few thousand processes in a few kilobytes; 5 s and 4 MB are far above that. */
const PS_TIMEOUT_MS = 5_000;
const PS_MAX_BUFFER = 4_000_000;

/** `ps` runs by absolute path with the fixed system `PATH`, never the inherited one. */
function runPs(args: string[]): string {
  return execFileSync(systemProgram("ps"), args, {
    encoding: "utf8",
    timeout: PS_TIMEOUT_MS,
    maxBuffer: PS_MAX_BUFFER,
    env: { PATH: SYSTEM_PROGRAM_PATH },
  });
}

export const realSystem: System = {
  command(pid) {
    try {
      const raw = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      return raw.split("\u0000").filter((p) => p !== "");
    } catch {
      // No /proc (macOS): one `ps` call for one pid prints a short line.
    }
    try {
      const text = runPs(["-o", "args=", "-p", String(pid)]).trim();
      return text === "" ? undefined : parsePsArgs(text);
    } catch {
      return undefined;
    }
  },
  descendants(pid) {
    let text = "";
    try {
      text = runPs(["-A", "-o", "pid=,ppid="]);
    } catch {
      return [];
    }
    const children = new Map<number, number[]>();
    for (const line of text.split("\n")) {
      const [child, parent] = line.trim().split(/\s+/).map(Number);
      if (child === undefined || parent === undefined || Number.isNaN(child)) continue;
      children.set(parent, [...(children.get(parent) ?? []), child]);
    }
    const found: number[] = [];
    const todo = [pid];
    while (todo.length > 0) {
      for (const child of children.get(todo.pop() ?? 0) ?? []) {
        found.push(child);
        todo.push(child);
      }
    }
    return found;
  },
  kill(pid) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  },
  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  },
};

export interface MonkeyOptions {
  seed: number;
  epoch: string;
  /** `<runs root>/<epoch>`: where `events.jsonl` is and `chaos.jsonl` goes. */
  runDir: string;
  /** The supervisor; the monkey stops when it is gone. */
  parentPid?: number;
  env: EnvSource;
}

export interface MonkeyHooks {
  system?: System;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The schedule, for tests; default derived from the seed and the environment. */
  schedule?: KillEntry[];
  pollMs?: number;
}

export interface MonkeyResult {
  kills: number;
  skipped: number;
  reason: "schedule_done" | "night_ended" | "parent_gone";
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The last event of the night's log, without its data (it may be large). */
function lastStep(runDir: string): JsonObject | null {
  // The monkey's own events share the log; the crew's last event is the one that matters.
  const last = readEvents(runDir)
    .filter((e) => !e.kind.startsWith("chaos."))
    .at(-1);
  if (last === undefined) return null;
  const { data: _data, ...rest } = last;
  return rest as unknown as JsonObject;
}

const nightEnded = (runDir: string): boolean =>
  readEvents(runDir).some((e) => e.kind === "controller.night_ended");

/** Runs the schedule. Every kill, every skip and the end are lines of `chaos.jsonl` and events. */
export async function runMonkey(
  options: MonkeyOptions,
  hooks: MonkeyHooks = {},
): Promise<MonkeyResult> {
  const system = hooks.system ?? realSystem;
  const now = hooks.now ?? Date.now;
  const sleep = hooks.sleep ?? realSleep;
  const pollMs = hooks.pollMs ?? 200;
  const schedule =
    hooks.schedule ??
    killSchedule(options.seed, intervalFrom(options.env), HORIZON_S, maxKillsFrom(options.env));
  const log = join(options.runDir, "chaos.jsonl");
  const started = now();
  const lease = leaseFile(sunsetHome(options.env));
  const event = (kind: string, data: JsonObject): void => {
    const e: CrewEvent = {
      ts: new Date().toISOString(),
      epoch: options.epoch,
      agent: "controller",
      kind,
      data: { seed: options.seed, ...data },
    };
    appendEvent(options.runDir, e, options.env);
  };
  event("chaos.monkey_started", { entries: schedule.length });
  let kills = 0;
  let skipped = 0;

  const finish = (reason: MonkeyResult["reason"]): MonkeyResult => {
    event("chaos.monkey_stopped", { reason, kills, skipped });
    return { kills, skipped, reason };
  };

  for (const [index, entry] of schedule.entries()) {
    const n = index + 1;
    for (;;) {
      if (nightEnded(options.runDir)) return finish("night_ended");
      if (options.parentPid !== undefined && !system.alive(options.parentPid)) {
        return finish("parent_gone");
      }
      const wait = started + entry.at * 1000 - now();
      if (wait <= 0) break;
      await sleep(Math.min(wait, pollMs));
    }
    const line = (extra: JsonObject): void => {
      appendJsonLine(log, {
        ts: new Date().toISOString(),
        seed: options.seed,
        n,
        target: entry.target,
        ...extra,
        crew_step: lastStep(options.runDir),
      });
    };
    const skip = (reason: string, pid: number | null): void => {
      skipped += 1;
      line({ pid, skipped: reason });
      event("chaos.kill_skipped", { n, target: entry.target, reason });
    };

    const holder = readEpochLease(lease, options.epoch);
    if (holder === undefined) {
      skip("no lease: no crew is running", null);
      continue;
    }
    if (holder.pid === process.pid) {
      skip("the lease holder is the monkey itself", holder.pid);
      continue;
    }
    const crewArgs = system.command(holder.pid);
    if (crewArgs === undefined) {
      skip("the lease holder is gone", holder.pid);
      continue;
    }
    if (!isCrewCommand(crewArgs)) {
      skip("the lease holder's command line is not the crew's", holder.pid);
      continue;
    }
    const below = system.descendants(holder.pid).filter((p) => p !== process.pid);
    if (entry.target === "tirion") {
      const worker = below.find((p) => {
        const args = system.command(p);
        return args !== undefined && isTirionCommand(args);
      });
      if (worker === undefined) {
        skip("no Tirion worker is running", null);
        continue;
      }
      line({ pid: worker });
      system.kill(worker);
    } else {
      // Log before the signal: the line must exist even when the kill ends this night's writers.
      line({ pid: holder.pid });
      for (const p of below) system.kill(p);
      system.kill(holder.pid);
    }
    kills += 1;
    event("chaos.killed", { n, target: entry.target });
  }
  return finish("schedule_done");
}

interface MainArgs {
  seed: number;
  epoch: string;
  runDir: string;
  parentPid?: number;
}

async function main(): Promise<void> {
  const args = JSON.parse(process.argv[2] ?? "{}") as MainArgs;
  try {
    const result = await runMonkey({ ...args, env: process.env });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "failed";
    appendEvent(
      args.runDir,
      {
        ts: new Date().toISOString(),
        epoch: args.epoch,
        agent: "controller",
        kind: "chaos.monkey_failed",
        data: { seed: args.seed, message },
      },
      process.env,
    );
    process.stderr.write(`chaos monkey: ${message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1]?.endsWith("monkey.ts") === true) await main();
