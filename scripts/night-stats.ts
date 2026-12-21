/**
 * `pnpm night:stats --runs-dir <dir> --epoch <YYYY-MM-DD> [--json] [--write-sums] [--verify]`
 *
 * Facts about a stored night from its files alone: how long it ran unattended, how much of that time
 * the crew was working, and, with `SHA256SUMS`, whether the files changed after the night.
 *
 * Without `--write-sums` or `--verify` it prints the stats of `<dir>/<epoch>/events.jsonl`. With
 * `--write-sums` it writes `<dir>/<epoch>/SHA256SUMS`; with `--verify` it checks the folder against
 * it. Both flags may be given: the sums are written, then verified.
 *
 * This is a read-only inspection of a finished night, not an agent step, so it emits no `CrewEvent`:
 * writing one into the night folder would change the very files it reports on and checksums. Every
 * failure is printed to stderr and ends in a non-zero exit code.
 *
 * `--runs-dir` must lie inside the working directory or `SUNSET_HOME`, and its path below that root may
 * hold only the characters `A-Z a-z 0-9 . _ -` in each segment. Every file the script opens is built
 * from the real night folder and names whose segments pass the same check.
 *
 * Exit codes: 0 success, 1 verification or writing the sums failed, 2 usage error, a `--runs-dir`
 * outside the allowed roots, a path outside `--runs-dir` or no events file.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { compareCodeUnits } from "../packages/core/src/compare.js";
import { sunsetHome } from "../packages/core/src/paths.js";

export const SUMS_FILE = "SHA256SUMS";
export const EVENTS_FILE = "events.jsonl";

const USAGE =
  "usage: pnpm night:stats --runs-dir <dir> --epoch <YYYY-MM-DD> [--json] [--write-sums] [--verify]";

/** The parts of a `CrewEvent` this script reads. */
export interface StoredEvent {
  ts: string;
  at: number;
  kind: string;
  agent: string;
  repo?: string;
  module?: string;
  data?: Record<string, unknown>;
}

/** Where the output goes; the tests pass their own. */
export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

const consoleIo: Io = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

/**
 * Module end kinds: the pipeline's `finish()` emits `module_${state}` for these states. The same end
 * is also emitted by other agents (`controller`, `migrator`, `characterizer`), so ends are counted per
 * module, keyed by repo + module: see `moduleOutcomes`.
 */
export const END_KINDS = [
  "module_merged",
  "module_parked",
  "module_refused",
  "module_skipped",
] as const;

/**
 * Kind names as the crew writes them. Controller events carry the `controller.` prefix in full. The
 * Gatekeeper emits `pull_request` (agent `gatekeeper`); there is no `gatekeeper.pull_request` kind,
 * so both spellings are accepted. A refused pull request ends as `module_refused`; the Challenger's
 * per-attempt `challenge_refused` is counted on its own line.
 */
const KIND = {
  planned: "controller.planned",
  ended: "controller.night_ended",
  started: "controller.started",
  moduleStarted: "module_started",
  budget: "budget_checked",
  restarted: "night_restarted",
  challengeRefused: "challenge_refused",
} as const;

function isPullRequest(event: StoredEvent): boolean {
  return (
    event.kind === "gatekeeper.pull_request" ||
    (event.kind === "pull_request" && event.agent === "gatekeeper")
  );
}

/** A line that is not a JSON object with a string `kind` and a parseable `ts` is skipped. */
export function parseEvents(text: string): { events: StoredEvent[]; skipped: number } {
  const events: StoredEvent[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      skipped += 1;
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      skipped += 1;
      continue;
    }
    const record = value as Record<string, unknown>;
    const ts = record.ts;
    const kind = record.kind;
    const at = typeof ts === "string" ? Date.parse(ts) : Number.NaN;
    if (typeof ts !== "string" || typeof kind !== "string" || Number.isNaN(at)) {
      skipped += 1;
      continue;
    }
    const event: StoredEvent = {
      ts,
      at,
      kind,
      agent: typeof record.agent === "string" ? record.agent : "",
    };
    if (typeof record.repo === "string") event.repo = record.repo;
    if (typeof record.module === "string") event.module = record.module;
    const data = record.data;
    if (typeof data === "object" && data !== null && !Array.isArray(data))
      event.data = data as Record<string, unknown>;
    events.push(event);
  }
  return { events, skipped };
}

