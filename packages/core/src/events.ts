import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { EnvSource } from "./paths.js";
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
  const log = join(dir, "night.log");
  const prefix = endsTorn(log) ? "\n" : "";
  appendFileSync(log, `${prefix}${formatEvent(event).replace(/\n/g, " ")}\n`);
}

/** Reads `<dir>/events.jsonl`, ignoring a torn last line. */
export function readEvents(dir: string): CrewEvent[] {
  return readJsonLines<CrewEvent>(join(dir, "events.jsonl"));
}
