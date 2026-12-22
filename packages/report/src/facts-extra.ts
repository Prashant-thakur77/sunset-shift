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
import type {
  ApprovalLike,
  ChangeFacts,
  CheckFact,
  CheckState,
  Fact,
  MergedFact,
  PrCard,
  ProgressFact,
  RefusedAttemptFact,
} from "./facts.js";
import { codeWords, shortReason } from "./facts-needs.js";

/** A runtime move a pack makes. Packs not listed here move no runtime. */
export const PACK_MOVES: Readonly<
  Record<string, { product: string; eolProduct: string; vendor: string; from: string; to: string }>
> = {
  java17: { product: "Java", eolProduct: "Oracle JDK", vendor: "Oracle", from: "8", to: "17" },
  java21: { product: "Java", eolProduct: "Oracle JDK", vendor: "Oracle", from: "17", to: "21" },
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
 * The five most important lines of the night by a fixed priority, shown in time order: the start
 * and the end of the night, the first merge, every kill with its resume line after the start, every
 * refusal. Within a priority the earlier line comes first. A line that does not parse is never
 * picked. A kill or resume before the night started (a scout run hours before) is not counted.
 */
export function pickNightLines(lines: readonly string[], limit = 5): string[] {
  const ranked: { rank: number; index: number }[] = [];
  const isStart = (message: string) => /^night .{1,12} started/.test(message);
  const startIndex = lines.findIndex((line) => isStart(messageOf(line)));
  let firstMerge = true;
  lines.forEach((line, index) => {
    const message = messageOf(line);
    if (message.startsWith("night ended") || index === startIndex) ranked.push({ rank: 0, index });
    else if (isStart(message)) return;
    else if (message.includes("merged as") && firstMerge) {
      firstMerge = false;
      ranked.push({ rank: 1, index });
    } else if (message.startsWith("process stopped") || message.startsWith("picked up again")) {
      if (index > startIndex) ranked.push({ rank: 2, index });
    } else if (message.includes("refused")) ranked.push({ rank: 3, index });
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
      support: {
        value: eol === undefined ? null : `${move.vendor} ${titleCase(eol.support)}`,
        source: src,
      },
      eolSource: { value: eol?.source ?? null, source: src },
    });
  }
  return out;
}

