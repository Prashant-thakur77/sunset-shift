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
  EOL_FILE,
  nightSpentUsd,
  parseEol,
  readEvents,
  readJsonLines,
} from "@sunset-shift/core";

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
}

export interface RefusedFact extends ModuleId {
  reason: Fact<string>;
  evidence: Fact<string>;
  costUsd: Fact<number>;
}

export interface PersonFact extends ModuleId {
  what: Fact<string>;
  reason: Fact<string>;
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
  };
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
}

const DAY_MS = 86_400_000;
const NUMBER = /\d+(?:\.\d+)?/g;

/** Every number in a text, as numbers, so `12.50` and `12.5` are the same. */
export function numbersIn(text: string): number[] {
  return (text.match(NUMBER) ?? []).map(Number);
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

/** The performed effects in `effects.jsonl`, counted as `scripts/count-effects.ts` counts them. */
function countEffects(dir: string): { total: number; repeated: number } {
  const byKey = new Map<string, number>();
  let total = 0;
  for (const line of readJsonLines(join(dir, "effects.jsonl"))) {
    if (typeof line.key !== "string") continue;
    // The report's own email is sent after the report is built. Counting it would change the
    // report, and so its hash, and a restarted Clerk would send a second mail.
    if (line.action === "send_email") continue;
    total += 1;
    byKey.set(line.key, (byKey.get(line.key) ?? 0) + 1);
  }
  let repeated = 0;
  for (const count of byKey.values()) if (count > 1) repeated += count - 1;
  return { total, repeated };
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
): { source: Fact<string>; entries: BurnFact[]; problem?: string } {
  const empty = { value: "", source: EOL_FILE };
  let config: ReturnType<typeof parseEol>;
  try {
    config = parseEol(readFileSync(eolFile, "utf8"), EOL_FILE);
  } catch (error) {
    return {
      source: empty,
      entries: [],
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
  for (const row of readJsonLines(join(dir, "receipts.jsonl"))) {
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
        receipt: {
          value: receipt,
          source: receipts.has(key) ? `${rel}/receipts.jsonl#${event.repo}/${event.module}` : src,
        },
      });
    } else if (event.kind === REPORT_EVENT_TYPES.refused) {
      refused.push({
        ...id,
        reason: { value: text(data, "reason") ?? "unknown", source: src },
        evidence: { value: text(data, "evidence") ?? "", source: src },
        costUsd: { value: cents(amount(data, "costUsd")), source: src },
      });
    } else if (event.kind === REPORT_EVENT_TYPES.parked) {
      needsPerson.push({
        ...id,
        what: { value: "parked", source: src },
        reason: { value: text(data, "reason") ?? "no reason recorded", source: src },
      });
    } else {
      skipped += 1;
    }
  }
  const parked = needsPerson.length;
  for (const approval of sources.approvals ?? []) {
    const meta = approval.metadata ?? {};
    if (approval.status !== "pending" || approval.runId !== epoch) continue;
    const src = `approvals#${approval.toolName}`;
    needsPerson.push({
      repo: { value: typeof meta.repo === "string" ? meta.repo : "", source: src },
      module: { value: typeof meta.module === "string" ? meta.module : "", source: src },
      what: { value: `approval: ${approval.toolName}`, source: src },
      reason: { value: approval.reason, source: src },
    });
  }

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
  const notRun: NotRunFact[] = events
    .filter((e) => e.kind === REPORT_EVENT_TYPES.checkNotRun)
    .map((e) => ({
      name: {
        value: text(e.data, "name") ?? "unnamed check",
        source: `${eventsSource}#check_not_run`,
      },
      detail: { value: text(e.data, "detail") ?? "", source: `${eventsSource}#check_not_run` },
    }));
  for (const e of evals)
    if (e.status.value === "not_run") notRun.push({ name: e.name, detail: e.detail });
  const burn = burnDown(sources.eolFile, epoch);
  if (burn.problem !== undefined)
    notRun.push({
      name: { value: "burn-down", source: EOL_FILE },
      detail: { value: burn.problem, source: EOL_FILE },
    });

  const count = (value: number, kind: string): Fact<number> => ({
    value,
    source: `${eventsSource}#${kind}`,
  });
  const eventCount = (kind: string) => events.filter((e) => e.kind === kind).length;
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
    },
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
      spentUsd: { value: cents(nightSpentUsd(sources.budgetDir, epoch)), source: budgetSource },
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
  };
}