/** `7h 00m 05s`. */
export function formatSpan(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

export interface NightStats {
  start: string;
  end: string;
  endNote?: string;
  spanMs: number;
  span: string;
  longestUnattended: { ms: number; text: string; from: string; to: string };
  restartTimes: string[];
  largestGap: { ms: number; text: string; from: string; to: string };
  /** Events whose `at` is earlier than that of the line before them, in file order. */
  outOfOrder: { count: number; first?: { ts: string; previousTs: string } };
  activeMinutes: number;
  activeShare: number;
  modules: {
    started: number;
    /** Outcomes of the started modules; they add up to `started`. */
    outcomes: Record<Outcome, number>;
    parkedReasons: { reason: string; count: number }[];
    /** Modules parked by the controller that never had `module_started`. */
    parkedBeforeStarting: number;
    parkedBeforeStartingReasons: { reason: string; count: number }[];
    /** Modules with an end event but neither `module_started` nor a controller park. */
    endedWithoutStart: number;
  };
  pullRequests: { opened: number; merged: number; refused: number };
  challengeRefusals: number;
  spendUsd: number | null;
  restarts: number;
  skippedLines: number;
}

function isEnd(kind: string): kind is (typeof END_KINDS)[number] {
  return (END_KINDS as readonly string[]).includes(kind);
}

export const OUTCOMES = ["merged", "parked", "refused", "skipped", "unfinished"] as const;
export type Outcome = (typeof OUTCOMES)[number];

interface ModuleTrack {
  /** Times of every `module_started` of the module, in file order. */
  starts: number[];
  ends: StoredEvent[];
}

function reasonOf(event: StoredEvent): string {
  const raw = event.data?.reason;
  return (typeof raw === "string" && raw !== "" ? raw : "no reason recorded").slice(0, 80);
}

function grouped(reasons: readonly string[]): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .toSorted((a, b) => b.count - a.count || compareCodeUnits(a.reason, b.reason));
}

/** The end of a started module: its last end from the pipeline, else its last end from any agent. */
function finalEnd(ends: readonly StoredEvent[]): StoredEvent | undefined {
  return ends.findLast((e) => e.agent === "pipeline") ?? ends.at(-1);
}

interface ModuleOutcomes {
  started: number;
  outcomes: Record<Outcome, number>;
  parkedReasons: string[];
  beforeStartReasons: string[];
  endedWithoutStart: number;
  intervals: [number, number][];
}

/**
 * The working segments of one module: from a `module_started` to the next restart, and from the
 * next `module_started` after it, up to `stop` (the final end, or the end of the night). Downtime
 * between a restart and the module's next start is not work.
 */
function moduleSegments(
  starts: readonly number[],
  stop: number,
  restartAts: readonly number[],
): [number, number][] {
  // A restart at the same instant as a start sorts first, so that start reopens the module.
  const marks = [
    ...starts.map((at) => ({ at, restart: false })),
    ...restartAts.map((at) => ({ at, restart: true })),
  ].toSorted((a, b) => a.at - b.at || Number(b.restart) - Number(a.restart));
  const segments: [number, number][] = [];
  let open: number | undefined;
  for (const mark of marks) {
    if (mark.at >= stop) break;
    if (!mark.restart) open ??= mark.at;
    else if (open !== undefined) {
      segments.push([open, mark.at]);
      open = undefined;
    }
  }
  if (open !== undefined) segments.push([open, stop]);
  return segments;
}

/**
 * Counts each module once, keyed by repo + module; lanes run from a start to the final end, cut at
 * every restart in `restartAts` and resumed only at the module's next start.
 */
