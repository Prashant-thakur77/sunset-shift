/**
 * Helpers of `collectFacts` for the morning report: check states, what a module changed, the hunk
 * of a refused patch, the lines of `night-shift.log`, and the progress against end of life. They
 * read only what `collectFacts` hands them, and every value they return becomes a `Fact`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_COLUMN,
  type CrewEvent,
  compareCodeUnits,
  type EolEntry,
  PLAIN_LOG_FILE,
  plainLines,
  readRunTimeZone,
} from "@sunset-shift/core";
import type { ChangeFacts, CheckFact, CheckState, Fact, ProgressFact } from "./facts.js";

/** A runtime move a pack makes. Packs not listed here move no runtime. */
export const PACK_MOVES: Readonly<
  Record<string, { product: string; eolProduct: string; from: string; to: string }>
> = {
  java17: { product: "Java", eolProduct: "Oracle JDK", from: "8", to: "17" },
  java21: { product: "Java", eolProduct: "Oracle JDK", from: "17", to: "21" },
};

const DAY_MS = 86_400_000;
const PASSED = new Set(["passed", "pass", "ok", "success", "green", "no findings", "no_findings"]);
const FAILED = new Set(["failed", "fail", "error", "red", "refused"]);

/** The state a recorded value stands for; a missing or odd value is `unknown`. */
export function checkState(value: string | undefined): CheckState {
  const word = (value ?? "").trim().toLowerCase();
  if (PASSED.has(word)) return "passed";
  if (FAILED.has(word)) return "failed";
  if (word === "not_applicable" || word === "not applicable") return "not_applicable";
  if (word === "not_run" || word === "not run") return "not_run";
  return "unknown";
}

function stringOf(data: CrewEvent["data"], key: string): string | undefined {
  const value = data?.[key];
  return typeof value === "string" ? value : undefined;
}

/** SonarQube, Gitar, Oracle, Behaviour and the release gate of a merged module, in that order. */
export function mergedChecks(data: CrewEvent["data"], source: string): Fact<CheckFact[]> {
  const row = (name: string, key: string): CheckFact => ({
    name,
    state: checkState(stringOf(data, key)),
  });
  return {
    value: [
      row("SonarQube", "gate"),
      row("Gitar", "gitar"),
      row("Oracle", "oracle"),
      row("Behaviour", "behaviour"),
      row("Release gate", "releaseGate"),
    ],
    source,
  };
}

const CHANGE_KEYS: Readonly<Record<keyof ChangeFacts, readonly string[]>> = {
  filesChanged: ["filesChanged", "files"],
  linesAdded: ["linesAdded", "added"],
  linesRemoved: ["linesRemoved", "removed"],
  testsBefore: ["testsBefore"],
  testsAfter: ["testsAfter", "tests"],
  classBefore: ["classVersionBefore"],
  classAfter: ["classVersionAfter"],
};

/** What a module changed, from the data of its events and receipts; unknown stays `null`, never 0. */
export function changesOf(
  rows: readonly (CrewEvent["data"] | Record<string, unknown>)[],
  source: string,
): ChangeFacts {
  const pick = (keys: readonly string[]): Fact<number | null> => {
    let found: number | null = null;
    for (const row of rows)
      for (const key of keys) {
        const value = row?.[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) found = value;
      }
    return { value: found, source };
  };
  return {
    filesChanged: pick(CHANGE_KEYS.filesChanged),
    linesAdded: pick(CHANGE_KEYS.linesAdded),
    linesRemoved: pick(CHANGE_KEYS.linesRemoved),
    testsBefore: pick(CHANGE_KEYS.testsBefore),
    testsAfter: pick(CHANGE_KEYS.testsAfter),
    classBefore: pick(CHANGE_KEYS.classBefore),
    classAfter: pick(CHANGE_KEYS.classAfter),
  };
}

const isDigit = (ch: string | undefined): boolean => ch !== undefined && ch >= "0" && ch <= "9";
const isNameChar = (ch: string | undefined): boolean =>
  ch !== undefined && /^[A-Za-z0-9_./-]$/.test(ch);