/** `premier support` as `Premier Support`. */
function titleCase(words: string): string {
  return words
    .split(" ")
    .filter((w) => w !== "")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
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

/** Variables whose absence means an optional check is not configured, not that something broke. */
export const OPTIONAL_KEYS: readonly string[] = ["FI_API_KEY", "FI_SECRET_KEY"];

const baseKind = (event: CrewEvent): string => event.kind.split(".").at(-1) ?? event.kind;
const moduleKey = (repo: string, module: string): string => JSON.stringify([repo, module]);

function numberOf(data: CrewEvent["data"], key: string): number | undefined {
  const value = data?.[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The last pull request recorded for each module, by `JSON.stringify([repo, module])`. */
export function pullRequestIndex(events: readonly CrewEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of events) {
    if (e.repo === undefined || e.module === undefined) continue;
    const pr = stringOf(e.data, "pullRequest");
    if (pr !== undefined && pr !== "") out.set(moduleKey(e.repo, e.module), pr);
  }
  return out;
}

const END_STATE: Readonly<Record<string, string>> = {
  module_merged: "merged",
  module_refused: "refused",
  module_parked: "parked",
  module_skipped: "skipped",
};

/** Every attempt the Challenger refused, with the gate and reason, and how its module ended. */
export function refusedAttemptsOf(
  events: readonly CrewEvent[],
  ended: ReadonlyMap<string, { event: CrewEvent }>,
  source: string,
): RefusedAttemptFact[] {
  const out: RefusedAttemptFact[] = [];
  for (const e of events) {
    if (baseKind(e) !== "challenge_refused" || e.repo === undefined || e.module === undefined)
      continue;
    const reasons = e.data?.reasons;
    const listed = Array.isArray(reasons)
      ? reasons.filter((r): r is string => typeof r === "string")
      : [];
    const single = stringOf(e.data, "reason");
    const reason = listed.length > 0 ? listed.join(", ") : (single ?? "no reason recorded");
    const end = ended.get(moduleKey(e.repo, e.module));
    const src = `${source}#challenge_refused:${e.repo}/${e.module}`;
    out.push({
      repo: { value: e.repo, source: src },
      module: { value: e.module, source: src },
      attempt: { value: e.attempt ?? null, source: src },
      gate: { value: "Challenger", source: src },
      reason: { value: reason, source: src },
      evidence: { value: stringOf(e.data, "evidence") ?? "", source: src },
      ended: {
        value: end === undefined ? "not finished" : (END_STATE[end.event.kind] ?? "not finished"),
        source: src,
      },
    });
  }
  return out;
}

/** The codes of a refusal event: `reasons` as a list (Challenger) or a comma-joined text (gate). */
function refusalCodes(data: CrewEvent["data"]): string[] {
  const reasons = data?.reasons;
  const raw = Array.isArray(reasons)
    ? reasons.filter((r): r is string => typeof r === "string")
    : typeof reasons === "string"
      ? reasons.split(",")
      : [];
  return raw.map((r) => r.trim()).filter((r) => r !== "");
}

/**
 * What the module's last refused or failed attempt was, for an `attempt_limit` reason: `the last was
 * refused by Test count dropped` or `the last run failed: <short reason>`; null when the night's
 * events hold none. Reads `challenge_refused`, `gatekeeper.refused` and `attempt_failed`.
 */
export function lastAttemptEnd(
  events: readonly CrewEvent[],
  repo: string,
  module: string,
): string | null {
  let found: string | null = null;
  for (const e of events) {
    if (e.repo !== repo || e.module !== module) continue;
    const kind = baseKind(e);
    if (kind === "attempt_failed") {
      // The Migrator writes only `tirion failed`, which the sentence already says.
      const why = shortReason(stringOf(e.data, "reason") ?? "");
      found =
        why === "" || why === "tirion failed"
          ? "the last Tirion run failed"
          : `the last run failed: ${why}`;
    } else if (kind === "challenge_refused" || e.kind.endsWith("gatekeeper.refused")) {
      const codes = refusalCodes(e.data);
      if (codes.length > 0)
        found = `the last was refused by ${codes.map((c) => codeWords(c)).join(", ")}`;
    }
  }
  return found;
}

interface Used {
  costUsd: number | null;
  input: number | null;
  output: number | null;
}

/** Tirion's cost and tokens per module and for the night, from each attempt's `tirion_outcome`. */
export function usageOf(events: readonly CrewEvent[]): {
  total: { input: number | null; output: number | null };
  byModule: Map<string, Used>;
} {
  const add = (a: number | null, b: number | undefined): number | null =>
    b === undefined ? a : (a ?? 0) + b;
  const total = { input: null as number | null, output: null as number | null };
  const byModule = new Map<string, Used>();
  for (const e of events) {
    if (baseKind(e) !== "tirion_outcome") continue;
    const input = numberOf(e.data, "inputTokens");
    const output = numberOf(e.data, "outputTokens");
    total.input = add(total.input, input);
    total.output = add(total.output, output);
    if (e.repo === undefined || e.module === undefined) continue;
    const key = moduleKey(e.repo, e.module);
    const used = byModule.get(key) ?? { costUsd: null, input: null, output: null };
    byModule.set(key, {
      costUsd: add(used.costUsd, numberOf(e.data, "costUsd")),
      input: add(used.input, input),
      output: add(used.output, output),
    });
  }
  return { total, byModule };
}

/** One card per module that opened a pull request tonight, in module order. */
export function prCardsOf(
  events: readonly CrewEvent[],
  merged: readonly MergedFact[],
  approvals: readonly ApprovalLike[],
  epoch: string,
  prs: ReadonlyMap<string, string>,
  usage: ReturnType<typeof usageOf>,
): PrCard[] {
  const opened = new Set<string>(merged.map((m) => moduleKey(m.repo.value, m.module.value)));
  for (const e of events)
    if (baseKind(e) === "pull_request_opened" && e.repo !== undefined && e.module !== undefined)
      opened.add(moduleKey(e.repo, e.module));
  const pending = new Set(
    approvals
      .filter((a) => a.status === "pending" && a.runId === epoch)
      .map((a) => moduleKey(String(a.metadata?.repo ?? ""), String(a.metadata?.module ?? ""))),
  );
  const cards: PrCard[] = [];
  for (const key of [...opened].toSorted(compareCodeUnits)) {
    const [repo = "", module = ""] = JSON.parse(key) as string[];
    const pr = prs.get(key);
    if (pr === undefined) continue;
    const m = merged.find((x) => x.repo.value === repo && x.module.value === module);
    const src = `events#pull_request_opened:${repo}/${module}`;
    const base = m?.checks.value ?? [];
    const check = (name: string, from: string): CheckFact => ({
      name,
      state: base.find((c) => c.name === from)?.state ?? "unknown",
    });
    const granted = events.some(
      (e) =>
        e.repo === repo &&
        e.module === module &&
        ["approval_granted", "approved"].includes(baseKind(e)),
    );
    let person: CheckState = "unknown";
    if (pending.has(key)) person = "not_run";
    else if (granted) person = "passed";
    else if (m !== undefined) person = "not_applicable";
    const used = usage.byModule.get(key);
    cards.push({
      repo: { value: repo, source: src },
      module: { value: module, source: src },
      pullRequest: { value: pr, source: src },
      checks: {
        value: [
          check("SonarQube", "SonarQube"),
          check("Gitar", "Gitar"),
          check("Frozen oracle", "Oracle"),
          check("Behaviour", "Behaviour"),
          check("Release gate", "Release gate"),
          { name: "Person", state: person },
        ],
        source: src,
      },
      costUsd: { value: used?.costUsd ?? null, source: `${src}, tirion_outcome` },
      inputTokens: { value: used?.input ?? null, source: `${src}, tirion_outcome` },
      outputTokens: { value: used?.output ?? null, source: `${src}, tirion_outcome` },
    });
  }
  return cards;
}

/** `HH:MM` of a time in milliseconds, in the given zone. */
export const hhmmIn =
  (timeZone: string) =>
  (ms: number): string =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(ms));

/** The event behind the `night <epoch> started: ...` line of `night-shift.log`. */
export const NIGHT_START_KIND = "controller.planned";

/** The event the controller logs when a night ends (`runNight` in `packages/crew`). */
export const NIGHT_END_KIND = "controller.night_ended";

/** The latest parseable time of the events matching `keep`, by time and not by line order; NaN for none. */
function latestMsOf(events: readonly CrewEvent[], keep: (e: CrewEvent) => boolean): number {
  let latest = Number.NaN;
  for (const e of events) {
    if (!keep(e)) continue;
    const t = Date.parse(e.ts);
    if (!Number.isNaN(t) && (Number.isNaN(latest) || t > latest)) latest = t;
  }
  return latest;
}

/**
 * When the night ended, in milliseconds: the latest end event (a resumed night has one per run), or,
 * for a night still running or killed (no end event, or a run started after the latest one), the
 * latest event. Events appended after a final end, such as an approval the next morning or another
 * `sunset report`, do not move it. Times that do not parse are skipped; NaN for no timed event.
 */
export function nightEndMsOf(events: readonly CrewEvent[]): number {
  const lastEnd = latestMsOf(events, (e) => e.kind === NIGHT_END_KIND);
  const lastStart = latestMsOf(events, (e) => e.kind === NIGHT_START_KIND);
  const runningOrKilled =
    Number.isNaN(lastEnd) || (!Number.isNaN(lastStart) && lastStart > lastEnd);
  return runningOrKilled ? latestMsOf(events, () => true) : lastEnd;
}

/**
 * `11:46 to 11:59 UTC`: from the night's start event (the first, when there is none, such as an
 * earlier scout run) to the night's end (`nightEndMsOf`), in the given zone (UTC when none); null for
 * a night with no event.
 */
export function realWindowOf(events: readonly CrewEvent[], timeZone = "UTC"): string | null {
  const times = events.map((e) => Date.parse(e.ts)).filter((t) => !Number.isNaN(t));
  if (times.length === 0) return null;
  const started = events
    .filter((e) => e.kind === NIGHT_START_KIND)
    .map((e) => Date.parse(e.ts))
    .filter((t) => !Number.isNaN(t));
  const start = started.length > 0 ? Math.min(...started) : Math.min(...times);
  const at = hhmmIn(timeZone);
  return `${at(start)} to ${at(nightEndMsOf(events))} ${timeZone}`;
}

/**
 * `17:50` when the first event (a Scout reading repositories) came before the night's start event,
 * in the given zone; null when there is no start event or nothing came before it.
 */
export function scoutingSinceOf(events: readonly CrewEvent[], timeZone = "UTC"): string | null {
  const times = events.map((e) => Date.parse(e.ts)).filter((t) => !Number.isNaN(t));
  const started = events
    .filter((e) => e.kind === NIGHT_START_KIND)
    .map((e) => Date.parse(e.ts))
    .filter((t) => !Number.isNaN(t));
  if (started.length === 0 || times.length === 0) return null;
  const first = Math.min(...times);
  const at = hhmmIn(timeZone);
  return first < Math.min(...started) ? at(first) : null;
}

/** `Next night: 22:00 UTC, cap $12.00.`; a part the config does not give is said not to be set. */
export function nextNightOf(sources: {
  window?: { start: string; timeZone: string };
  capUsd?: number;
}): Fact<string> {
  const start =
    sources.window === undefined
      ? "start not configured"
      : `${sources.window.start} ${sources.window.timeZone}`;
  const cap = sources.capUsd === undefined ? "no cap set" : `cap $${sources.capUsd.toFixed(2)}`;
  return {
    value: `Next night: ${start}, ${cap}.`,
    source: "config/nightly.json, config/budget.json",
  };
}