function moduleOutcomes(
  events: readonly StoredEvent[],
  endAt: number,
  restartAts: readonly number[],
): ModuleOutcomes {
  const tracks = new Map<string, ModuleTrack>();
  for (const event of events) {
    const isStart = event.kind === KIND.moduleStarted;
    if (!isStart && !isEnd(event.kind)) continue;
    const key = `${event.repo ?? ""}\u0000${event.module ?? ""}`;
    let track = tracks.get(key);
    if (track === undefined) {
      track = { starts: [], ends: [] };
      tracks.set(key, track);
    }
    if (isStart) track.starts.push(event.at);
    else track.ends.push(event);
  }
  const result: ModuleOutcomes = {
    started: 0,
    outcomes: { merged: 0, parked: 0, refused: 0, skipped: 0, unfinished: 0 },
    parkedReasons: [],
    beforeStartReasons: [],
    endedWithoutStart: 0,
    intervals: [],
  };
  for (const track of tracks.values()) {
    if (track.starts.length === 0) {
      const park = track.ends.findLast(
        (e) => e.agent === "controller" && e.kind === "module_parked",
      );
      if (park === undefined) result.endedWithoutStart += 1;
      else result.beforeStartReasons.push(reasonOf(park));
      continue;
    }
    result.started += 1;
    const end = finalEnd(track.ends);
    if (end === undefined) {
      result.outcomes.unfinished += 1;
      result.intervals.push(...moduleSegments(track.starts, endAt, restartAts));
      continue;
    }
    const outcome = end.kind.slice("module_".length) as Outcome;
    result.outcomes[outcome] += 1;
    if (outcome === "parked") result.parkedReasons.push(reasonOf(end));
    result.intervals.push(...moduleSegments(track.starts, end.at, restartAts));
  }
  return result;
}

/** Restarts: `controller.started` after the start of the night by a process not seen before. */
function restartsOf(events: readonly StoredEvent[], startAt: number, endAt: number): StoredEvent[] {
  const seen = new Set<string>();
  const out: StoredEvent[] = [];
  for (const event of events) {
    if (event.kind !== KIND.started) continue;
    const pid = event.data?.pid;
    const id = typeof pid === "number" || typeof pid === "string" ? String(pid) : undefined;
    const fresh = id === undefined || !seen.has(id);
    if (id !== undefined) seen.add(id);
    if (fresh && event.at > startAt && event.at <= endAt) out.push(event);
  }
  return out;
}

/** The total length of the union of the intervals. */
function unionMs(intervals: [number, number][]): number {
  const sorted = intervals.filter(([a, b]) => b > a).toSorted((x, y) => x[0] - y[0]);
  let total = 0;
  let current: [number, number] | undefined;
  for (const [a, b] of sorted) {
    if (current === undefined || a > current[1]) {
      if (current !== undefined) total += current[1] - current[0];
      current = [a, b];
    } else if (b > current[1]) {
      current[1] = b;
    }
  }
  if (current !== undefined) total += current[1] - current[0];
  return total;
}

/**
 * Counts the events, in file order, whose `at` is earlier than the `at` of the event just before
 * them; equal times are in order. `first` names the first such step back.
 */
export function outOfOrderOf(events: readonly StoredEvent[]): NightStats["outOfOrder"] {
  const result: NightStats["outOfOrder"] = { count: 0 };
  for (let i = 1; i < events.length; i += 1) {
    const previous = events[i - 1];
    const event = events[i];
    if (previous === undefined || event === undefined || event.at >= previous.at) continue;
    result.count += 1;
    result.first ??= { ts: event.ts, previousTs: previous.ts };
  }
  return result;
}

