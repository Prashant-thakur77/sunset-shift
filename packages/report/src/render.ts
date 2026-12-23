/**
 * The report is written from templates over `NightFacts`. HTML, plain text and the chat version all
 * come from one `Report`, so they cannot disagree. Text that came from a target repository or a
 * model is cleaned (no control characters, bounded length) and, in HTML, escaped. A model may only
 * rephrase the summary line, under the numbers check of `chooseSummary`.
 */
import { createHash } from "node:crypto";
import { goneText } from "@sunset-shift/core";
import {
  CHAT_NEEDS_LIMIT,
  type CheckFact,
  type CheckState,
  type EvalFact,
  type NeedItem,
  type NightFacts,
  numbersIn,
  type ProgressFact,
} from "./facts.js";
import { formatWait, OPTIONAL_KEYS } from "./facts-extra.js";
import {
  ABORT_EXIT_CODE,
  type AccountHolds,
  type NetworkOutages,
  type RepoFault,
  type SupervisorExits,
  type UnstartedSessions,
} from "./facts-machine.js";
import {
  APPROVAL_GROUP,
  COST_CAP_GROUP,
  costCapLine,
  groupByCause,
  groupSkipped,
  reasonAfterCode,
  shortHashes,
  shortName,
  shortReason,
} from "./facts-needs.js";
import { hidePathsInWord, isLocalPath, localPathSpan } from "./local-path.js";

/** A check of a merged module as shown: the symbol and its words, for text and HTML alike. */
export interface CheckChip {
  name: string;
  state: CheckState;
  symbol: string;
  word: string;
}

export type Block =
  | { type: "text"; text: string }
  | {
      /** One cause of "Needs you": its heading with the count, what it means, the shared action. */
      type: "needs";
      /** False for a group that waits for nobody, such as skipped modules; unset means true. */
      waiting?: boolean;
      heading: string;
      meaning: string | null;
      action: string | null;
      /** One short line per item; `action` only when it differs from the group's. */
      items: { text: string; action: string | null; links: { label: string; url: string }[] }[];
    }
  | { type: "log"; text: string }
  | {
      type: "card";
      title: string;
      pullRequest: string;
      checks: CheckChip[];
      usage: string;
    }
  | {
      type: "merged";
      title: string;
      pullRequest: string;
      changed: string;
      receipt: string | null;
    }
  | { type: "caught"; title: string; check: string; evidence: string; hunk: string[] }
  | {
      type: "progress";
      label: string;
      counts: string;
      percent: number;
      cells: number;
      eol: string | null;
    };

export interface Section {
  heading: string;
  blocks: Block[];
}

export interface Report {
  /** Greeting and the one line. */
  greeting: string;
  /** The plain sentence a person can act on. */
  verdict: string;
  summary: string;
  sections: Section[];
  /** When the next night starts and its cap. */
  closing: string;
  chat: string[];
  /** Where the report is posted as a GitHub issue, once it is. */
  issueUrl?: string;
}

export interface RenderedReport {
  html: string;
  text: string;
  /** GitHub Markdown, the body of the night's issue. */
  markdown: string;
  chat: string;
  /** SHA-256 of the HTML and the text, for the email key. */
  hash: string;
}

const MAX_LINE = 300;

function strip(value: string): string {
  return Array.from(value, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f ? " " : ch;
  }).join("");
}

function bound(line: string): string {
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;
}

/** One line with no control characters, at most `MAX_LINE` characters. */
export function clean(value: string): string {
  return bound(strip(value).split(" ").filter(Boolean).join(" "));
}

/** Like `clean`, but the spacing inside the line stays (for log lines). */
function cleanKeep(value: string): string {
  return bound(strip(value));
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

const usd = (value: number) => `$${value.toFixed(2)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * `the Challenger refused 2 attempts, then the module parked`; empty when no attempt was refused.
 */
function attemptClause(facts: NightFacts): string {
  const attempts = facts.refusedAttempts;
  if (attempts.length === 0) return "";
  const tally = new Map<string, number>();
  for (const a of attempts) tally.set(a.ended.value, (tally.get(a.ended.value) ?? 0) + 1);
  const then = [...tally.entries()]
    .filter(([state]) => state !== "refused")
    .toSorted((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const modules = new Set(attempts.map((a) => place(a))).size;
  const first = then[0];
  let tail = "";
  if (first !== undefined && then.length === 1)
    tail = `, then the ${modules === 1 ? "module" : "modules"} ${first[0]}`;
  else if (then.length > 1) tail = `, then ${then.map(([s, n]) => `${n} ${s}`).join(", ")}`;
  return `the Challenger refused ${plural(attempts.length, "attempt")}${tail}`;
}

/**
 * The summary line from the template. It names only the end states that are not zero, then the
 * Challenger's refused attempts.
 */
export function templateSummary(facts: NightFacts): string {
  const { merged, refused, parked, skipped } = facts.counts;
  const epoch = facts.epoch.value;
  const states: string[] = [];
  if (refused.value > 0) states.push(`${plural(refused.value, "module")} refused`);
  if (parked.value > 0) states.push(`${parked.value} parked`);
  if (skipped.value > 0) states.push(`${skipped.value} skipped`);
  const rest = [states.join(", "), attemptClause(facts)].filter((p) => p !== "").join("; ");
  if (merged.value === 0)
    return rest === "" ? `Nothing merged on ${epoch}.` : `Nothing merged on ${epoch}: ${rest}.`;
  return rest === ""
    ? `Merged ${merged.value} on ${epoch}.`
    : `Merged ${merged.value} on ${epoch}; ${rest}.`;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  const left = a.toSorted((x, y) => x - y);
  const right = b.toSorted((x, y) => x - y);
  return left.length === right.length && left.every((n, i) => n === right[i]);
}

export interface SummaryChoice {
  line: string;
  source: "template" | "model";
  /** Why a model's line was not used. */
  rejected?: string;
}

/**
 * A model may rephrase the summary line. Its line is used only when it holds exactly the numbers
 * of the template line, as a multiset. Any other result, or an error, gives the template line.
 */
export async function chooseSummary(
  facts: NightFacts,
  rephrase?: (line: string) => Promise<string>,
): Promise<SummaryChoice> {
  const template = clean(templateSummary(facts));
  if (rephrase === undefined) return { line: template, source: "template" };
  let candidate: string;
  try {
    candidate = clean(await rephrase(template));
  } catch (error) {
    return {
      line: template,
      source: "template",
      rejected: `the rephrasing failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (candidate === "")
    return { line: template, source: "template", rejected: "the line was empty" };
  if (!sameNumbers(numbersIn(candidate), numbersIn(template)))
    return {
      line: template,
      source: "template",
      rejected: "the numbers in the line differ from the facts",
    };
  return { line: candidate, source: "model" };
}

