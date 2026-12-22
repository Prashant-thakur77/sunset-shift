/**
 * Faults of the machine rather than of a module: restarts of the crew's process by the supervisor
 * (`scripts/supervise.sh`), Tirion sessions that never started, and spend settled as an estimate.
 * Everything here is read from stored files.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type CrewEvent, compareCodeUnits, spanTotalsOf } from "@sunset-shift/core";
import { hhmmIn } from "./facts-extra.js";
import { shortReason } from "./facts-needs.js";

/** The supervisor's log in a night's run directory. */
export const SUPERVISE_LOG_FILE = "supervise.log";

/** The exit code of a process that aborted (SIGABRT), as Node does when its heap runs out. */
export const ABORT_EXIT_CODE = 134;

export interface SupervisorExits {
  /** Exits with a code other than 0. */
  stopped: number;
  /** Of those, exits with code 134. */
  aborted: number;
  /** Whether the supervisor's log or the night's log says the process ran out of memory. */
  outOfMemory: boolean;
}

// `2026-12-22T04:46:19Z exit: code 134`: one timestamp without spaces, then the exit code.
const EXIT_LINE = /^\d{4}-\d{2}-\d{2}T\S+ exit: code (\d{1,3})$/;
const OUT_OF_MEMORY = /out of memory|OutOfMemory/i;

/**
 * The exits the supervisor recorded in `supervise.log`; null when the file is absent or cannot be
 * read. A line that is not an exit line, or does not parse, is ignored. `nightLines` are the lines of
 * the night's own log, searched for an out-of-memory message too.
 */
export function supervisorExitsOf(
  dir: string,
  nightLines: readonly string[],
): SupervisorExits | null {
  const file = join(dir, SUPERVISE_LOG_FILE);
  if (!existsSync(file)) return null;
  let lines: string[];
  try {
    lines = readFileSync(file, "utf8").split("\n");
  } catch {
    return null;
  }
  let stopped = 0;
  let aborted = 0;
  for (const line of lines) {
    const code = EXIT_LINE.exec(line.trim())?.[1];
    if (code === undefined || code === "0") continue;
    stopped += 1;
    if (Number(code) === ABORT_EXIT_CODE) aborted += 1;
  }
  const outOfMemory = [...lines, ...nightLines].some((line) => OUT_OF_MEMORY.test(line));
  return { stopped, aborted, outOfMemory };
}

export interface UnstartedSessions {
  /** `tirion.error` events with no `tirion.session` event of the same `data.key`. */
  count: number;
  /** `HH:MM` of the first and the last of them, in the night's zone. */
  first: string;
  last: string;
  /** Modules of those events that ended the night parked. */
  parked: number;
  /** The first line of the first error's message, shortened; empty when none was recorded. */
  message: string;
}

const keyOf = (e: CrewEvent): string | undefined => {
  const key = e.data?.key;
  return typeof key === "string" ? key : undefined;
};

/**
 * Tirion sessions that never started: a `tirion.error` whose key has no `tirion.session` event. Null
 * when there is none. `isParked` says whether a module ended the night parked.
 */
export function unstartedSessionsOf(
  events: readonly CrewEvent[],
  isParked: (repo: string, module: string) => boolean,
  timeZone = "UTC",
): UnstartedSessions | null {
  const started = new Set(
    events.filter((e) => e.kind === "tirion.session").flatMap((e) => keyOf(e) ?? []),
  );
  const failed = events.filter((e) => {
    const key = keyOf(e);
    return e.kind === "tirion.error" && key !== undefined && !started.has(key);
  });
  const first = failed[0];
  if (first === undefined) return null;
  const times = failed.map((e) => Date.parse(e.ts)).filter((t) => !Number.isNaN(t));
  const at = hhmmIn(timeZone);
  const modules = new Set<string>();
  for (const e of failed)
    if (e.repo !== undefined && e.module !== undefined && isParked(e.repo, e.module))
      modules.add(JSON.stringify([e.repo, e.module]));
  const raw = first.data?.message;
  const line = typeof raw === "string" ? (raw.split("\n").find((l) => l.trim() !== "") ?? "") : "";
  return {
    count: failed.length,
    first: times.length === 0 ? "an unrecorded time" : at(Math.min(...times)),
    last: times.length === 0 ? "an unrecorded time" : at(Math.max(...times)),
    parked: modules.size,
    message: line === "" ? "" : shortReason(line),
  };
}

