/**
 * `collectFacts` reads one night's stores and nothing else. Every value the report shows is a
 * `Fact`: a `value` and the `source` (file or table, and key) it was read from. The report text
 * holds no number that is not in a fact.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CrewEvent,
  compareCodeUnits,
  countEffects,
  EOL_FILE,
  type EolEntry,
  nightSpentUsd,
  PLAIN_LOG_FILE,
  parseEol,
  readEvents,
  readJsonLines,
} from "@sunset-shift/core";
import {
  changesOf,
  formatWait,
  lastAttemptEnd,
  mergedChecks,
  nextNightOf,
  nightEndMsOf,
  OPTIONAL_KEYS,
  pickNightLines,
  prCardsOf,
  progressFacts,
  pullRequestIndex,
  readPlainLog,
  realWindowOf,
  refusedAttemptsOf,
  refusedHunk,
  scoutingSinceOf,
  targetLabel,
  usageOf,
} from "./facts-extra.js";
import {
  type AccountHolds,
  accountHoldsOf,
  estimatedUsdOf,
  type NetworkOutages,
  networkOutagesOf,
  type RepoFault,
  repoFaultsOf,
  SUPERVISE_LOG_FILE,
  type SupervisorExits,
  supervisorExitsOf,
  type UnstartedSessions,
  unstartedSessionsOf,
} from "./facts-machine.js";
import { groupNeeds, reasonCode } from "./facts-needs.js";

export { PACK_MOVES } from "./facts-extra.js";

export interface Fact<T> {
  value: T;
  /** The file or table and key the value was read from, for example `runs/2026-12-18/events.jsonl#module_merged`. */
  source: string;
}

/**
 * The event types the report relies on. The dispatcher and night controller (task 016) emit exactly
 * these, with the `data` fields named here:
 *
 * - `module_merged`: `pullRequest` (string), `gate`, `gitar`, `receipt` (strings, optional).
 * - `module_refused`: `reason`, `evidence` (strings), `costUsd` (number, optional).
 * - `module_parked`: `reason` (string). A parked module needs a person.
 * - `module_skipped`: `reason` (string).
 * - `process_killed`, `night_restarted`: one event per kill and per restart.
 * - `sonar_delta`: `introduced`, `fixed` (numbers). `gitar_delta`: `raised`, `fixed` (numbers).
 * - `check_not_run`: `name`, `detail` (strings).
 */
export const REPORT_EVENT_TYPES = {
  merged: "module_merged",
  refused: "module_refused",
  parked: "module_parked",
  skipped: "module_skipped",
  killed: "process_killed",
  restarted: "night_restarted",
  sonar: "sonar_delta",
  gitar: "gitar_delta",
  checkNotRun: "check_not_run",
} as const;

export type EvalStatus = "passed" | "failed" | "not_run";

/** One check of the night's evaluations. A check that did not run has no score. */
export interface EvalResult {
  name: string;
  status: EvalStatus;
  score: number | null;
  detail: string;
}

/** The part of an approval record the report reads; `PermissionRequestRecord` fits. */
export interface ApprovalLike {
  status: string;
  toolName: string;
  reason: string;
  runId?: string;
  metadata?: Record<string, unknown>;
  /** What was asked: `pr` above 0 names the pull request to review. */
  arguments?: Record<string, unknown>;
  /** When the approval was asked for, ISO 8601, for how long it has waited. */
  createdAt?: string;
}

export interface FactSources {
  /** The directory that holds `<epoch>/`, normally `runs`. */
  runsRoot: string;
  /** `SUNSET_HOME/budget`. */
  budgetDir: string;
  /** `config/eol.json`. */
  eolFile: string;
  /** The night cap in dollars, after `parseBudget`. */
  capUsd?: number;
  approvals?: readonly ApprovalLike[];
  evals?: readonly EvalResult[];
  /** The night's events when the caller has read them already, so they are not parsed twice. */
  events?: readonly CrewEvent[];
  /** The night's window, for the greeting. */
  window?: { start: string; end: string; timeZone: string };
  /** The roster's repositories and packs, for the progress against end of life. */
  roster?: readonly { repo: string; packs: readonly string[] }[];
  /** Where people approve: `DASHBOARD_PUBLIC_URL` when set, else the loopback address. */
  dashboardUrl?: string;
}

/** The loopback address of the dashboard, used for the approval link when no public URL is set. */
export const LOOPBACK_DASHBOARD_URL = "http://127.0.0.1:4180/";