/**
 * One plain sentence to act on, from the facts: what merged, what needs a person, and how many
 * modules the approvals would let go on.
 */
export function verdictLine(facts: NightFacts): string {
  const merged = facts.counts.merged.value;
  const items = facts.needItems;
  const approvals = items.filter((i) => i.approval.value);
  const unblocked = approvals.reduce((sum, i) => sum + 1 + i.blocks.value.length, 0);
  if (merged === 0 && items.length === 0) return "Verdict: nothing merged and nothing needs you.";
  if (merged === 0) {
    if (approvals.length === 0)
      return `Verdict: nothing is ready to merge; ${plural(items.length, "thing")} need${items.length === 1 ? "s" : ""} you, see below.`;
    const others = items.length - approvals.length;
    const more =
      others === 0
        ? ""
        : `, and ${others} more ${others === 1 ? "thing needs" : "things need"} you`;
    return `Verdict: nothing is ready to merge; ${plural(approvals.length, "approval")} would let ${plural(unblocked, "module")} go on${more}.`;
  }
  const done = `${plural(merged, "module")} merged`;
  if (items.length === 0) return `Verdict: ${done}; nothing needs you.`;
  return `Verdict: ${done}; ${plural(items.length, "thing")} need${items.length === 1 ? "s" : ""} you.`;
}

/** `1,732`: thousands grouped with commas, by hand so no locale is involved. */
export function withCommas(n: number): string {
  const digits = String(Math.abs(Math.trunc(n)));
  const parts: string[] = [];
  for (let end = digits.length; end > 0; end -= 3)
    parts.unshift(digits.slice(Math.max(0, end - 3), end));
  return `${n < 0 ? "-" : ""}${parts.join(",")}`;
}