/** Stats of a night; `events` is not empty and in file order. */
export function computeStats(events: readonly StoredEvent[], skippedLines = 0): NightStats {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) throw new Error("no events");
  const startEvent = events.find((e) => e.kind === KIND.planned) ?? first;
  const endedEvent = events.findLast((e) => e.kind === KIND.ended);
  const endEvent = endedEvent ?? last;
  const startAt = startEvent.at;
  const endAt = Math.max(endEvent.at, startAt);

  const restarts = restartsOf(events, startAt, endAt);
  const cuts = [startAt, ...restarts.map((e) => e.at), endAt];
  let longest = { ms: 0, from: startAt, to: startAt };
  for (let i = 1; i < cuts.length; i += 1) {
    const a = cuts[i - 1] ?? startAt;
    const b = cuts[i] ?? endAt;
    if (b - a > longest.ms) longest = { ms: b - a, from: a, to: b };
  }

  // Gaps only between events within start..end; earlier or later lines are not part of the night.
  const inNight = events.filter((e) => e.at >= startAt && e.at <= endAt);
  let gap = { ms: 0, from: startEvent.ts, to: startEvent.ts };
  for (let i = 1; i < inNight.length; i += 1) {
    const a = inNight[i - 1];
    const b = inNight[i];
    if (a === undefined || b === undefined) continue;
    if (b.at - a.at > gap.ms) gap = { ms: b.at - a.at, from: a.ts, to: b.ts };
  }

  const modules = moduleOutcomes(
    events,
    endAt,
    restarts.map((e) => e.at),
  );
  let opened = 0;
  let challengeRefusals = 0;
  // The last `budget_checked` spend is only the fallback: runs settle after it, so the spend of the
  // last `controller.night_ended` event, when numeric, is the night's final spend.
  let budgetSpend: number | null = null;
  let endedSpend: number | null = null;
  let nightRestarts = 0;
  for (const event of events) {
    if (isPullRequest(event)) {
      opened += 1;
    } else if (event.kind === KIND.challengeRefused) {
      challengeRefusals += 1;
    } else if (event.kind === KIND.budget) {
      const spent = event.data?.spentUsd;
      if (typeof spent === "number" && Number.isFinite(spent)) budgetSpend = spent;
    } else if (event.kind === KIND.ended) {
      const spent = event.data?.spentUsd;
      if (typeof spent === "number" && Number.isFinite(spent)) endedSpend = spent;
    } else if (event.kind === KIND.restarted) {
      nightRestarts += 1;
    }
  }
  const clipped = modules.intervals.map(([a, b]): [number, number] => [
    Math.max(a, startAt),
    Math.min(b, endAt),
  ]);
  const activeMs = unionMs(clipped);
  const spanMs = endAt - startAt;

  const stats: NightStats = {
    start: startEvent.ts,
    end: endEvent.ts,
    spanMs,
    span: formatSpan(spanMs),
    longestUnattended: {
      ms: longest.ms,
      text: formatSpan(longest.ms),
      from: new Date(longest.from).toISOString(),
      to: new Date(longest.to).toISOString(),
    },
    restartTimes: restarts.map((e) => e.ts),
    largestGap: { ...gap, text: formatSpan(gap.ms) },
    outOfOrder: outOfOrderOf(events),
    activeMinutes: Math.round((activeMs / 60_000) * 10) / 10,
    activeShare: spanMs === 0 ? 0 : Math.round((activeMs / spanMs) * 1000) / 10,
    modules: {
      started: modules.started,
      outcomes: modules.outcomes,
      parkedReasons: grouped(modules.parkedReasons),
      parkedBeforeStarting: modules.beforeStartReasons.length,
      parkedBeforeStartingReasons: grouped(modules.beforeStartReasons),
      endedWithoutStart: modules.endedWithoutStart,
    },
    pullRequests: {
      opened,
      merged: modules.outcomes.merged,
      refused: modules.outcomes.refused,
    },
    challengeRefusals,
    spendUsd: endedSpend ?? budgetSpend,
    restarts: nightRestarts,
    skippedLines,
  };
  if (endedEvent === undefined) stats.endNote = "(no night_ended event)";
  return stats;
}