/** One thing that needs a person, with the modules it holds up. */
export interface NeedItem {
  repo: Fact<string>;
  module: Fact<string>;
  /** `parked`, `approval: merge` or `budget stop`. */
  what: Fact<string>;
  reason: Fact<string>;
  /** What to do, in words or as the exact command. */
  action: Fact<string>;
  waited: Fact<string>;
  /** The wait in milliseconds; null when not recorded. */
  waitedMs?: Fact<number | null>;
  links: Fact<{ label: string; url: string }[]>;
  /** Short names of the modules parked only because of this item. */
  blocks: Fact<string[]>;
  approval: Fact<boolean>;
}

/** An attempt the Challenger refused, whether or not the module went on. */
export interface RefusedAttemptFact extends ModuleId {
  attempt: Fact<number | null>;
  gate: Fact<string>;
  reason: Fact<string>;
  evidence: Fact<string>;
  /** How the module ended: `merged`, `refused`, `parked`, `skipped` or `not finished`. */
  ended: Fact<string>;
}

export interface SkippedFact extends ModuleId {
  reason: Fact<string>;
}

/** One pull request opened tonight, with each check's result and Tirion's use for the module. */
export interface PrCard extends ModuleId {
  pullRequest: Fact<string>;
  checks: Fact<CheckFact[]>;
  costUsd: Fact<number | null>;
  inputTokens: Fact<number | null>;
  outputTokens: Fact<number | null>;
}

/** `passed`, `failed`, `not_applicable`, `not_run` or `unknown`: one check of a merged module. */
export type CheckState = "passed" | "failed" | "not_applicable" | "not_run" | "unknown";

export interface CheckFact {
  name: string;
  state: CheckState;
}

/** What a merged module changed; a value the events and receipts do not carry is `null`. */
export interface ChangeFacts {
  filesChanged: Fact<number | null>;
  linesAdded: Fact<number | null>;
  linesRemoved: Fact<number | null>;
  testsBefore: Fact<number | null>;
  testsAfter: Fact<number | null>;
  classBefore: Fact<number | null>;
  classAfter: Fact<number | null>;
}

export interface ProgressFact {
  label: Fact<string>;
  done: Fact<number>;
  total: Fact<number>;
  percent: Fact<number>;
  /** Filled cells of ten. */
  cells: Fact<number>;
  endOfLife: Fact<string | null>;
  /** Days from the epoch to the source runtime's end of life; negative once it has passed. */
  days: Fact<number | null>;
  /** Who ends the support and which, for example `Oracle Premier Support`. */
  support: Fact<string | null>;
  /** The vendor page the date comes from, when `config/eol.json` names one. */
  eolSource: Fact<string | null>;
}

interface ModuleId {
  repo: Fact<string>;
  module: Fact<string>;
}

export interface MergedFact extends ModuleId {
  pullRequest: Fact<string | null>;
  gate: Fact<string>;
  gitar: Fact<string>;
  /** `passed`, `not_applicable` (no delegated worker patch), `failed`, `not_run` or `unknown`. */
  releaseGate: Fact<string>;
  receipt: Fact<string | null>;
  /** `person` when a person merged the pull request on GitHub before the crew did. */
  mergedBy?: Fact<string>;
  /** SonarQube, Gitar, Oracle, Behaviour and Release gate, in this order. */
  checks: Fact<CheckFact[]>;
  changes: ChangeFacts;
}

export interface RefusedFact extends ModuleId {
  reason: Fact<string>;
  evidence: Fact<string>;
  costUsd: Fact<number>;
  /** At most 12 cleaned lines of the refused patch around `file:line` of the evidence; empty when unknown. */
  hunk: Fact<string[]>;
}

export interface PersonFact extends ModuleId {
  what: Fact<string>;
  reason: Fact<string>;
  /** The link or the exact command. */
  action: Fact<string>;
  /** How long it has waited at the end of the night, in words. */
  waited: Fact<string>;
  /** The same wait in milliseconds; null when not recorded. Absent in nights stored before it. */
  waitedMs?: Fact<number | null>;
}

export interface EvalFact {
  name: Fact<string>;
  status: Fact<EvalStatus>;
  score: Fact<number | null>;
  detail: Fact<string>;
}

export interface BurnFact {
  label: Fact<string>;
  endOfLife: Fact<string>;
  /** Days from the epoch to the end-of-life date: negative once it has passed. */
  days: Fact<number>;
}

export interface NotRunFact {
  name: Fact<string>;
  detail: Fact<string>;
}