/** A repository the crew's machine could not work on: its clone or its Scout failed. */
export interface RepoFault {
  repo: string;
  /** Short reason, from the first line of the failure's message; empty when none was recorded. */
  reason: string;
}

/** Kinds that end a repository's scouting: a failure, or a report made or reused. */
const SCOUT_FAILED = "scout.failed";
const SCOUT_ENDS: ReadonlySet<string> = new Set([SCOUT_FAILED, "scout_done", "scout.reused"]);

/**
 * Repositories whose last scouting of the night failed (`scout.failed`, as when the clone fails), in
 * code unit order: a fault of the machine for that repository, which the night then skips. A later
 * report made or reused for the same repository (a restart) clears it.
 */
export function repoFaultsOf(events: readonly CrewEvent[]): RepoFault[] {
  const last = new Map<string, CrewEvent>();
  for (const e of events) {
    if (e.repo === undefined || !SCOUT_ENDS.has(e.kind)) continue;
    last.set(e.repo, e);
  }
  const faults: RepoFault[] = [];
  for (const [repo, e] of last) {
    if (e.kind !== SCOUT_FAILED) continue;
    const raw = e.data?.message;
    const line =
      typeof raw === "string" ? (raw.split("\n").find((l) => l.trim() !== "") ?? "") : "";
    faults.push({ repo, reason: line === "" ? "" : shortReason(line) });
  }
  return faults.toSorted((a, b) => compareCodeUnits(a.repo, b.repo));
}

export interface NetworkOutages {
  /** Outages: `controller.network_lost` events. */
  count: number;
  /** Milliseconds gone in all; an outage the night ended in counts up to the night's last event. */
  goneMs: number;
}

/**
 * The night's network outages (task 096), from `controller.network_lost` and
 * `controller.network_back`; null when the network was never gone.
 */
export function networkOutagesOf(events: readonly CrewEvent[]): NetworkOutages | null {
  const spans = spanTotalsOf(
    events,
    "controller.network_lost",
    "controller.network_back",
    "goneMs",
  );
  return spans === null ? null : { count: spans.count, goneMs: spans.ms };
}

export interface AccountHolds {
  /** Holds: `controller.account_refused` events. */
  count: number;
  /** Milliseconds held in all; a hold the night ended in counts up to the night's last event. */
  heldMs: number;
  /** The causes of the holds, each once, in the order they first came. */
  causes: string[];
}

/**
 * The night's holds of the model account (task 104), from `controller.account_refused` and
 * `controller.account_back`; null when the account was never refused.
 */
export function accountHoldsOf(events: readonly CrewEvent[]): AccountHolds | null {
  const spans = spanTotalsOf(
    events,
    "controller.account_refused",
    "controller.account_back",
    "heldMs",
  );
  if (spans === null) return null;
  const causes: string[] = [];
  for (const data of spans.opened) {
    const cause = typeof data.cause === "string" ? data.cause : "unknown";
    if (!causes.includes(cause)) causes.push(cause);
  }
  return { count: spans.count, heldMs: spans.ms, causes };
}

/** Dollars settled as an estimate (`tirion.settled` with `estimated: true`). */
export function estimatedUsdOf(events: readonly CrewEvent[]): number {
  let total = 0;
  for (const e of events) {
    if (e.kind !== "tirion.settled" || e.data?.estimated !== true) continue;
    const usd = e.data.usd;
    if (typeof usd === "number" && Number.isFinite(usd) && usd > 0) total += usd;
  }
  return Math.round(total * 100) / 100;
}