/** The first `File.ext:line` in an evidence line. Scanned by hand, with no backtracking. */
export function locate(evidence: string): { file: string; line: number } | undefined {
  for (let at = evidence.indexOf(":"); at > 0; at = evidence.indexOf(":", at + 1)) {
    let end = at + 1;
    while (isDigit(evidence[end])) end += 1;
    if (end === at + 1) continue;
    let start = at;
    while (start > 0 && isNameChar(evidence[start - 1])) start -= 1;
    const file = evidence.slice(start, at);
    if (file.includes(".")) return { file, line: Number(evidence.slice(at + 1, end)) };
  }
  return undefined;
}

/** The file a refused patch of a module is kept in: `<run>/patches/<repo>__<module>.patch`. */
export function patchFile(dir: string, repo: string, module: string): string {
  const safe = (part: string) => part.replace(/[^A-Za-z0-9._-]/g, "_");
  return join(dir, "patches", `${safe(repo)}__${safe(module)}.patch`);
}

export const MAX_HUNK_LINES = 12;
const MAX_HUNK_WIDTH = 200;

/** One line of a hunk: control characters become spaces, the width is bounded, the indent stays. */
function cleanHunkLine(line: string): string {
  const plain = Array.from(line, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f ? " " : ch;
  }).join("");
  return plain.length > MAX_HUNK_WIDTH ? `${plain.slice(0, MAX_HUNK_WIDTH - 1)}…` : plain;
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/** At most 12 lines of the hunk of `file` that holds new line `line`; none when there is none. */
export function hunkAround(patch: string, file: string, line: number): string[] {
  const lines = patch.split("\n");
  let current = "";
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i] ?? "";
    if (text.startsWith("+++ ")) {
      const name = text.slice(4);
      current = name.startsWith("b/") ? name.slice(2) : name;
      continue;
    }
    if (current !== file && !current.endsWith(`/${file}`)) continue;
    const header = HUNK_HEADER.exec(text);
    if (header === null) continue;
    const start = Number(header[1]);
    const length = header[2] === undefined ? 1 : Number(header[2]);
    if (line < start || line >= start + Math.max(length, 1)) continue;
    const out: string[] = [];
    for (let j = i; j < lines.length && out.length < MAX_HUNK_LINES; j += 1) {
      const next = lines[j] ?? "";
      if (j > i && (next.startsWith("@@") || next.startsWith("diff ") || next.startsWith("--- ")))
        break;
      out.push(cleanHunkLine(next));
    }
    while (out.length > 1 && out.at(-1)?.trim() === "") out.pop();
    return out;
  }
  return [];
}

/** The bounded hunk of the refused patch of a module when the run directory has it. */
export function refusedHunk(dir: string, repo: string, module: string, evidence: string): string[] {
  const where = locate(evidence);
  if (where === undefined) return [];
  const file = patchFile(dir, repo, module);
  if (!existsSync(file)) return [];
  try {
    return hunkAround(readFileSync(file, "utf8"), where.file, where.line);
  } catch {
    return [];
  }
}

/** The lines of `night-shift.log`; written from the events when the file is missing. */
export function readPlainLog(dir: string, events: readonly CrewEvent[]): string[] {
  const file = join(dir, PLAIN_LOG_FILE);
  if (existsSync(file))
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");
  const zone = readRunTimeZone(dir);
  return events.flatMap((event) => plainLines(event, zone));
}

/** The message part of a plain log line: after `HH:MM`, the agent column and two gaps. */
export function messageOf(line: string): string {
  return line.slice(5 + 2 + AGENT_COLUMN + 2);
}

/**
 * The five most important lines of the night by a fixed priority, shown in time order: the end of
 * the night, the first merge, every kill with its resume line, every refusal, the start. Within a
 * priority the earlier line comes first. A line that does not parse is never picked.
 */