export function formatStats(stats: NightStats): string[] {
  const lines = [
    `start: ${stats.start}`,
    `end: ${stats.end}${stats.endNote === undefined ? "" : ` ${stats.endNote}`}`,
    `span: ${stats.span}`,
    `longest unattended stretch: ${stats.longestUnattended.text} (${stats.longestUnattended.from} to ${stats.longestUnattended.to})`,
    `restart times: ${stats.restartTimes.length === 0 ? "none" : stats.restartTimes.join(", ")}`,
    `largest gap: ${stats.largestGap.text} (${stats.largestGap.from} to ${stats.largestGap.to})`,
    stats.outOfOrder.first === undefined
      ? "timestamps in order: yes"
      : `timestamps out of order: ${stats.outOfOrder.count} (first ${stats.outOfOrder.first.ts}, after ${stats.outOfOrder.first.previousTs})`,
    `active minutes: ${stats.activeMinutes} (${stats.activeShare}% of the span)`,
    `modules: ${stats.modules.started} started (${OUTCOMES.map((k) => `${stats.modules.outcomes[k]} ${k}`).join(", ")}); ${stats.modules.parkedBeforeStarting} parked before starting`,
  ];
  for (const { reason, count } of stats.modules.parkedReasons)
    lines.push(`  parked ${count}x: ${reason}`);
  for (const { reason, count } of stats.modules.parkedBeforeStartingReasons)
    lines.push(`  parked before starting ${count}x: ${reason}`);
  if (stats.modules.endedWithoutStart > 0)
    lines.push(`  ended without module_started: ${stats.modules.endedWithoutStart}`);
  lines.push(
    `pull requests opened: ${stats.pullRequests.opened}`,
    `pull requests merged: ${stats.pullRequests.merged}`,
    `pull requests refused: ${stats.pullRequests.refused}`,
    `challenger refusals: ${stats.challengeRefusals}`,
    `spend: ${stats.spendUsd === null ? "not recorded" : `$${stats.spendUsd.toFixed(2)}`}`,
    `restarts: ${stats.restarts}`,
  );
  if (stats.skippedLines > 0) lines.push(`unreadable lines skipped: ${stats.skippedLines}`);
  return lines;
}

/** One path segment the script may join to a folder: `A-Z a-z 0-9 . _ -` only, never `.` or `..`. */
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

export function isSafeSegment(segment: string): boolean {
  return segment !== "." && segment !== ".." && SAFE_SEGMENT.test(segment);
}

/** The segments of `name` split on `separator` when every one is safe, else undefined. */
function checkedSegments(name: string, separator: string): string[] | undefined {
  const segments = name.split(separator);
  return segments.every(isSafeSegment) ? segments : undefined;
}

/** `dir` joined with the checked `/`-separated `name`; a name failing the segment check throws. */
function inFolder(dir: string, name: string): string {
  const segments = checkedSegments(name, "/");
  if (segments === undefined) throw new Error(`refusing to open ${JSON.stringify(name)}`);
  return join(dir, ...segments);
}

interface Listing {
  files: string[];
  /** Symbolic links: entries in their own right, never followed and never hashed. */
  links: string[];
  /** Entries whose name fails the segment check: never opened, never hashed. */
  unsafe: string[];
}

/**
 * Every file, symlink and unsafe name under `dir`, as `/`-separated paths relative to it, sorted by
 * code unit.
 */
async function listFiles(dir: string, prefix = ""): Promise<Listing> {
  const target = prefix === "" ? dir : inFolder(dir, prefix);
  const files: string[] = [];
  const links: string[] = [];
  const unsafe: string[] = [];
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (!isSafeSegment(entry.name)) unsafe.push(rel);
    else if (entry.isSymbolicLink()) links.push(rel);
    else if (entry.isDirectory()) {
      const inner = await listFiles(dir, rel);
      files.push(...inner.files);
      links.push(...inner.links);
      unsafe.push(...inner.unsafe);
    } else if (entry.isFile()) files.push(rel);
  }
  return {
    files: files.toSorted(compareCodeUnits),
    links: links.toSorted(compareCodeUnits),
    unsafe: unsafe.toSorted(compareCodeUnits),
  };
}

/** The SHA-256 of the file `name` inside `dir`; a name failing the segment check throws first. */
function hashFile(dir: string, name: string): Promise<string> {
  const file = inFolder(dir, name);
  return new Promise((done, fail) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", fail)
      .on("end", () => done(hash.digest("hex")));
  });
}

/**
 * Hashes of every file in the epoch folder except `SHA256SUMS`, keyed by relative path, and the
 * symlinks and unsafe names found there.
 */
export async function hashFolder(
  dir: string,
): Promise<{ sums: Map<string, string>; links: string[]; unsafe: string[] }> {
  const { files, links, unsafe } = await listFiles(dir);
  const sums = new Map<string, string>();
  for (const rel of files) {
    if (rel === SUMS_FILE) continue;
    sums.set(rel, await hashFile(dir, rel));
  }
  return { sums, links, unsafe };
}