export interface NightFacts {
  epoch: Fact<string>;
  merged: MergedFact[];
  refused: RefusedFact[];
  needsPerson: PersonFact[];
  counts: {
    merged: Fact<number>;
    refused: Fact<number>;
    parked: Fact<number>;
    skipped: Fact<number>;
    /** Attempts the Challenger refused, whatever became of the module. */
    refusedAttempts: Fact<number>;
  };
  refusedAttempts: RefusedAttemptFact[];
  skippedModules: SkippedFact[];
  /** `needsPerson` grouped by root cause: one item per cause. */
  needItems: NeedItem[];
  /** Checks that did not run only because an optional key is not set. */
  notConfigured: NotRunFact[];
  prCards: PrCard[];
  /** The night's first and last event times as `HH:MM UTC`; null for a night with no events. */
  realWindow: Fact<string | null>;
  /** `HH:MM` the Scout began reading before the night's start; null when nothing came before it. */
  scoutingSince: Fact<string | null>;
  /** The supervisor's restarts from `supervise.log`; null when the file is absent. */
  supervisor: Fact<SupervisorExits | null>;
  /** Tirion sessions that never started, a fault of the machine; null when there is none. */
  unstarted: Fact<UnstartedSessions | null>;
  /** Repositories the machine could not clone or scout, with the reason; a fault of the machine. */
  repoFaults: Fact<RepoFault[]>;
  /** How often and how long the network was gone (task 096); null when it never was. */
  networkOutages?: Fact<NetworkOutages | null>;
  /** How often, how long and why the model account was refused (task 104); null when never. */
  accountHolds?: Fact<AccountHolds | null>;
  /** `Next night: 22:00 UTC, cap $12.00.` from the config. */
  nextNight: Fact<string>;
  kills: Fact<number>;
  restarts: Fact<number>;
  effectsTotal: Fact<number>;
  /** Side effects performed more than once, counted as `count-effects` counts them. */
  repeatedEffects: Fact<number>;
  sonarIntroduced: Fact<number>;
  sonarFixed: Fact<number>;
  gitarRaised: Fact<number>;
  gitarFixed: Fact<number>;
  cost: {
    spentUsd: Fact<number>;
    /** The part of `spentUsd` settled as an estimate for sessions that reported no cost. */
    estimatedUsd: Fact<number>;
    capUsd: Fact<number | null>;
    previousUsd: Fact<number | null>;
    previousEpoch: Fact<string | null>;
  };
  evals: EvalFact[];
  eolSource: Fact<string>;
  burnDown: BurnFact[];
  notRun: NotRunFact[];
  /** Picked by `pickWeakest`, never by hand. */
  weakest: Fact<string>;
  greeting: {
    /** For example `22:00 to 05:00 UTC`; null when the window is not known. */
    window: Fact<string | null>;
    moved: Fact<number>;
    queued: Fact<number>;
    /** For example `Java 17`. */
    target: Fact<string>;
    /** Things in "What went wrong" that are not zero. */
    wentWrong: Fact<number>;
  };
  /** At most five lines of `night-shift.log`, chosen by `pickNightLines`, in time order. */
  nightLines: Fact<string>[];
  retried: Fact<number>;
  /** Items of "Needs you" beyond the three the chat version names. */
  needsMore: Fact<number>;
  progress: ProgressFact[];
  perModuleUsd: Fact<number | null>;
  /** Tirion's session usage over the night's attempts; null when no attempt recorded it. */
  tokensInput: Fact<number | null>;
  tokensOutput: Fact<number | null>;
  /** The night's end reason, for example `budget_stop`. */
  endReason: Fact<string | null>;
  /**
   * The first line of the crew's own fault that ended the night (end reason `fault`, task 067); null
   * for any other end. The report and the chat message name it first.
   */
  fault: Fact<string | null>;
  /** Milliseconds the night was held back by budget pacing (`budget_paced` to `budget_unpaced`). */
  pacedMs: Fact<number>;
  /** Gitar findings the crew answered (task 106), and whether Gitar closed or kept each. */
  answeredFindings?: Fact<AnsweredFinding[]>;
}

export interface AnsweredFinding {
  repo: string;
  title: string;
  closed: boolean;
}

/** One entry per answered finding, from `finding_answer_accepted` and `finding_answer_kept`. */
export function answeredFindingsOf(events: readonly CrewEvent[]): AnsweredFinding[] {
  const out: AnsweredFinding[] = [];
  for (const event of events) {
    const kind = event.kind.split(".").at(-1);
    if (kind !== "finding_answer_accepted" && kind !== "finding_answer_kept") continue;
    const titles = text(event.data, "findings") ?? "";
    for (const title of titles.split("; ")) {
      if (title === "") continue;
      out.push({
        repo: event.repo ?? "unknown repository",
        title,
        closed: kind === "finding_answer_accepted",
      });
    }
  }
  return out;
}

/** Kinds of a step that ran again: a flaky rerun, a module retry, a run followed by a new one. */
const RETRY_KINDS: ReadonlySet<string> = new Set(["flaky_rerun", "module_retry", "resubmitted"]);

