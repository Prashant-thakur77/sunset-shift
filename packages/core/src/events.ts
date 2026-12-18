import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { EnvSource } from "./paths.js";
import { plainLines } from "./plain-log.js";
import { redactDeep } from "./redact.js";
import type { CrewEvent, JsonObject } from "./types.js";

/** The directory of one night's run: `<runsRoot>/<epoch>`. */
export function runDir(runsRoot: string, epoch: string): string {
  return join(runsRoot, epoch);
}

/** Whether a non-empty file ends without a newline, that is, its last line was torn by a kill. */
function endsTorn(file: string): boolean {
  if (!existsSync(file)) return false;
  const size = statSync(file).size;
  if (size === 0) return false;
  const fd = openSync(file, "r");
  try {
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}

/**
 * Appends one JSON line. A torn last line left by a kill is closed with a newline first, so it stays
 * a single unreadable line and never merges with the new record. One `appendFileSync` per record.
 */
export function appendJsonLine(file: string, record: JsonObject | CrewEvent): void {
  mkdirSync(dirname(file), { recursive: true });
  const prefix = endsTorn(file) ? "\n" : "";
  appendFileSync(file, `${prefix}${JSON.stringify(record)}\n`);
}

/** Reads a JSON-lines file. Lines that do not parse to an object (a torn line) are skipped. */
export function readJsonLines<T = JsonObject>(file: string): T[] {
  if (!existsSync(file)) return [];
  const records: T[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const value: unknown = JSON.parse(line);
      if (value !== null && typeof value === "object" && !Array.isArray(value))
        records.push(value as T);
    } catch {
      // a torn line from a killed writer
    }
  }
  return records;
}

/** One readable `night.log` line for an event. */
export function formatEvent(event: CrewEvent): string {
  const where = [event.repo, event.module].filter((part) => part !== undefined).join("/");
  const attempt = event.attempt === undefined ? "" : ` attempt ${event.attempt}`;
  const data = event.data === undefined ? "" : ` ${JSON.stringify(event.data)}`;
  return `${event.ts} ${event.agent} ${event.kind}${where === "" ? "" : ` ${where}`}${attempt}${data}`;
}

/**
 * Appends an event to `<dir>/events.jsonl` and a readable line to `<dir>/night.log`, after redacting
 * secrets (from `env`, default `process.env`, and by token shape) in every string of it.
 */
export function appendEvent(dir: string, rawEvent: CrewEvent, env: EnvSource = process.env): void {
  // Every string, keys included, is redacted before either file is written.
  const event = redactDeep(rawEvent, env);
  appendJsonLine(join(dir, "events.jsonl"), event);
  appendLogLines(join(dir, "night.log"), [formatEvent(event).replace(/\n/g, " ")]);
  appendPlainLog(dir, event, env);
}

/**
 * The plain-log write is best effort: the primary files are already written, so a failure here (disk
 * full, a formatter error) must not make the append look failed and be retried into a duplicate. The
 * failure is recorded as a `plain_log_failed` event in `events.jsonl`; if even that fails it is dropped.
 */
function appendPlainLog(dir: string, event: CrewEvent, env: EnvSource): void {
  try {
    const plain = plainLines(event, readRunTimeZone(dir));
    if (plain.length > 0) appendLogLines(join(dir, PLAIN_LOG_FILE), plain);
  } catch (error) {
    try {
      const failure = redactDeep(
        {
          ts: event.ts,
          epoch: event.epoch,
          agent: event.agent,
          kind: "plain_log_failed",
          data: {
            failedKind: event.kind,
            error: error instanceof Error ? error.message : "unknown error",
          },
        } satisfies CrewEvent,
        env,
      );
      appendJsonLine(join(dir, "events.jsonl"), failure);
    } catch {
      // nothing more can be recorded; the primary append has already succeeded
    }
  }
}

/** The plain log of a night, beside `night.log`. */
export const PLAIN_LOG_FILE = "night-shift.log";

/** The night's time zone, written by the controller so every writer of the directory agrees. */
const TIMEZONE_FILE = "timezone.txt";

export function writeRunTimeZone(dir: string, timeZone: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, TIMEZONE_FILE), `${timeZone}\n`);
}

/** The night's time zone, UTC when none was written. */
export function readRunTimeZone(dir: string): string {
  try {
    const zone = readFileSync(join(dir, TIMEZONE_FILE), "utf8").trim();
    return zone === "" ? "UTC" : zone;
  } catch {
    return "UTC";
  }
}

/** Appends lines in one write; a torn last line from a kill is closed with a newline first. */
function appendLogLines(file: string, lines: readonly string[]): void {
  const prefix = endsTorn(file) ? "\n" : "";
  appendFileSync(file, `${prefix}${lines.join("\n")}\n`);
}

/** Reads `<dir>/events.jsonl`, ignoring a torn last line. */
export function readEvents(dir: string): CrewEvent[] {
  return readJsonLines<CrewEvent>(join(dir, "events.jsonl"));
}

/**
 * The performed effects in `<dir>/effects.jsonl`, counted as `scripts/count-effects.ts` counts them:
 * `repeated` is the number of performances beyond the first of a key. The report's own email is
 * left out: it is sent after the report is built, and counting it would change the report.
 */
export function countEffects(dir: string): { total: number; repeated: number } {
  const byKey = new Map<string, number>();
  let total = 0;
  for (const line of readJsonLines(join(dir, "effects.jsonl"))) {
    if (typeof line.key !== "string") continue;
    if (line.action === "send_email") continue;
    total += 1;
    byKey.set(line.key, (byKey.get(line.key) ?? 0) + 1);
  }
  let repeated = 0;
  for (const count of byKey.values()) if (count > 1) repeated += count - 1;
  return { total, repeated };
}