/** True when `child` lies strictly inside `parent`; both are absolute. */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * A path from a `SHA256SUMS` line is accepted only when it is relative, has no `..` segment after
 * normalizing, and resolves inside `root`.
 */
export function isSafeSumPath(path: string, root: string): boolean {
  if (isAbsolute(path)) return false;
  if (normalize(path).split("/").includes("..")) return false;
  const base = resolve(root);
  return isInside(base, resolve(base, path));
}

/** One `sha256sum` line; a name with a backslash or newline is escaped as `sha256sum` does. */
export function sumLine(hash: string, path: string): string {
  if (!path.includes("\\") && !path.includes("\n")) return `${hash}  ${path}`;
  return `\\${hash}  ${path.replaceAll("\\", "\\\\").replaceAll("\n", "\\n")}`;
}

function unescapePath(path: string): string {
  return path.replaceAll(/\\(\\|n)/g, (_all, c: string) => (c === "n" ? "\n" : "\\"));
}

/**
 * Reads a `sha256sum` file; accepts the text (`  `) and binary (` *`) separators. A line whose path
 * fails `isSafeSumPath` against `root` is a bad line.
 */
export function parseSums(text: string, root = "."): { sums: Map<string, string>; bad: number } {
  const sums = new Map<string, string>();
  let bad = 0;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const escaped = line.startsWith("\\");
    const body = escaped ? line.slice(1) : line;
    const hash = body.slice(0, 64);
    const sep = body.slice(64, 66);
    const path = body.slice(66);
    if (!/^[0-9a-f]{64}$/.test(hash) || (sep !== "  " && sep !== " *") || path === "") {
      bad += 1;
      continue;
    }
    const name = escaped ? unescapePath(path) : path;
    if (!isSafeSumPath(name, root)) {
      bad += 1;
      continue;
    }
    sums.set(name, hash);
  }
  return { sums, bad };
}

/**
 * Writes `SHA256SUMS` for the real night folder `dir` returned by `resolveNight`. A folder holding a
 * symlink or a name failing the segment check is refused and nothing is written.
 */
export async function writeSums(
  dir: string,
): Promise<{ written: number } | { links: string[]; unsafe: string[] }> {
  const { sums, links, unsafe } = await hashFolder(dir);
  if (links.length > 0 || unsafe.length > 0) return { links, unsafe };
  const lines = [...sums.entries()].map(([path, hash]) => sumLine(hash, path));
  await writeFile(inFolder(dir, SUMS_FILE), lines.length === 0 ? "" : `${lines.join("\n")}\n`);
  return { written: sums.size };
}

export interface VerifyResult {
  files: number;
  missing: string[];
  added: string[];
  changed: string[];
  badLines: number;
}

/**
 * Checks the real night folder `dir` against its `SHA256SUMS`. A sums line whose name fails the
 * segment check is a bad line; a symlink or an unsafe name in the folder is reported as added.
 */
export async function verifySums(dir: string): Promise<VerifyResult> {
  const parsed = parseSums(await readFile(inFolder(dir, SUMS_FILE), "utf8"), dir);
  const expected = new Map<string, string>();
  let bad = parsed.bad;
  for (const [path, hash] of parsed.sums) {
    if (checkedSegments(path, "/") === undefined) bad += 1;
    else expected.set(path, hash);
  }
  const { sums: actual, links, unsafe } = await hashFolder(dir);
  const linkSet = new Set([...links, ...unsafe]);
  const missing: string[] = [];
  const changed: string[] = [];
  for (const [path, hash] of expected) {
    const now = actual.get(path);
    // A symlink is reported as added, never also as missing.
    if (now === undefined) {
      if (!linkSet.has(path)) missing.push(path);
    } else if (now !== hash) changed.push(path);
  }
  const added = [...[...actual.keys()].filter((path) => !expected.has(path)), ...linkSet];
  return {
    files: expected.size,
    missing: missing.toSorted(compareCodeUnits),
    added: added.toSorted(compareCodeUnits),
    changed: changed.toSorted(compareCodeUnits),
    badLines: bad,
  };
}