/** How many "Needs you" items the chat version names before "and N more". */
export const CHAT_NEEDS_LIMIT = 3;

const DAY_MS = 86_400_000;
// A number grouped in thousands (`1,732`) is one number, tried before a plain one.
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

/** Every number in a text, as numbers, so `12.50` and `12.5` are the same, and `1,732` is 1732. */
export function numbersIn(text: string): number[] {
  return (text.match(NUMBER) ?? []).map((n) => Number(n.replaceAll(",", "")));
}

/** The multiset of numbers in `value`: numbers themselves and the digits in strings. */
export function factNumbers(
  value: unknown,
  into: Map<number, number> = new Map(),
): Map<number, number> {
  const add = (n: number) => into.set(n, (into.get(n) ?? 0) + 1);
  if (typeof value === "number") add(Math.abs(value));
  else if (typeof value === "string") for (const n of numbersIn(value)) add(n);
  else if (Array.isArray(value)) for (const item of value) factNumbers(item, into);
  else if (value !== null && typeof value === "object")
    for (const item of Object.values(value)) factNumbers(item, into);
  return into;
}

const cents = (usd: number) => Math.round(usd * 100) / 100;

function text(data: CrewEvent["data"], key: string): string | undefined {
  const value = data?.[key];
  return typeof value === "string" ? value : undefined;
}