export function pickNightLines(lines: readonly string[], limit = 5): string[] {
  const ranked: { rank: number; index: number }[] = [];
  let firstMerge = true;
  lines.forEach((line, index) => {
    const message = messageOf(line);
    if (message.startsWith("night ended")) ranked.push({ rank: 0, index });
    else if (message.includes("merged as") && firstMerge) {
      firstMerge = false;
      ranked.push({ rank: 1, index });
    } else if (message.startsWith("process stopped") || message.startsWith("picked up again"))
      ranked.push({ rank: 2, index });
    else if (message.includes("refused")) ranked.push({ rank: 3, index });
    else if (/^night .{1,12} started/.test(message)) ranked.push({ rank: 4, index });
  });
  return ranked
    .toSorted((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .toSorted((a, b) => a.index - b.index)
    .map((r) => lines[r.index] ?? "");
}

/** `3 h 20 min`, `45 min` or `less than a minute`. */
export function formatWait(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "less than a minute";
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? `${minutes} min` : `${hours} h ${minutes % 60} min`;
}

interface ProgressInput {
  epoch: string;
  roster: readonly { repo: string; packs: readonly string[] }[];
  events: readonly CrewEvent[];
  merged: readonly { repo: string; module?: string }[];
  eol: readonly EolEntry[];
  source: string;
}

/**
 * The progress of each runtime move the roster's packs make. Modules of a repository are counted
 * from its last `scout_done` (`modules`, and `alreadyMigrated` when the Scout knows it); done is
 * those already migrated plus the modules merged tonight.
 */
export function progressFacts(input: ProgressInput): ProgressFact[] {
  const scouted = new Map<string, { modules: number; already: number }>();
  for (const event of input.events) {
    if (event.kind.split(".").at(-1) !== "scout_done" || event.repo === undefined) continue;
    const modules = event.data?.modules;
    const already = event.data?.alreadyMigrated;
    scouted.set(event.repo, {
      modules: typeof modules === "number" ? modules : 0,
      already: typeof already === "number" ? already : 0,
    });
  }
  // The pack of a module is the `pack` on its events (`module_started`, `codemod_patch`).
  const packOf = new Map<string, string>();
  for (const event of input.events) {
    const pack = event.data?.pack;
    if (typeof pack === "string" && event.repo !== undefined && event.module !== undefined)
      packOf.set(`${event.repo}\n${event.module}`, pack);
  }
  const base = Date.parse(`${input.epoch}T00:00:00Z`);
  const out: ProgressFact[] = [];
  for (const key of Object.keys(PACK_MOVES).toSorted(compareCodeUnits)) {
    const move = PACK_MOVES[key];
    if (move === undefined) continue;
    const repos = input.roster.filter((r) => r.packs.includes(key)).map((r) => r.repo);
    const total = repos.reduce((sum, repo) => sum + (scouted.get(repo)?.modules ?? 0), 0);
    if (total === 0) continue;
    const already = repos.reduce((sum, repo) => sum + (scouted.get(repo)?.already ?? 0), 0);
    const tonight = input.merged.filter((m) => {
      if (!repos.includes(m.repo)) return false;
      const pack = m.module === undefined ? undefined : packOf.get(`${m.repo}\n${m.module}`);
      if (pack !== undefined) return pack === key;
      // No pack on record: only a repository with a single pack can own the merge.
      return input.roster.find((r) => r.repo === m.repo)?.packs.length === 1;
    }).length;
    const done = Math.min(total, already + tonight);
    const percent = Math.round((done / total) * 100);
    const eol = input.eol
      .filter(
        (e) => e.product.toLowerCase() === move.eolProduct.toLowerCase() && e.cycle === move.from,
      )
      .toSorted((a, b) => compareCodeUnits(a.endOfLife, b.endOfLife))[0];
    const src = `${input.source}, roster pack ${key}`;
    out.push({
      label: { value: `${move.product} ${move.from} → ${move.to}`, source: src },
      done: { value: done, source: src },
      total: { value: total, source: src },
      percent: { value: percent, source: src },
      cells: { value: Math.min(10, Math.floor(percent / 10)), source: src },
      endOfLife: { value: eol?.endOfLife ?? null, source: src },
      days: {
        value:
          eol === undefined
            ? null
            : Math.round((Date.parse(`${eol.endOfLife}T00:00:00Z`) - base) / DAY_MS),
        source: src,
      },
    });
  }
  return out;
}

/** The target of the first runtime move the roster makes, for example `Java 17`. */
export function targetLabel(roster: readonly { packs: readonly string[] }[]): string {
  const keys = new Set(roster.flatMap((r) => r.packs));
  const key = Object.keys(PACK_MOVES)
    .toSorted(compareCodeUnits)
    .find((k) => keys.has(k));
  const move = key === undefined ? undefined : PACK_MOVES[key];
  return move === undefined ? "the new runtime" : `${move.product} ${move.to}`;
}