/** The text of the file `name` inside `dir`, or undefined; an unsafe name throws first. */
async function readEventsFile(dir: string, name: string): Promise<string | undefined> {
  const file = inFolder(dir, name);
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

const EPOCH = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The night folder name for `epoch` when it is `YYYY-MM-DD` naming a real calendar date, else
 * undefined. The name is rebuilt from the parsed numbers, so the argument string never reaches a path.
 * `Date.UTC` maps years 0-99 to 1900-1999, so those years are refused.
 */
export function epochFolder(epoch: string): string | undefined {
  const match = EPOCH.exec(epoch);
  if (match === null) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return undefined;
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${String(year).padStart(4, "0")}-${mm}-${dd}`;
}

/** `YYYY-MM-DD` naming a real calendar date. */
export function isEpoch(epoch: string): boolean {
  return epochFolder(epoch) !== undefined;
}

export type NightFolder = { ok: true; dir: string } | { ok: false; message: string };

export const RUNS_DIR_OUTSIDE = "--runs-dir must be inside the working directory or SUNSET_HOME";

/** The message for a `--runs-dir` folder name that fails the segment check. */
export function unsafeSegmentMessage(segment: string): string {
  return `--runs-dir has a folder name with characters other than A-Z a-z 0-9 . _ -: ${JSON.stringify(segment)}`;
}

/**
 * The roots a `--runs-dir` may lie in: the working directory (the repository's `runs/`) and
 * `SUNSET_HOME`, each passed through `realpath` once per call. A root that does not exist is left out.
 */
async function allowedRoots(): Promise<string[]> {
  const roots: string[] = [];
  for (const root of [process.cwd(), sunsetHome()]) {
    const real = await realpath(root).catch(() => undefined);
    if (real !== undefined) roots.push(real);
  }
  return roots;
}

/**
 * The first root that `target` lies in or equals, with the path of `target` relative to it. The
 * deepest root is tried first, so a `SUNSET_HOME` inside the working directory (or a worktree inside
 * `SUNSET_HOME`) gives the shortest relative path to check.
 */
function pickRoot(
  roots: readonly string[],
  target: string,
): { root: string; rel: string } | undefined {
  for (const root of roots.toSorted((a, b) => b.length - a.length)) {
    const rel = relative(root, target);
    if (!isAbsolute(rel) && !rel.split(sep).includes("..")) return { root, rel };
  }
  return undefined;
}

/** The real path of `path` when it is an existing directory, else undefined. */
async function realDirectory(path: string): Promise<string | undefined> {
  const real = await realpath(path).catch(() => undefined);
  if (real === undefined) return undefined;
  const info = await stat(real).catch(() => undefined);
  return info?.isDirectory() === true ? real : undefined;
}

/**
 * The one check every file access goes through. `epoch` is a calendar date; `runsDir` lies inside an
 * allowed real root and every segment of its path below that root passes the segment check; the runs
 * dir is rebuilt from that root and those segments, so the argument itself never reaches a file call.
 * The real runs dir must stay inside the real root and the real night folder inside the real runs
 * dir. Returns the real night folder, the only path later file calls start from.
 */
export async function resolveNight(runsDir: string, epoch: string): Promise<NightFolder> {
  const folder = epochFolder(epoch);
  if (folder === undefined)
    return { ok: false, message: "--epoch must be a real date as YYYY-MM-DD" };
  const picked = pickRoot(await allowedRoots(), resolve(runsDir));
  if (picked === undefined) return { ok: false, message: RUNS_DIR_OUTSIDE };
  const segments = picked.rel === "" ? [] : checkedSegments(picked.rel, sep);
  if (segments === undefined) {
    const bad = picked.rel.split(sep).find((segment) => !isSafeSegment(segment)) ?? picked.rel;
    return { ok: false, message: unsafeSegmentMessage(bad) };
  }
  const runsPath = join(picked.root, ...segments);
  const realRuns = await realDirectory(runsPath);
  if (realRuns === undefined)
    return { ok: false, message: `--runs-dir is not a directory: ${runsPath}` };
  if (realRuns !== picked.root && !isInside(picked.root, realRuns))
    return { ok: false, message: RUNS_DIR_OUTSIDE };
  const night = join(runsPath, folder);
  const realNight = await realDirectory(night);
  if (realNight === undefined) return { ok: false, message: `no night folder at ${night}` };
  if (!isInside(realRuns, realNight))
    return { ok: false, message: `night folder ${night} is outside --runs-dir` };
  return { ok: true, dir: realNight };
}

/** The message for a failed `--verify`; only a missing `SHA256SUMS` sends the operator to write it. */
function verifyFailure(error: unknown, sumsPath: string): string {
  const failure = error as NodeJS.ErrnoException;
  if (failure.code === "ENOENT" && failure.path === sumsPath)
    return `night-stats: cannot read ${sumsPath}; run with --write-sums first`;
  const file = typeof failure.path === "string" ? failure.path : sumsPath;
  return `night-stats: cannot read ${file}: ${failure.message}`;
}

export async function main(argv: readonly string[], io: Io = consoleIo): Promise<number> {
  let values: {
    "runs-dir"?: string;
    epoch?: string;
    json?: boolean;
    "write-sums"?: boolean;
    verify?: boolean;
  };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        "runs-dir": { type: "string" },
        epoch: { type: "string" },
        json: { type: "boolean" },
        "write-sums": { type: "boolean" },
        verify: { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    io.err(`night-stats: ${(error as Error).message}`);
    io.err(USAGE);
    return 2;
  }
  const runsDir = values["runs-dir"];
  const epoch = values.epoch;
  if (runsDir === undefined || epoch === undefined) {
    io.err("night-stats: --runs-dir and --epoch <YYYY-MM-DD> are required");
    io.err(USAGE);
    return 2;
  }
  const night = await resolveNight(runsDir, epoch);
  if (!night.ok) {
    io.err(`night-stats: ${night.message}`);
    io.err(USAGE);
    return 2;
  }
  const dir = night.dir;
  const json = values.json === true;
  const sumsPath = join(dir, SUMS_FILE);

  if (values["write-sums"] === true || values.verify === true) {
    if (values["write-sums"] === true) {
      let written: Awaited<ReturnType<typeof writeSums>>;
      try {
        written = await writeSums(dir);
      } catch (error) {
        io.err(`night-stats: cannot write ${sumsPath}: ${(error as Error).message}`);
        return 1;
      }
      if ("links" in written) {
        for (const link of written.links) io.err(`symlink: ${link}`);
        for (const name of written.unsafe) io.err(`unsafe name: ${name}`);
        io.err(
          `night-stats: refusing to write ${SUMS_FILE} for a folder holding symlinks or unsafe names`,
        );
        return 1;
      }
      if (!json) io.out(`wrote ${sumsPath} with ${written.written} files`);
    }
    if (values.verify !== true) {
      if (json) io.out(JSON.stringify({ written: sumsPath }));
      return 0;
    }
    let result: VerifyResult;
    try {
      result = await verifySums(dir);
    } catch (error) {
      io.err(verifyFailure(error, sumsPath));
      return 1;
    }
    const ok =
      result.missing.length === 0 &&
      result.added.length === 0 &&
      result.changed.length === 0 &&
      result.badLines === 0;
    if (json) io.out(JSON.stringify({ ok, ...result }));
    else {
      for (const path of result.missing) io.err(`missing: ${path}`);
      for (const path of result.added) io.err(`added: ${path}`);
      for (const path of result.changed) io.err(`changed: ${path}`);
      if (result.badLines > 0) io.err(`unreadable ${SUMS_FILE} lines: ${result.badLines}`);
      if (ok) io.out(`all ${result.files} files match`);
    }
    return ok ? 0 : 1;
  }

  const eventsPath = join(dir, EVENTS_FILE);
  const text = await readEventsFile(dir, EVENTS_FILE);
  if (text === undefined) {
    io.err(`night-stats: no events file at ${eventsPath}`);
    return 2;
  }
  const { events, skipped } = parseEvents(text);
  if (events.length === 0) {
    io.err(`night-stats: no events in ${eventsPath}`);
    return 2;
  }
  const stats = computeStats(events, skipped);
  if (json) io.out(JSON.stringify(stats));
  else for (const line of formatStats(stats)) io.out(line);
  return 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await main(process.argv.slice(2));
}