function amount(data: CrewEvent["data"], key: string): number {
  const value = data?.[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function previousEpoch(budgetDir: string, epoch: string): string | undefined {
  if (!existsSync(budgetDir)) return undefined;
  return readdirSync(budgetDir)
    .map((name) => /^(\d{4}-\d{2}-\d{2})\.sqlite$/.exec(name)?.[1])
    .filter((name): name is string => name !== undefined && compareCodeUnits(name, epoch) < 0)
    .toSorted(compareCodeUnits)
    .at(-1);
}

interface Ended {
  event: CrewEvent;
}

function endStates(events: readonly CrewEvent[]): Map<string, Ended> {
  const ended = new Map<string, Ended>();
  const terminal: readonly string[] = [
    REPORT_EVENT_TYPES.merged,
    REPORT_EVENT_TYPES.refused,
    REPORT_EVENT_TYPES.parked,
    REPORT_EVENT_TYPES.skipped,
  ];
  for (const event of events) {
    if (!terminal.includes(event.kind) || event.repo === undefined || event.module === undefined)
      continue;
    // The last terminal event of a module wins, so a module that restarted is counted once.
    ended.set(JSON.stringify([event.repo, event.module]), { event });
  }
  return ended;
}

function sumData(events: readonly CrewEvent[], kind: string, key: string): number {
  return events
    .filter((event) => event.kind === kind)
    .reduce((sum, event) => sum + amount(event.data, key), 0);
}

function burnDown(
  eolFile: string,
  epoch: string,
): {
  source: Fact<string>;
  entries: BurnFact[];
  raw: readonly EolEntry[];
  problem?: string;
} {
  const empty = { value: "", source: EOL_FILE };
  let config: ReturnType<typeof parseEol>;
  try {
    config = parseEol(readFileSync(eolFile, "utf8"), EOL_FILE);
  } catch (error) {
    return {
      source: empty,
      entries: [],
      raw: [],
      problem: error instanceof Error ? error.message : String(error),
    };
  }
  const base = Date.parse(`${epoch}T00:00:00Z`);
  const entries = config.entries
    .map((entry) => {
      const key = `${EOL_FILE}#${entry.product} ${entry.cycle} ${entry.support}`;
      return {
        label: { value: `${entry.product} ${entry.cycle} (${entry.support})`, source: key },
        endOfLife: { value: entry.endOfLife, source: key },
        days: {
          value: Math.round((Date.parse(`${entry.endOfLife}T00:00:00Z`) - base) / DAY_MS),
          source: key,
        },
      };
    })
    .toSorted(
      (a, b) =>
        compareCodeUnits(a.endOfLife.value, b.endOfLife.value) ||
        compareCodeUnits(a.label.value, b.label.value),
    );
  return {
    source: { value: `${config.source}, retrieved ${config.retrieved}`, source: EOL_FILE },
    entries,
    raw: config.entries,
  };
}

/**
 * The weakest result of the night, by a fixed rule: the run check with the lowest score below
 * full marks (ties by name, by code unit); else the refusal that cost most (ties by repository and
 * module); else a statement that nothing was weak.
 */
export function pickWeakest(
  evals: readonly EvalFact[],
  refused: readonly RefusedFact[],
  source: string,
): Fact<string> {
  const scored = evals
    .filter((e) => e.score.value !== null && e.score.value < 1)
    .toSorted(
      (a, b) =>
        (a.score.value ?? 0) - (b.score.value ?? 0) || compareCodeUnits(a.name.value, b.name.value),
    );
  const low = scored[0];
  if (low !== undefined)
    return {
      value: `Lowest check score: ${low.name.value} at ${low.score.value}. ${low.detail.value}`,
      source: low.score.source,
    };
  const costly = refused.toSorted(
    (a, b) =>
      b.costUsd.value - a.costUsd.value ||
      compareCodeUnits(a.repo.value, b.repo.value) ||
      compareCodeUnits(a.module.value, b.module.value),
  )[0];
  if (costly !== undefined)
    return {
      value: `Most expensive refusal: ${costly.repo.value}/${costly.module.value} (${costly.reason.value}), $${costly.costUsd.value}.`,
      source: costly.reason.source,
    };
  return {
    value: "No weak result: every check that ran scored full and nothing was refused.",
    source,
  };
}

/** Reads one night's stores and run directory into `NightFacts`. */
export function collectFacts(epoch: string, sources: FactSources): NightFacts {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(epoch))
    throw new Error(`epoch ${epoch} is not a YYYY-MM-DD date`);
  const dir = join(sources.runsRoot, epoch);
  const rel = `runs/${epoch}`;
  const eventsSource = `${rel}/events.jsonl`;
  const events = sources.events ?? readEvents(dir);
  const ended = endStates(events);
  const receipts = new Map<string, string>();
  const receiptRows = readJsonLines(join(dir, "receipts.jsonl"));
  // How long something waited is measured to the night's end, not to events appended after it.
  const referenceMs = nightEndMsOf(events);
  const waitedSince = (ts: string | undefined, src: string): Fact<string> => {
    const since = ts === undefined ? Number.NaN : Date.parse(ts);
    return {
      value:
        Number.isNaN(since) || Number.isNaN(referenceMs)
          ? "not recorded"
          : formatWait(referenceMs - since),
      source: src,
    };
  };
  const waitedMsSince = (ts: string | undefined, src: string): Fact<number | null> => {
    const since = ts === undefined ? Number.NaN : Date.parse(ts);
    return {
      value:
        Number.isNaN(since) || Number.isNaN(referenceMs) ? null : Math.max(0, referenceMs - since),
      source: src,
    };
  };
  /** An `attempt_limit` reason says what the module's last attempt ended in, when the events hold it. */
  const parkedReason = (reason: string, repo: string, module: string): string => {
    if (reasonCode(reason) !== "attempt_limit") return reason;
    const last = lastAttemptEnd(events, repo, module);
    return last === null ? reason : `${reason}; ${last}`;
  };
  for (const row of receiptRows) {
    if (
      typeof row.repo === "string" &&
      typeof row.module === "string" &&
      typeof row.receipt === "string"
    )
      receipts.set(JSON.stringify([row.repo, row.module]), row.receipt);
  }

  const merged: MergedFact[] = [];
  const refused: RefusedFact[] = [];
  const needsPerson: PersonFact[] = [];
  let skipped = 0;
  const skippedModules: SkippedFact[] = [];
  const ids = [...ended.entries()].toSorted((a, b) => compareCodeUnits(a[0], b[0]));
  for (const [key, { event }] of ids) {
    const src = `${eventsSource}#${event.kind}:${event.repo}/${event.module}`;
    const id = {
      repo: { value: event.repo ?? "", source: src },
      module: { value: event.module ?? "", source: src },
    };
    const data = event.data;
    if (event.kind === REPORT_EVENT_TYPES.merged) {
      const receipt = receipts.get(key) ?? text(data, "receipt") ?? null;
      merged.push({
        ...id,
        pullRequest: { value: text(data, "pullRequest") ?? null, source: src },
        gate: { value: text(data, "gate") ?? "unknown", source: src },
        gitar: { value: text(data, "gitar") ?? "unknown", source: src },
        releaseGate: { value: text(data, "releaseGate") ?? "unknown", source: src },
        ...(text(data, "mergedBy") === undefined
          ? {}
          : { mergedBy: { value: text(data, "mergedBy") ?? "", source: src } }),
        receipt: {
          value: receipt,
          source: receipts.has(key) ? `${rel}/receipts.jsonl#${event.repo}/${event.module}` : src,
        },
        checks: mergedChecks(data, src),
        changes: changesOf(
          [
            ...events
              .filter((e) => e.repo === event.repo && e.module === event.module)
              .map((e) => e.data),
            ...receiptRows.filter((r) => r.repo === event.repo && r.module === event.module),
          ],
          src,
        ),
      });
    } else if (event.kind === REPORT_EVENT_TYPES.refused) {
      refused.push({
        ...id,
        reason: { value: text(data, "reason") ?? "unknown", source: src },
        evidence: { value: text(data, "evidence") ?? "", source: src },
        costUsd: { value: cents(amount(data, "costUsd")), source: src },
        hunk: {
          value: refusedHunk(
            dir,
            event.repo ?? "",
            event.module ?? "",
            text(data, "evidence") ?? "",
          ),
          source: `${rel}/patches`,
        },
      });
    } else if (event.kind === REPORT_EVENT_TYPES.parked) {
      needsPerson.push({
        ...id,
        what: { value: "parked", source: src },
        reason: {
          value: parkedReason(
            text(data, "reason") ?? "no reason recorded",
            event.repo ?? "",
            event.module ?? "",
          ),
          source: src,
        },
        action: { value: `pnpm sunset status --epoch ${epoch}`, source: src },
        waited: waitedSince(event.ts, src),
        waitedMs: waitedMsSince(event.ts, src),
      });
    } else {
      skipped += 1;
      skippedModules.push({
        ...id,
        reason: { value: text(data, "reason") ?? "no reason recorded", source: src },
      });
    }
  }
  const parked = needsPerson.length;
  for (const approval of sources.approvals ?? []) {
    const meta = approval.metadata ?? {};
    if (approval.status !== "pending" || approval.runId !== epoch) continue;
    const src = `approvals#${approval.toolName}`;
    const pr = approval.arguments?.pr;
    const prUrl =
      typeof pr === "number" && pr > 0 && typeof meta.repo === "string" && meta.repo !== ""
        ? `https://github.com/${meta.repo}/pull/${pr}`
        : undefined;
    needsPerson.push({
      repo: { value: typeof meta.repo === "string" ? meta.repo : "", source: src },
      module: { value: typeof meta.module === "string" ? meta.module : "", source: src },
      what: { value: `approval: ${approval.toolName}`, source: src },
      reason: { value: approval.reason, source: src },
      action: {
        value:
          prUrl ??
          (typeof meta.url === "string"
            ? meta.url
            : "approve in the chat message, or with the approval link in the dashboard"),
        source: src,
      },
      waited: waitedSince(approval.createdAt, src),
      waitedMs: waitedMsSince(approval.createdAt, src),
    });
  }
  const endEvent = events.findLast((e) => e.kind.split(".").at(-1) === "night_ended");
  const endReason = text(endEvent?.data, "reason") ?? null;
  if (endReason === "budget_stop") {
    const src = `${eventsSource}#controller.night_ended`;
    needsPerson.push({
      repo: { value: "", source: src },
      module: { value: "", source: src },
      what: { value: "budget stop", source: src },
      reason: { value: "the night stopped at its budget cap", source: src },
      action: {
        value: `raise NIGHT_BUDGET_USD, then pnpm sunset resume --epoch ${epoch}`,
        source: src,
      },
      waited: waitedSince(endEvent?.ts, src),
      waitedMs: waitedMsSince(endEvent?.ts, src),
    });
  }

  const prOf = pullRequestIndex(events);
  const needItems = groupNeeds(needsPerson, {
    dashboardUrl: sources.dashboardUrl ?? LOOPBACK_DASHBOARD_URL,
    pullRequestOf: (repo, module) => prOf.get(JSON.stringify([repo, module])),
  });
  const attemptsRefused = refusedAttemptsOf(events, ended, eventsSource);
  const usage = usageOf(events);
  const prCards = prCardsOf(events, merged, sources.approvals ?? [], epoch, prOf, usage);

  const effects = countEffects(dir);
  const budgetSource = `budget/${epoch}.sqlite#reservations`;
  const prev = previousEpoch(sources.budgetDir, epoch);
  const evals: EvalFact[] = (sources.evals ?? []).map((e) => {
    const src = `evals#${e.name}`;
    return {
      name: { value: e.name, source: src },
      status: { value: e.status, source: src },
      score: { value: e.status === "not_run" ? null : e.score, source: src },
      detail: { value: e.detail, source: src },
    };
  });
  const allNotRun: NotRunFact[] = events
    .filter((e) => e.kind === REPORT_EVENT_TYPES.checkNotRun)
    .map((e) => ({
      name: {
        value: text(e.data, "name") ?? "unnamed check",
        source: `${eventsSource}#check_not_run`,
      },
      detail: { value: text(e.data, "detail") ?? "", source: `${eventsSource}#check_not_run` },
    }));
  for (const e of evals)
    if (e.status.value === "not_run") allNotRun.push({ name: e.name, detail: e.detail });
  const burn = burnDown(sources.eolFile, epoch);
  if (burn.problem !== undefined)
    allNotRun.push({
      name: { value: "burn-down", source: EOL_FILE },
      detail: { value: burn.problem, source: EOL_FILE },
    });

  // A check that did not run for want of an optional key is "not configured", not a problem.
  const missingKey = (n: NotRunFact) => OPTIONAL_KEYS.some((key) => n.detail.value.includes(key));
  const notConfigured = allNotRun.filter(missingKey);
  const notRun = allNotRun.filter((n) => !missingKey(n));

  const count = (value: number, kind: string): Fact<number> => ({
    value,
    source: `${eventsSource}#${kind}`,
  });
  const eventCount = (kind: string) => events.filter((e) => e.kind === kind).length;
  const retried = events.filter((e) => RETRY_KINDS.has(e.kind.split(".").at(-1) ?? e.kind)).length;
  const failedEvals = evals.filter((e) => e.status.value === "failed").length;
  const disturbed =
    eventCount(REPORT_EVENT_TYPES.killed) > 0 ||
    eventCount(REPORT_EVENT_TYPES.restarted) > 0 ||
    effects.repeated > 0;
  const budgetStopped = needsPerson.some((p) => p.what.value === "budget stop");
  const timeZone = sources.window?.timeZone;
  const plainLines = readPlainLog(dir, events);
  const supervisor = supervisorExitsOf(dir, plainLines);
  const restarted = supervisor !== null && supervisor.stopped > 0;
  const unstarted = unstartedSessionsOf(
    events,
    (repo, module) =>
      ended.get(JSON.stringify([repo, module]))?.event.kind === REPORT_EVENT_TYPES.parked,
    timeZone,
  );
  const repoFaults = repoFaultsOf(events);
  const outages = networkOutagesOf(events);
  const holds = accountHoldsOf(events);
  // One "What went wrong" line each: modules that ended refused, parks, retries, restarts, a budget
  // stop, then the checks that failed or did not run.
  const wentWrong =
    (refused.length > 0 ? 1 : 0) +
    (parked > 0 ? 1 : 0) +
    (budgetStopped ? 1 : 0) +
    (disturbed ? 1 : 0) +
    (restarted ? 1 : 0) +
    (unstarted === null ? 0 : 1) +
    (repoFaults.length === 0 ? 0 : 1) +
    (outages === null ? 0 : 1) +
    notRun.length +
    (retried > 0 ? 1 : 0) +
    failedEvals;
  // A night taken over after a kill plans again; the largest count is the night's, not the sum.
  const queuedPlanned = events
    .filter((e) => e.kind === "controller.planned")
    .reduce((most, e) => Math.max(most, amount(e.data, "modules")), 0);
  const handled = merged.length + refused.length + parked + skipped;
  const spentUsd = cents(nightSpentUsd(sources.budgetDir, epoch));
  const realWindow = realWindowOf(events, timeZone);
  const configured =
    sources.window === undefined
      ? null
      : `${sources.window.start} to ${sources.window.end} ${sources.window.timeZone}`;
  return {
    epoch: { value: epoch, source: rel },
    merged,
    refused,
    needsPerson,
    counts: {
      merged: count(merged.length, REPORT_EVENT_TYPES.merged),
      refused: count(refused.length, REPORT_EVENT_TYPES.refused),
      parked: count(parked, REPORT_EVENT_TYPES.parked),
      skipped: count(skipped, REPORT_EVENT_TYPES.skipped),
      refusedAttempts: count(attemptsRefused.length, "challenge_refused"),
    },
    refusedAttempts: attemptsRefused,
    skippedModules,
    needItems,
    notConfigured,
    prCards,
    realWindow: { value: realWindow, source: `${eventsSource}#first and last event` },
    scoutingSince: {
      value: scoutingSinceOf(events, timeZone),
      source: `${eventsSource}#first event, controller.planned`,
    },
    supervisor: {
      value: supervisor,
      source: `${rel}/${SUPERVISE_LOG_FILE}, ${rel}/${PLAIN_LOG_FILE}`,
    },
    unstarted: { value: unstarted, source: `${eventsSource}#tirion.error, tirion.session` },
    repoFaults: { value: repoFaults, source: `${eventsSource}#scout.failed` },
    networkOutages: {
      value: outages,
      source: `${eventsSource}#controller.network_lost, controller.network_back`,
    },
    accountHolds: {
      value: holds,
      source: `${eventsSource}#controller.account_refused, controller.account_back`,
    },
    nextNight: nextNightOf(sources),
    kills: count(eventCount(REPORT_EVENT_TYPES.killed), REPORT_EVENT_TYPES.killed),
    restarts: count(eventCount(REPORT_EVENT_TYPES.restarted), REPORT_EVENT_TYPES.restarted),
    effectsTotal: { value: effects.total, source: `${rel}/effects.jsonl` },
    repeatedEffects: { value: effects.repeated, source: `${rel}/effects.jsonl` },
    sonarIntroduced: count(
      sumData(events, REPORT_EVENT_TYPES.sonar, "introduced"),
      REPORT_EVENT_TYPES.sonar,
    ),
    sonarFixed: count(sumData(events, REPORT_EVENT_TYPES.sonar, "fixed"), REPORT_EVENT_TYPES.sonar),
    gitarRaised: count(
      sumData(events, REPORT_EVENT_TYPES.gitar, "raised"),
      REPORT_EVENT_TYPES.gitar,
    ),
    gitarFixed: count(sumData(events, REPORT_EVENT_TYPES.gitar, "fixed"), REPORT_EVENT_TYPES.gitar),
    cost: {
      spentUsd: { value: spentUsd, source: budgetSource },
      estimatedUsd: {
        value: estimatedUsdOf(events),
        source: `${eventsSource}#tirion.settled estimated`,
      },
      capUsd: { value: sources.capUsd ?? null, source: "config/budget.json, NIGHT_BUDGET_USD" },
      previousUsd: {
        value: prev === undefined ? null : cents(nightSpentUsd(sources.budgetDir, prev)),
        source: prev === undefined ? "budget" : `budget/${prev}.sqlite#reservations`,
      },
      previousEpoch: { value: prev ?? null, source: "budget" },
    },
    evals,
    eolSource: burn.source,
    burnDown: burn.entries,
    notRun,
    weakest: pickWeakest(evals, refused, eventsSource),
    greeting: {
      window: {
        // The night's real times, when they are not the configured window (a short or compressed night).
        value: realWindow === null || realWindow === configured ? configured : realWindow,
        source:
          realWindow === null ? "config/nightly.json" : `${eventsSource}, config/nightly.json`,
      },
      moved: count(merged.length, REPORT_EVENT_TYPES.merged),
      queued: count(Math.max(queuedPlanned, handled), "controller.planned"),
      target: { value: targetLabel(sources.roster ?? []), source: "config/roster.yml" },
      wentWrong: count(wentWrong, "what_went_wrong"),
    },
    nightLines: pickNightLines(plainLines).map((line) => ({
      value: line,
      source: `${rel}/${PLAIN_LOG_FILE}`,
    })),
    retried: count(retried, "retries"),
    needsMore: count(Math.max(0, needItems.length - CHAT_NEEDS_LIMIT), "needs_you"),
    progress: progressFacts({
      epoch,
      roster: sources.roster ?? [],
      events,
      merged: merged.map((m) => ({ repo: m.repo.value, module: m.module.value })),
      eol: burn.raw,
      source: `${rel}/events.jsonl#scout_done, ${EOL_FILE}`,
    }),
    perModuleUsd: {
      value: merged.length === 0 ? null : cents(spentUsd / merged.length),
      source: budgetSource,
    },
    tokensInput: { value: usage.total.input, source: `${eventsSource}#tirion_outcome` },
    tokensOutput: { value: usage.total.output, source: `${eventsSource}#tirion_outcome` },
    endReason: { value: endReason, source: `${eventsSource}#night_ended` },
    fault: {
      value: endReason === "fault" ? (text(endEvent?.data, "fault") ?? "unknown fault") : null,
      source: `${eventsSource}#controller.fault_ended`,
    },
    pacedMs: { value: pacedMsOf(events, endEvent?.ts), source: `${eventsSource}#budget_paced` },
    answeredFindings: {
      value: answeredFindingsOf(events),
      source: `${eventsSource}#finding_answer_accepted, finding_answer_kept`,
    },
  };
}

/** Time between each `budget_paced` and the next `budget_unpaced`; a hold still open ends with the night. */
export function pacedMsOf(
  events: readonly { kind: string; ts: string }[],
  endTs: string | undefined,
): number {
  let total = 0;
  let since: number | undefined;
  let last = 0;
  for (const e of events) {
    const at = Date.parse(e.ts);
    if (Number.isNaN(at)) continue;
    last = Math.max(last, at);
    const base = e.kind.split(".").at(-1);
    if (base === "budget_paced") since ??= at;
    else if (base === "budget_unpaced" && since !== undefined) {
      total += Math.max(0, at - since);
      since = undefined;
    }
  }
  if (since !== undefined) {
    const end = endTs === undefined ? last : Date.parse(endTs);
    total += Math.max(0, (Number.isNaN(end) ? last : end) - since);
  }
  return total;
}
