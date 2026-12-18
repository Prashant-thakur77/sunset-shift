import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compareCodeUnits } from "../packages/core/src/compare.js";
import { redact } from "../packages/core/src/redact.js";

export const JOURNAL_WARNING = "OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT";

async function listFiles(dir: string): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files.toSorted(compareCodeUnits);
}

/** Files under `dir` that contain the journal warning. A missing directory has none. */
export async function findJournalWarnings(dir: string): Promise<string[]> {
  const hits: string[] = [];
  for (const file of await listFiles(dir)) {
    const text = await readFile(file, "utf8");
    if (text.includes(JOURNAL_WARNING)) hits.push(file);
  }
  return hits;
}

/** 12:00 in minutes of the day. */
const NOON = 12 * 60;

/** A line of `night-shift.log` starts with `HH:MM` and two spaces. */
const CLOCK = /^(\d{2}):(\d{2}) {2}/;

/**
 * Problems in a `night-shift.log`: a line without a time, a time out of order, a secret. The night
 * crosses midnight, so the clock may fall back once (22:00 to 05:00); a second fall is out of order.
 * A line shorter than a time is a torn line from a kill and is left alone.
 */
export function checkPlainLog(text: string): string[] {
  const problems: string[] = [];
  let previous = -1;
  let wraps = 0;
  text.split("\n").forEach((line, index) => {
    if (line === "" || line.length < 7) return;
    const where = `line ${index + 1}`;
    const match = CLOCK.exec(line);
    const hours = Number(match?.[1]);
    const minutes = Number(match?.[2]);
    if (match === null || hours > 23 || minutes > 59) {
      problems.push(`${where} has no HH:MM time`);
    } else {
      const at = hours * 60 + minutes;
      if (at < previous) {
        // Only evening (12:00 or later) to morning (before 12:00) is the midnight wrap, once.
        const isWrap = previous >= NOON && at < NOON;
        if (isWrap) wraps += 1;
        if (!isWrap || wraps > 1) problems.push(`${where} is out of order`);
      }
      previous = at;
    }
    if (redact(line) !== line) problems.push(`${where} holds a secret`);
  });
  return problems;
}

/** Files named `night-shift.log` under `dir`, with the problems of each. */
export async function findPlainLogProblems(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const file of await listFiles(dir)) {
    if (!file.endsWith("/night-shift.log")) continue;
    for (const problem of checkPlainLog(await readFile(file, "utf8")))
      out.push(`${relative(process.cwd(), file)}: ${problem}`);
  }
  return out;
}

export async function main(argv: readonly string[]): Promise<number> {
  const dir = resolve(argv[0] ?? "runs");
  const hits = await findJournalWarnings(dir);
  const problems = await findPlainLogProblems(dir);
  if (hits.length === 0 && problems.length === 0) {
    console.log(
      `check-run-logs: no ${JOURNAL_WARNING} and no night-shift.log problem under ${dir}`,
    );
    return 0;
  }
  for (const file of hits) {
    console.error(`check-run-logs: ${relative(process.cwd(), file)} contains ${JOURNAL_WARNING}`);
  }
  for (const problem of problems) console.error(`check-run-logs: ${problem}`);
  return 1;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await main(process.argv.slice(2));
}