/** `2.4M`, `31K` or the plain count. */
export function tokenText(n: number): string {
  const thousands = Math.round(n / 1_000);
  if (n >= 1_000_000 || thousands >= 1_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${thousands}K`;
  return String(n);
}

/** `Tokens: 2.4M input, 31K output (Tirion)`; null when no attempt recorded them. */
function tokensLine(input: number | null, output: number | null): string | null {
  if (input === null && output === null) return null;
  const part = (n: number | null, word: string) =>
    n === null ? `${word} not recorded` : `${tokenText(n)} ${word}`;
  return `${part(input, "input")}, ${part(output, "output")} (Tirion)`;
}

const SYMBOLS: Readonly<Record<CheckState, { symbol: string; word: string }>> = {
  passed: { symbol: "✓", word: "passed" },
  failed: { symbol: "✗", word: "failed" },
  not_applicable: { symbol: "–", word: "not applicable" },
  not_run: { symbol: "–", word: "not run" },
  unknown: { symbol: "?", word: "not known" },
};

function chipOf(check: CheckFact): CheckChip {
  return { name: check.name, state: check.state, ...SYMBOLS[check.state] };
}

/** `SonarQube ✓  Gitar ✓  Oracle ?  Behaviour –  Release gate ✓`. */
export function checkRow(checks: readonly CheckChip[]): string {
  return checks.map((c) => `${c.name} ${c.symbol}`).join("  ");
}

/** The one line that stands for a row of checks when none was recorded for the pull request. */
export const NO_CHECKS_LINE = "No check results recorded for this pull request.";

/** Whether a pull request's checks are all `unknown`: nothing was recorded for it. */
export function noChecksRecorded(checks: readonly CheckChip[]): boolean {
  return checks.length > 0 && checks.every((c) => c.state === "unknown");
}

/** The same row in words, for a reader that cannot see the symbols. */
export function checkWords(checks: readonly CheckChip[]): string {
  return checks.map((c) => `${c.name} ${c.word}`).join(", ");
}

/** The bar of ten cells. */
export function barOf(cells: number): string {
  const filled = Math.max(0, Math.min(10, cells));
  return "▰".repeat(filled) + "▱".repeat(10 - filled);
}

function place(p: { repo: { value: string }; module: { value: string } }): string {
  return [p.repo.value, p.module.value].filter((part) => part !== "").join("/");
}

/** Greeting and the one line. */
export function greetingLine(facts: NightFacts): string {
  const g = facts.greeting;
  const scouting =
    facts.scoutingSince.value === null ? "" : `; scouting from ${facts.scoutingSince.value}`;
  const when =
    g.window.value === null ? "While you slept" : `While you slept (${g.window.value}${scouting})`;
  const moved = g.moved.value;
  const main =
    moved === 0
      ? `${when}, nothing was merged`
      : `${when}, the crew moved ${moved} of ${plural(g.queued.value, "module")} to ${g.target.value}`;
  const wrong = g.wentWrong.value;
  const tail = wrong === 0 ? "." : `, and ${plural(wrong, "thing")} went wrong, see below.`;
  return `Good morning. ${main}${tail}`;
}

/** The short reason of an item, as `needLine` puts it after the name. */
function needReason(p: NeedItem, code: string): string {
  return code === COST_CAP_GROUP
    ? costCapLine(p.reason.value)
    : shortReason(reasonAfterCode(p.reason.value, code));
}

/** Items of one group with the same reason and action are folded into one line from this many. */
const FOLD_MIN = 3;

/** `48 min`, or `48 min to 4 h 48 min`; null when any item's wait is not recorded. */
function waitedRange(items: readonly NeedItem[]): string | null {
  const values: number[] = [];
  for (const i of items) {
    const ms = i.waitedMs?.value;
    if (ms === undefined || ms === null) return null;
    values.push(ms);
  }
  const shortest = formatWait(Math.min(...values));
  const longest = formatWait(Math.max(...values));
  return shortest === longest ? shortest : `${shortest} to ${longest}`;
}

function foldedLine(items: readonly NeedItem[], code: string): string {
  const first = items[0];
  const reason = first === undefined ? "" : clean(needReason(first, code));
  const waited = waitedRange(items);
  // Each part is cleaned alone and then joined: the whole line has no limit, so no name is lost.
  const names = items.map((i) => clean(shortName(i.repo.value, i.module.value) || i.what.value));
  const head = `${items.length} modules, one cause${reason === "" ? "" : `: ${reason}`}`;
  return `${head}${waited === null ? "" : `; waited ${waited}`}: ${names.join(", ")}`;
}

/**
 * The items of a group as lines: items with the same short reason and action, with no links and no
 * blocked modules, become one line when there are `FOLD_MIN` or more. The folded line stands where
 * its first item stood; the approval group is never folded.
 */
function needItemsOf(
  g: { code: string; items: readonly NeedItem[] },
  action: string | null,
): { text: string; action: string | null; links: { label: string; url: string }[] }[] {
  const foldable = (i: NeedItem): boolean =>
    g.code !== APPROVAL_GROUP &&
    !i.approval.value &&
    i.links.value.length === 0 &&
    i.blocks.value.length === 0;
  const keyOf = (i: NeedItem): string => JSON.stringify([needReason(i, g.code), i.action.value]);
  const buckets = new Map<string, NeedItem[]>();
  for (const i of g.items) {
    if (!foldable(i)) continue;
    const list = buckets.get(keyOf(i)) ?? [];
    list.push(i);
    buckets.set(keyOf(i), list);
  }
  const out: {
    text: string;
    action: string | null;
    links: { label: string; url: string }[];
  }[] = [];
  for (const i of g.items) {
    const bucket = foldable(i) ? buckets.get(keyOf(i)) : undefined;
    if (bucket !== undefined && bucket.length >= FOLD_MIN) {
      if (bucket[0] !== i) continue;
      out.push({
        text: foldedLine(bucket, g.code),
        action: i.action.value === action ? null : clean(i.action.value),
        links: [],
      });
      continue;
    }
    out.push({
      text: clean(needLine(i, g.code)),
      action: i.action.value === action ? null : clean(i.action.value),
      links: i.links.value.map((l) => ({ label: clean(l.label), url: clean(l.url) })),
    });
  }
  return out;
}

/**
 * One short line of a "Needs you" group: `nalu nalu-parent: <short reason>; blocks 5; waited 5 min`.
 * The code the group is named by is left out of the reason.
 */
export function needLine(p: NeedItem, code: string): string {
  const name = shortName(p.repo.value, p.module.value) || p.what.value;
  const reason = needReason(p, code);
  const parts = [reason === "" ? name : `${name}: ${reason}`];
  const blocks = p.blocks.value.length;
  if (blocks > 0) parts.push(`blocks ${blocks}`);
  parts.push(p.waited.value === "not recorded" ? "wait not recorded" : `waited ${p.waited.value}`);
  return parts.join("; ");
}

/** The action most items of a group share, said once for the group; the first on a tie. */
function sharedAction(items: readonly NeedItem[]): string | null {
  const tally = new Map<string, number>();
  for (const i of items) tally.set(i.action.value, (tally.get(i.action.value) ?? 0) + 1);
  let best: string | null = null;
  let most = 0;
  for (const [action, n] of tally)
    if (n > most) {
      best = action;
      most = n;
    }
  return best;
}

/** "Needs you" as one block per cause, approvals first. */
function needBlocks(items: readonly NeedItem[]): Block[] {
  return groupByCause(items).map((g): Block => {
    const action = sharedAction(g.items);
    return {
      type: "needs",
      heading: clean(`${g.heading} (${g.items.length})`),
      meaning: g.meaning === null ? null : clean(g.meaning),
      action: action === null ? null : clean(action),
      items: needItemsOf(g, action),
    };
  });
}

/** "Skipped" as one block per short cause, one line per module with its short reason. */
function skippedBlocks(skipped: NightFacts["skippedModules"]): Block[] {
  return groupSkipped(skipped).map(
    (g): Block => ({
      type: "needs",
      waiting: false,
      heading: clean(`${g.heading} (${g.items.length})`),
      meaning: null,
      action: null,
      items: skippedItemsOf(g.items),
    }),
  );
}

/** Skipped modules with the same short reason fold into one line from `FOLD_MIN`: `7 modules: <reason>: a, b`. */
function skippedItemsOf(
  items: readonly NightFacts["skippedModules"][number][],
): { text: string; action: null; links: [] }[] {
  const nameOf = (s: (typeof items)[number]): string =>
    clean(shortName(s.repo.value, s.module.value));
  const buckets = new Map<string, (typeof items)[number][]>();
  for (const s of items) {
    const reason = shortReason(s.reason.value);
    buckets.set(reason, [...(buckets.get(reason) ?? []), s]);
  }
  const out: { text: string; action: null; links: [] }[] = [];
  for (const s of items) {
    const reason = shortReason(s.reason.value);
    const bucket = buckets.get(reason) ?? [];
    if (bucket.length >= FOLD_MIN) {
      if (bucket[0] !== s) continue;
      const head = `${bucket.length} modules${reason === "" ? "" : `: ${clean(reason)}`}`;
      out.push({ text: `${head}: ${bucket.map(nameOf).join(", ")}`, action: null, links: [] });
      continue;
    }
    const name = nameOf(s);
    out.push({
      text: clean(reason === "" ? name : `${name}: ${reason}`),
      action: null,
      links: [],
    });
  }
  return out;
}

function evalLine(e: EvalFact): string {
  const score = e.score.value;
  return score === null
    ? `${e.name.value}: not run, no score.`
    : `${e.name.value}: ${e.status.value}, score ${score}.`;
}

function changedLine(m: NightFacts["merged"][number]): string {
  const c = m.changes;
  const parts: string[] = [];
  if (c.filesChanged.value !== null) parts.push(`${plural(c.filesChanged.value, "file")} changed`);
  if (c.linesAdded.value !== null || c.linesRemoved.value !== null) {
    const added = c.linesAdded.value === null ? "" : `${c.linesAdded.value} lines added`;
    const removed = c.linesRemoved.value === null ? "" : `${c.linesRemoved.value} removed`;
    parts.push([added, removed].filter((p) => p !== "").join(", "));
  }
  if (c.testsBefore.value !== null || c.testsAfter.value !== null)
    parts.push(
      `tests ${c.testsBefore.value ?? "not known"} before, ${c.testsAfter.value ?? "not known"} after`,
    );
  if (c.classBefore.value !== null || c.classAfter.value !== null)
    parts.push(
      `class file version ${c.classBefore.value ?? "not known"} to ${c.classAfter.value ?? "not known"}`,
    );
  return parts.length === 0 ? "" : `${parts.join("; ")}.`;
}

function costLine(facts: NightFacts): string {
  const { spentUsd, capUsd, estimatedUsd } = facts.cost;
  const cap =
    capUsd.value === null ? "no cap was supplied" : `against a cap of ${usd(capUsd.value)}`;
  const estimate =
    estimatedUsd.value > 0
      ? `, of which ${usd(estimatedUsd.value)} is an estimate for sessions that reported no cost and ${usd(Math.max(0, spentUsd.value - estimatedUsd.value))} is measured`
      : "";
  return `Spent ${usd(spentUsd.value)}${estimate}, ${cap}.`;
}

function chatCost(facts: NightFacts): string {
  const { spentUsd, capUsd, estimatedUsd } = facts.cost;
  const estimate = estimatedUsd.value > 0 ? ` (${usd(estimatedUsd.value)} of it estimated)` : "";
  return `Spent ${usd(spentUsd.value)}${capUsd.value === null ? "" : ` of ${usd(capUsd.value)}`}${estimate}.`;
}

function durationText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function tokensText(facts: NightFacts): string {
  const line = tokensLine(facts.tokensInput.value, facts.tokensOutput.value);
  return line === null ? "Tokens used: not recorded." : `Tokens: ${line}`;
}

function costLines(facts: NightFacts): string[] {
  const { previousUsd, previousEpoch } = facts.cost;
  const per =
    facts.perModuleUsd.value === null
      ? "Nothing was merged, so there is no cost per merged module."
      : `That is ${usd(facts.perModuleUsd.value)} per merged module.`;
  const before =
    previousUsd.value === null || previousEpoch.value === null
      ? "There is no earlier night to compare with."
      : `The night before (${previousEpoch.value}) spent ${usd(previousUsd.value)}.`;
  const paced =
    facts.pacedMs.value > 0
      ? [`Budget pacing held the night for ${durationText(facts.pacedMs.value)}.`]
      : [];
  return [`${costLine(facts)} ${per}`, ...paced, before, tokensText(facts)];
}

function progressBlock(p: ProgressFact): Block {
  const source = p.label.value.split(" → ")[0] ?? p.label.value;
  const days = p.days.value;
  let eol: string | null = null;
  if (p.endOfLife.value !== null && days !== null) {
    const who = p.support.value === null ? source : `${source} (${p.support.value})`;
    const from = p.eolSource.value === null ? "" : ` Source: ${p.eolSource.value}`;
    if (days < 0)
      eol = `${who} ended ${p.endOfLife.value}, ${withCommas(Math.abs(days))} days ago.${from}`;
    else if (days === 0) eol = `${who} ends today, ${p.endOfLife.value}.${from}`;
    else eol = `${who} ends ${p.endOfLife.value}, in ${withCommas(days)} days.${from}`;
  }
  return {
    type: "progress",
    label: p.label.value,
    counts: `${p.done.value} of ${p.total.value} modules done (${p.percent.value}%)`,
    percent: p.percent.value,
    cells: p.cells.value,
    eol,
  };
}

/** `The crew's process stopped 3 times and the supervisor started it again; 2 of them ran out of memory (exit code 134).` */
export function supervisorLine(s: SupervisorExits): string {
  const head = `The crew's process stopped ${plural(s.stopped, "time")} and the supervisor started it again`;
  if (s.aborted === 0) return `${head}.`;
  const what = s.outOfMemory ? "ran out of memory" : "aborted";
  const which = s.aborted === s.stopped && s.stopped === 1 ? "it" : `${s.aborted} of them`;
  return `${head}; ${which} ${what} (exit code ${ABORT_EXIT_CODE}).`;
}

/** Tirion sessions that never started: a fault of the machine, not of the modules. */
export function unstartedLine(u: UnstartedSessions): string {
  const when = u.first === u.last ? `at ${u.first}` : `from ${u.first} to ${u.last}`;
  const parked =
    u.parked === 0
      ? "no module was parked because of it"
      : `${plural(u.parked, "module")} ${u.parked === 1 ? "was" : "were"} parked because of it`;
  const said = u.message === "" ? "" : ` Tirion said: ${u.message}`;
  return `${plural(u.count, "Tirion session")} never started (${when}), a fault of the machine and not of the modules; ${parked}.${said}`;
}

/** `The network was gone 2 times, 14 minutes in all; the crew waited for it and went on.` */
export function networkLine(n: NetworkOutages): string {
  const times = n.count === 1 ? "once" : `${n.count} times`;
  const all = n.count === 1 ? "" : " in all";
  return `The network was gone ${times} for ${goneText(n.goneMs)}${all}; the crew waited for it and went on.`;
}

const ACCOUNT_CAUSE_WORDS: Readonly<Record<string, string>> = {
  credit: "no credit left",
  credentials: "a key the provider refused",
  unavailable: "the provider overloaded",
};

/** `The model account was refused once for 20 minutes (no credit left); the crew held and went on.` */
export function accountLine(h: AccountHolds): string {
  const times = h.count === 1 ? "once" : `${h.count} times`;
  const all = h.count === 1 ? "" : " in all";
  const why = h.causes.map((c) => ACCOUNT_CAUSE_WORDS[c] ?? c).join(", ");
  return `The model account was refused ${times} for ${goneText(h.heldMs)}${all} (${why}); the crew held the night and went on.`;
}

/** Repositories the machine could not clone or scout, each with its reason: none of it ran. */
export function repoFaultLine(faults: readonly RepoFault[]): string {
  const named = faults
    .map((f) => (f.reason === "" ? f.repo : `${f.repo} (${f.reason})`))
    .join("; ");
  const whose = faults.length === 1 ? "its" : "their";
  return `${plural(faults.length, "repository", "repositories")} could not be cloned or scouted, a fault of the machine and not of the repository; none of ${whose} modules ran: ${named}.`;
}

function wentWrongLines(facts: NightFacts): string[] {
  const lines: string[] = [];
  // The night's real problems come first: refusals that ended a module, parks, a budget stop.
  if (facts.refused.length > 0)
    lines.push(
      `${plural(facts.refused.length, "module")} ended refused: ${facts.refused.map((r) => `${place(r)} (${r.reason.value})`).join("; ")}.`,
    );
  if (facts.counts.parked.value > 0)
    lines.push(
      `${plural(facts.counts.parked.value, "module")} parked, from ${plural(facts.needItems.length, "cause")} that need${facts.needItems.length === 1 ? "s" : ""} you, see Needs you.`,
    );
  if (facts.needItems.some((i) => i.what.value === "budget stop"))
    lines.push("The night stopped at its budget cap.");
  const kills = facts.kills.value;
  const restarts = facts.restarts.value;
  const repeated = facts.repeatedEffects.value;
  if (kills > 0 || restarts > 0 || repeated > 0)
    lines.push(
      `The process was stopped ${plural(kills, "time")} and picked up again ${plural(restarts, "time")}. ${plural(repeated, "side effect")} ran more than once, of ${facts.effectsTotal.value} performed.`,
    );
  const supervisor = facts.supervisor.value;
  if (supervisor !== null && supervisor.stopped > 0) lines.push(supervisorLine(supervisor));
  const unstarted = facts.unstarted.value;
  if (unstarted !== null) lines.push(unstartedLine(unstarted));
  const repoFaults = facts.repoFaults.value;
  if (repoFaults.length > 0) lines.push(repoFaultLine(repoFaults));
  const outages = facts.networkOutages?.value ?? null;
  if (outages !== null) lines.push(networkLine(outages));
  const holds = facts.accountHolds?.value ?? null;
  if (holds !== null) lines.push(accountLine(holds));
  for (const n of facts.notRun) lines.push(`${n.name.value} did not run: ${n.detail.value}`);
  if (facts.retried.value > 0)
    lines.push(`${plural(facts.retried.value, "step")} ran again after a flaky or failed try.`);
  for (const e of facts.evals) if (e.status.value === "failed") lines.push(evalLine(e));
  if (lines.length > 0 && !facts.weakest.value.startsWith("No weak result"))
    lines.push(`Weakest result of the night: ${facts.weakest.value}`);
  return lines;
}

function mergedBlocks(facts: NightFacts): Block[] {
  const blocks: Block[] =
    facts.merged.length === 0
      ? [{ type: "text", text: "Nothing was merged." }]
      : facts.merged.map(
          (m): Block => ({
            type: "merged",
            title: clean(place(m)),
            pullRequest: clean(
              `${m.pullRequest.value ?? "pull request not recorded"}${m.mergedBy?.value === "person" ? ", merged on GitHub, outside the crew" : ""}`,
            ),
            changed: clean(changedLine(m)),
            receipt: m.receipt.value === null ? null : clean(m.receipt.value),
          }),
        );
  const issues =
    facts.sonarIntroduced.value +
    facts.sonarFixed.value +
    facts.gitarRaised.value +
    facts.gitarFixed.value;
  if (issues > 0)
    blocks.push({
      type: "text",
      text: `SonarQube issues: ${facts.sonarIntroduced.value} introduced, ${facts.sonarFixed.value} fixed. Gitar findings: ${facts.gitarRaised.value} raised, ${facts.gitarFixed.value} fixed.`,
    });
  return blocks;
}

function cardBlocks(facts: NightFacts): Block[] {
  return facts.prCards.map((c): Block => {
    const cost = c.costUsd.value === null ? "cost not recorded" : `cost ${usd(c.costUsd.value)}`;
    const tokens = tokensLine(c.inputTokens.value, c.outputTokens.value);
    return {
      type: "card",
      title: clean(place(c)),
      pullRequest: clean(c.pullRequest.value),
      checks: c.checks.value.map(chipOf),
      usage: clean(`Tirion: ${cost}; ${tokens === null ? "tokens not recorded" : tokens}.`),
    };
  });
}

/** The fault that ended the night, as one sentence; `undefined` when the night ended otherwise. */
export function faultLine(facts: NightFacts): string | undefined {
  const fault = facts.fault.value;
  if (fault === null) return undefined;
  return `Fault: the night stopped because the crew's own machine failed the same way after two restarts (${fault}). The rest of the plan is carried over; fix the fault, then run pnpm sunset resume --epoch ${facts.epoch.value}.`;
}

/** `The night in five lines`, or `The night in 3 lines` when it shows fewer than five. */
export function nightHeading(shown: number): string {
  if (shown === 5) return "The night in five lines";
  return `The night in ${plural(shown, "line")}`;
}

/** The report from the facts and the chosen summary line. `link` is where the full report is. */
export function buildReport(
  facts: NightFacts,
  summary: string,
  link?: string,
  issueUrl?: string,
): Report {
  const epoch = facts.epoch.value;
  const fullLink = link ?? `runs/${epoch}/report.html`;
  // A night ended by the crew's own fault says so before anything else (task 067).
  const fault = faultLine(facts);
  const greeting = clean(
    fault === undefined ? greetingLine(facts) : `${fault} ${greetingLine(facts)}`,
  );
  const needs = needBlocks(facts.needItems);
  const wrong = wentWrongLines(facts);
  const verdict = clean(verdictLine(facts));
  const attempts = facts.refusedAttempts.map(
    (a): Block => ({
      type: "caught",
      title: clean(`${place(a)}${a.attempt.value === null ? "" : `, attempt ${a.attempt.value}`}`),
      check: clean(shortHashes(`${a.gate.value}: ${a.reason.value}`)),
      evidence: clean(
        shortHashes(
          `${a.evidence.value === "" ? "" : `${a.evidence.value}. `}The module ended ${a.ended.value}.`,
        ),
      ),
      hunk: [],
    }),
  );
  const caught: Block[] = [
    ...attempts,
    ...facts.refused.map(
      (r): Block => ({
        type: "caught",
        title: clean(place(r)),
        check: clean(shortHashes(r.reason.value)),
        evidence: clean(
          shortHashes(
            r.evidence.value === "" ? "No evidence line was recorded." : r.evidence.value,
          ),
        ),
        hunk: r.hunk.value.slice(0, 12).map(cleanKeep),
      }),
    ),
  ];
  const notConfigured = facts.notConfigured.map((n) => n.name.value);
  const optional: Section[] =
    notConfigured.length === 0
      ? []
      : [
          {
            heading: "Not configured",
            blocks: [
              {
                type: "text",
                text: clean(
                  `Not run, no key set (${OPTIONAL_KEYS.join(", ")}): ${notConfigured.join(", ")}.`,
                ),
              },
            ],
          },
        ];
  const sections: Section[] = [
    ...(fault === undefined
      ? []
      : [{ heading: "Fault", blocks: [{ type: "text", text: clean(fault) } as Block] }]),
    {
      heading: "Needs you",
      blocks: needs.length === 0 ? [{ type: "text", text: "Nothing needs you." }] : needs,
    },
    {
      heading: "Skipped",
      blocks:
        facts.skippedModules.length === 0
          ? [{ type: "text", text: "No module was skipped." }]
          : skippedBlocks(facts.skippedModules),
    },
    {
      heading: nightHeading(facts.nightLines.length),
      blocks:
        facts.nightLines.length === 0
          ? [{ type: "text", text: "The night left no lines." }]
          : facts.nightLines.map(
              (l): Block => ({ type: "log", text: cleanKeep(shortHashes(l.value)) }),
            ),
    },
    { heading: "Merged", blocks: mergedBlocks(facts) },
    ...(facts.prCards.length === 0
      ? []
      : [{ heading: "Pull requests", blocks: cardBlocks(facts) }]),
    {
      heading: "Caught",
      blocks: caught.length === 0 ? [{ type: "text", text: "Nothing was refused." }] : caught,
    },
    ...answeredSection(facts),
    {
      heading: "What went wrong",
      blocks:
        wrong.length === 0
          ? [{ type: "text", text: "Nothing went wrong." }]
          : wrong.map((w): Block => ({ type: "text", text: clean(shortHashes(w)) })),
    },
    ...optional,
    {
      heading: "Progress against end of life",
      blocks:
        facts.progress.length === 0
          ? [
              {
                type: "text",
                text: "No runtime move to report: the roster has no pack that moves a runtime, or the Scout has not counted its modules.",
              },
            ]
          : facts.progress.map(progressBlock),
    },
    {
      heading: "Cost",
      blocks: costLines(facts).map((t): Block => ({ type: "text", text: clean(t) })),
    },
  ];
  const groups = groupByCause(facts.needItems);
  const shown = groups
    .slice(0, CHAT_NEEDS_LIMIT)
    .map((g) => clean(`${g.heading} (${g.items.length})`));
  const hidden = groups.length - shown.length;
  const more = hidden > 0 ? `, and ${hidden} more` : "";
  const needsChat =
    facts.needItems.length === 0 ? "Nothing needs you." : `Needs you: ${shown.join("; ")}${more}.`;
  const chat = [
    greeting,
    verdict,
    summary,
    needsChat,
    chatCost(facts),
    `Full report: ${fullLink}`,
  ].map(clean);
  return {
    greeting,
    verdict,
    summary,
    sections,
    closing: clean(facts.nextNight.value),
    chat,
    ...(issueUrl === undefined ? {} : { issueUrl: clean(issueUrl) }),
  };
}

/** One line per Gitar finding the crew answered: the repository, the title, closed or kept. */
export function answeredLines(facts: NightFacts): string[] {
  return (facts.answeredFindings?.value ?? []).map(
    (a) =>
      `${a.repo}: answered the Gitar finding "${a.title}", and Gitar ${a.closed ? "closed it" : "kept it"}.`,
  );
}

function answeredSection(facts: NightFacts): Section[] {
  const lines = answeredLines(facts);
  if (lines.length === 0) return [];
  return [
    {
      heading: "Answered findings",
      blocks: lines.map((t): Block => ({ type: "text", text: clean(t) })),
    },
  ];
}

function textBlock(b: Block): string[] {
  switch (b.type) {
    case "text":
      return [`- ${b.text}`];
    case "needs": {
      const act = b.action === null ? "" : `To act: ${b.action}`;
      const about = [b.meaning ?? "", act].filter((s) => s !== "").join(" ");
      return [
        `- ${b.heading}`,
        ...(about === "" ? [] : [`    ${about}`]),
        ...b.items.flatMap((i) => [
          `    - ${i.text}${i.action === null ? "" : `. To act: ${i.action}`}`,
          ...i.links.map((l) => `      ${l.label}: ${l.url}`),
        ]),
      ];
    }
    case "log":
      return [`- ${b.text}`];
    case "card":
      return [
        `- ${b.title}: ${b.pullRequest}`,
        ...(noChecksRecorded(b.checks)
          ? [`    ${NO_CHECKS_LINE}`]
          : [`    ${checkRow(b.checks)}`, `    In words: ${checkWords(b.checks)}.`]),
        `    ${b.usage}`,
      ];
    case "merged":
      return [
        `- ${b.title}: ${b.pullRequest}${b.receipt === null ? "" : `, receipt ${b.receipt}`}`,
        ...(b.changed === "" ? [] : [`    Changed: ${b.changed}`]),
      ];
    case "caught":
      return [
        `- ${b.title}: caught by ${b.check}. ${b.evidence}`,
        ...b.hunk.map((l) => `    | ${l}`),
      ];
    case "progress":
      return [
        `- ${b.label}: ${b.counts}`,
        `    ${barOf(b.cells)}`,
        ...(b.eol === null ? [] : [`    ${b.eol}`]),
      ];
  }
}

export function renderText(report: Report): string {
  const body = report.sections.map(
    (s) => `${s.heading.toUpperCase()}\n${s.blocks.flatMap(textBlock).join("\n")}`,
  );
  const where = report.issueUrl === undefined ? [] : [`This report: ${report.issueUrl}`];
  return `${[report.greeting, report.verdict, report.summary, ...where, ...body, report.closing].join("\n\n")}\n`;
}

/** Text that is safe inside a Markdown line or table cell: no markup, no mention, no issue link. */
export function escapeMarkdown(value: string): string {
  return value
    .split(" ")
    .map((word, i, words) => {
      if (isGitHubApiPath(words, i)) return escapeWord(word);
      if (isLocalPath(word)) return "\\<local path\\>";
      const url = linkWord(word);
      if (url !== undefined) return url;
      const span = localPathSpan(word);
      if (span !== undefined) {
        return `${escapeWord(word.slice(0, span.start))}\\<local path\\>${escapeWord(word.slice(span.end))}`;
      }
      return escapeWord(word);
    })
    .join(" ");
}

function escapeWord(word: string): string {
  return word
    .replace(/[\\`*_[\]<>|~#]/g, (ch) => `\\${ch}`)
    .replace(/&/g, "&amp;")
    .replace(/@/g, "&#64;");
}

const API_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const API_ROOTS = ["/repos/", "/orgs/", "/users/", "/user/"] as const;

/**
 * A word that is a GitHub API path right after `GitHub <METHOD>` (`GitHub POST /repos/o/r/pulls`):
 * it names the remote, not a local file, so it is kept.
 */
function isGitHubApiPath(words: readonly string[], i: number): boolean {
  const word = words[i] ?? "";
  return (
    i >= 2 &&
    words[i - 2] === "GitHub" &&
    API_METHODS.has(words[i - 1] ?? "") &&
    API_ROOTS.some((root) => word.startsWith(root))
  );
}

/** A command for Markdown inline code: local paths hidden, backticks made quotes. */
function codeMarkdown(text: string): string {
  const words = text.split(" ");
  return `\`${words
    .map((w, i) => (isGitHubApiPath(words, i) ? w : hidePathsInWord(w, "<local path>")))
    .join(" ")
    .replaceAll("`", "'")}\``;
}

/** A word that is an http(s) address becomes an autolink, keeping closing punctuation outside it. */
function linkWord(word: string): string | undefined {
  if (!/^https?:\/\/[^<>|]+$/.test(word)) return undefined;
  let end = word.length;
  while (end > 0 && ".,;:)".includes(word.charAt(end - 1))) end -= 1;
  return `<${word.slice(0, end)}>${word.slice(end)}`;
}

/** An http(s) address as an autolink; anything else stays escaped text. */
function linkMarkdown(url: string): string {
  return /^https?:\/\/[^\s<>|()]+$/.test(url) ? `<${url}>` : escapeMarkdown(url);
}

function markdownBlock(b: Block): string[] {
  const m = escapeMarkdown;
  switch (b.type) {
    case "text":
    case "log":
      return [`- ${m(b.text)}`];
    case "needs": {
      const meaning = b.meaning === null ? "" : ` ${m(b.meaning)}`;
      const act = b.action === null ? "" : ` To act: ${codeMarkdown(b.action)}`;
      return [
        `- **${m(b.heading)}**${meaning === "" && act === "" ? "" : ":"}${meaning}${act}`,
        ...b.items.flatMap((i) => [
          `  - ${m(i.text)}${i.action === null ? "" : `. To act: ${codeMarkdown(i.action)}`}`,
          ...i.links.map((l) => `    - ${m(l.label)}: ${linkMarkdown(l.url)}`),
        ]),
      ];
    }
    case "card":
      return [
        `| ${m(b.title)} | ${linkMarkdown(b.pullRequest)} | ${m(b.checks.length === 0 ? "not recorded" : noChecksRecorded(b.checks) ? NO_CHECKS_LINE : checkWords(b.checks))} | ${m(b.usage)} |`,
      ];
    case "merged":
      return [
        `- **merged** ${m(b.title)}: ${linkMarkdown(b.pullRequest)}${b.receipt === null ? "" : `, receipt ${m(b.receipt)}`}`,
        ...(b.changed === "" ? [] : [`  - Changed: ${m(b.changed)}`]),
      ];
    case "caught":
      return [
        `- **refused** ${m(b.title)}: caught by ${m(b.check)}. ${m(b.evidence)} The diff is in the local report.html.`,
      ];
    case "progress":
      return [
        `- **${m(b.label)}**: ${m(b.counts)} ${barOf(b.cells)}`,
        ...(b.eol === null ? [] : [`  - ${m(b.eol)}`]),
      ];
  }
}

function markdownSection(s: Section): string {
  const cards = s.blocks.length > 0 && s.blocks.every((b) => b.type === "card");
  const rows = s.blocks.flatMap(markdownBlock);
  const body = cards
    ? ["| Module | Pull request | Checks | Usage |", "| --- | --- | --- | --- |", ...rows]
    : rows;
  return `## ${escapeMarkdown(s.heading)}\n\n${body.join("\n")}`;
}

/** The report as GitHub Markdown: same sections, same order. */
export function renderMarkdown(report: Report, epoch: string): string {
  const parts = [
    `# Sunrise report ${escapeMarkdown(epoch)}`,
    escapeMarkdown(report.greeting),
    `**${escapeMarkdown(report.verdict)}**`,
    escapeMarkdown(report.summary),
    ...report.sections.map(markdownSection),
    escapeMarkdown(report.closing),
  ];
  return `${parts.join("\n\n")}\n`;
}

export function renderChat(report: Report): string {
  return `${report.chat.join("\n")}\n`;
}

/** Colour pairs of the page, per scheme. The contrast test reads this table. */
export const PALETTE = {
  light: {
    page: { fg: "#1b1b1f", bg: "#ffffff" },
    muted: { fg: "#55585f", bg: "#ffffff" },
    pass: { fg: "#0b5a22", bg: "#dcf5e3" },
    fail: { fg: "#8a1111", bg: "#fde0e0" },
    wait: { fg: "#7a4a00", bg: "#fff0cc" },
    none: { fg: "#3d4048", bg: "#e6e7ea" },
    code: { fg: "#1b1b1f", bg: "#f1f2f4" },
  },
  dark: {
    page: { fg: "#e8e9ec", bg: "#16171a" },
    muted: { fg: "#a9adb6", bg: "#16171a" },
    pass: { fg: "#8fe0a8", bg: "#12351f" },
    fail: { fg: "#ffb3b3", bg: "#4a1717" },
    wait: { fg: "#ffd37a", bg: "#43320a" },
    none: { fg: "#c9ccd3", bg: "#2c2e33" },
    code: { fg: "#e8e9ec", bg: "#24262b" },
  },
} as const;

function variables(scheme: (typeof PALETTE)[keyof typeof PALETTE]): string {
  const entries: string[] = [
    `--bg:${scheme.page.bg}`,
    `--fg:${scheme.page.fg}`,
    `--muted:${scheme.muted.fg}`,
  ];
  for (const key of ["pass", "fail", "wait", "none", "code"] as const)
    entries.push(`--${key}-fg:${scheme[key].fg}`, `--${key}-bg:${scheme[key].bg}`);
  return entries.join(";");
}

const STYLE = `:root{color-scheme:light dark;${variables(PALETTE.light)}}
@media (prefers-color-scheme:dark){:root{${variables(PALETTE.dark)}}}
*{box-sizing:border-box}
body{margin:0 auto;padding:1rem;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:640px}
h1{font-size:1.25rem;margin:0 0 .5rem}
h2{font-size:1rem;margin:1.5rem 0 .25rem;border-bottom:1px solid var(--muted);padding-bottom:.25rem}
ul{margin:.25rem 0;padding-left:0;list-style:none}
li{margin:.5rem 0;overflow-wrap:anywhere}
p{overflow-wrap:anywhere}
code,pre{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.875rem;background:var(--code-bg);color:var(--code-fg)}
code{padding:0 .25rem}
pre{padding:.5rem;overflow-x:auto;white-space:pre-wrap;margin:.25rem 0}
.greeting{font-size:1.1rem;font-weight:600}
.chip{display:inline-block;padding:.05rem .5rem;margin:.125rem .25rem .125rem 0;border-radius:.75rem;font-size:.875rem}
.pass{background:var(--pass-bg);color:var(--pass-fg)}
.fail{background:var(--fail-bg);color:var(--fail-fg)}
.wait{background:var(--wait-bg);color:var(--wait-fg)}
.none{background:var(--none-bg);color:var(--none-fg)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.card{border-left:.25rem solid var(--muted);padding-left:.75rem}
.card.merged{border-color:var(--pass-fg)}
.card.caught{border-color:var(--fail-fg)}
.card.need{border-color:var(--wait-fg)}
.log{white-space:pre-wrap;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.875rem}
.bar{display:inline-block;vertical-align:middle;width:10rem;max-width:50%;height:.75rem;border-radius:.375rem;background:var(--none-bg);overflow:hidden}
.bar>span{display:block;height:100%;background:var(--pass-fg)}
.closing{color:var(--muted);margin-top:2rem}
@media (max-width:360px){body{padding:.5rem}}`;

const CHIP_CLASS: Readonly<Record<CheckState, string>> = {
  passed: "pass",
  failed: "fail",
  not_applicable: "none",
  not_run: "none",
  unknown: "none",
};

/** A link only for an http(s) address; anything else stays plain, escaped text. */
function linkHtml(url: string): string {
  const safe = url.startsWith("https://") || url.startsWith("http://");
  return safe
    ? `<a href="${escapeHtml(url)}" rel="noopener">${escapeHtml(url)}</a>`
    : escapeHtml(url);
}

function linksHtml(links: readonly { label: string; url: string }[]): string {
  return links.map((l) => `<br>${escapeHtml(l.label)}: ${linkHtml(l.url)}`).join("");
}

function chipsHtml(checks: readonly CheckChip[]): string {
  return checks
    .map(
      (c) =>
        `<span class="chip ${CHIP_CLASS[c.state]}">${escapeHtml(c.name)} ${escapeHtml(c.symbol)}<span class="sr"> ${escapeHtml(c.word)}</span></span>`,
    )
    .join("");
}

function htmlBlock(b: Block): string {
  const e = escapeHtml;
  switch (b.type) {
    case "text":
      return `<li>${e(b.text)}</li>`;
    case "needs": {
      const meaning = b.meaning === null ? "" : ` ${e(b.meaning)}`;
      const act = b.action === null ? "" : ` To act: <code>${e(b.action)}</code>`;
      const about = meaning === "" && act === "" ? "" : `<br>${meaning}${act}`;
      const items = b.items
        .map(
          (i) =>
            `<li>${e(i.text)}${i.action === null ? "" : `. To act: <code>${e(i.action)}</code>`}${linksHtml(i.links)}</li>`,
        )
        .join("");
      const chip =
        b.waiting === false
          ? '<li class="card skip">'
          : '<li class="card need"><span class="chip wait">waiting for you</span> ';
      return `${chip}<strong>${e(b.heading)}</strong>${about}<ul>${items}</ul></li>`;
    }
    case "card": {
      const chips = noChecksRecorded(b.checks) ? e(NO_CHECKS_LINE) : chipsHtml(b.checks);
      return `<li class="card merged"><strong>${e(b.title)}</strong>: ${linkHtml(b.pullRequest)}<br>${chips}<br>${e(b.usage)}</li>`;
    }
    case "log":
      return `<li class="log">${e(b.text)}</li>`;
    case "merged": {
      const receipt = b.receipt === null ? "" : `, receipt ${e(b.receipt)}`;
      const changed = b.changed === "" ? "" : `<br>${e(b.changed)}`;
      return `<li class="card merged"><span class="chip pass">merged</span> <strong>${e(b.title)}</strong>: ${e(b.pullRequest)}${receipt}${changed}</li>`;
    }
    case "caught": {
      const hunk = b.hunk.length === 0 ? "" : `<pre>${b.hunk.map(e).join("\n")}</pre>`;
      return `<li class="card caught"><span class="chip fail">refused</span> <strong>${e(b.title)}</strong>: caught by ${e(b.check)}. ${e(b.evidence)}${hunk}</li>`;
    }
    case "progress": {
      const width = Math.max(0, Math.min(100, b.percent));
      const eol = b.eol === null ? "" : `<br>${e(b.eol)}`;
      return `<li><strong>${e(b.label)}</strong>: ${e(b.counts)}<br><span class="bar" role="img" aria-label="${e(b.counts)}"><span style="width:${width}%"></span></span> <span aria-hidden="true">${barOf(b.cells)}</span>${eol}</li>`;
    }
  }
}

/** One self-contained page: inline CSS, no script, no outside request. */
export function renderHtml(report: Report, epoch: string): string {
  const where =
    report.issueUrl === undefined ? "" : `<p>This report: ${linkHtml(report.issueUrl)}</p>\n`;
  const sections = report.sections
    .map(
      (s) =>
        `<section><h2>${escapeHtml(s.heading)}</h2><ul>${s.blocks.map(htmlBlock).join("")}</ul></section>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sunrise report ${escapeHtml(epoch)}</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Sunrise report ${escapeHtml(epoch)}</h1>
<p class="greeting">${escapeHtml(report.greeting)}</p>
<p><strong>${escapeHtml(report.verdict)}</strong></p>
<p>${escapeHtml(report.summary)}</p>
${where}${sections}
<p class="closing">${escapeHtml(report.closing)}</p>
</body>
</html>
`;
}

export function renderAll(
  facts: NightFacts,
  summary: string,
  link?: string,
  issueUrl?: string,
): RenderedReport {
  const report = buildReport(facts, summary, link, issueUrl);
  const html = renderHtml(report, facts.epoch.value);
  const text = renderText(report);
  return {
    html,
    text,
    markdown: renderMarkdown(report, facts.epoch.value),
    chat: renderChat(report),
    hash: createHash("sha256").update(html).update("\u0000").update(text).digest("hex"),
  };
}
