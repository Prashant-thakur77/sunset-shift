/**
 * The dashboard's answer for one night, computed from stored files only (`events.jsonl`,
 * `effects.jsonl`, the budget database, `config/eol.json` and the approval store). Nothing here reads
 * the clock or the state of a running crew, so the same files give the same answer before and after
 * a crew restart. The counts and the burn-down come from the Clerk's `collectFacts`.
 *
 * Event types read, in addition to those in `REPORT_EVENT_TYPES`:
 * - `module_queued`, `module_started`: a module's start; `data.dependsOn` (strings, `repo/module`).
 * - `controller.heartbeat`: `data.inProgress`, entries `{ module: "repo/module", step }`; the first whose key is a known module.
 * - `controller.resubmitted`, `controller.already_submitted`: a module's run picked up again (resumes).
 *   `effect.reused`: a journal hit.
 * - `controller.night_ended`: the night is over.
 * - `data.traceUrl`, `data.sonarUrl`, `data.gitarUrl`: links, shown only when present (http or https).
 * - `controller.planned`: the shift opens. `controller.night_ended`, `budget_checked` and `controller.planned`:
 *   `data.capUsd`, the night's own cap, which wins over the configured one, in that order.
 *
 * No local path leaves the server: every string of the view goes through `redactDeep`, the rule of
 * the morning report (`hidePaths`), applied line by line and tab by tab.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type CrewEvent,
  compareCodeUnits,
  listApprovals,
  readEvents,
  runDir,
} from "@sunset-shift/core";
import {
  APPROVAL_GROUP,
  CAUSES,
  causeOf,
  codeWords,
  collectFacts,
  estimatedUsdOf,
  hidePaths,
  NIGHT_START_KIND,
  nightEndMsOf,
  OTHER_GROUP,
  REPORT_EVENT_TYPES,
  SKIP_OTHER,
  shortReason,
  skipCause,
} from "@sunset-shift/report";

export type ModuleState = "merged" | "refused" | "parked" | "skipped" | "running" | "queued";

/** Where a module stands for a person: its state, `waiting` for an approval, or `notStarted`. */
export type Lane =
  "running" | "waiting" | "merged" | "refused" | "parked" | "skipped" | "notStarted";

export const LANES: readonly Lane[] = [
  "merged",
  "refused",
  "waiting",
  "parked",
  "skipped",
  "running",
  "notStarted",
];

/** The night's window from `config/nightly.json`. */
export interface ShiftWindow {
  start: string;
  end: string;
  timeZone: string;
}

/** Text with every local path replaced by `<local path>`, the report's rule, per line and per tab. */
export function redactText(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      line
        .split("\t")
        .map((part) => hidePaths(part))
        .join("\t"),
    )
    .join("\n");
}

/** A JSON value with `redactText` applied to every string in it, keys kept. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => redactDeep(item)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>))
      out[key] = redactDeep(item);
    return out as T;
  }
  return value;
}

const NOT_STARTED_MARK = "not started";

/**
 * One plain sentence for a reason, from the report's grouping: a skipped module's cause, or the
 * heading of the reason's group; the shortened, redacted reason when no group names it.
 */
export function causeSentence(reason: string, lane: Lane): string {
  if (lane === "waiting") return CAUSES[APPROVAL_GROUP]?.heading ?? "Waiting for your approval";
  if (lane === "notStarted") return "Not started tonight";
  if (lane === "skipped") {
    const skip = skipCause(reason);
    if (skip !== SKIP_OTHER) return skip;
  }
  const code = causeOf(reason);
  if (code === OTHER_GROUP) return wholeSentence(shortReason(reason));
  const known = Object.hasOwn(CAUSES, code) ? CAUSES[code] : undefined;
  return known?.heading ?? codeWords(code);
}

const UNNAMED = "Stopped for a reason the crew did not name";

/**
 * A shortened reason without its cut: the text up to its last whole clause (`. ` or `; `) when the
 * report shortened it with `…`; a fixed sentence when no clause is whole. The full reason stays in
 * `reason`.
 */
export function wholeSentence(text: string): string {
  if (!text.endsWith("…")) return text;
  const end = Math.max(text.lastIndexOf(". "), text.lastIndexOf("; "));
  return end > 0 ? text.slice(0, end) : UNNAMED;
}

/** The stations of the track, in order: a module stands at the furthest one it reached. */
export const STATIONS = [
  "Yard",
  "Tests",
  "Recipe",
  "Tirion",
  "Pull request",
  "SonarQube",
  "Gitar",
  "Challenger",
  "Main",
] as const;

export const STATION = {
  yard: 0,
  tests: 1,
  recipe: 2,
  tirion: 3,
  pullRequest: 4,
  sonar: 5,
  gitar: 6,
  challenger: 7,
  main: 8,
} as const;

/** What a module's events since its last `module_started` proved. */
export interface Travel {
  stops: Set<number>;
  sonarPassed: boolean;
  gitarSeen: boolean;
  gitarPassed: boolean;
}

export function newTravel(): Travel {
  return { stops: new Set(), sonarPassed: false, gitarSeen: false, gitarPassed: false };
}

const SIMPLE_STOPS: Readonly<Record<string, number>> = {
  module_started: STATION.tests,
  characterize_started: STATION.tests,
  codemod_started: STATION.recipe,
  "tirion.received": STATION.tirion,
  attempt_started: STATION.tirion,
  "gatekeeper.pull_request": STATION.pullRequest,
  "gatekeeper.check.challenger": STATION.challenger,
  module_merged: STATION.main,
};

/**
 * One event on a module's travel. The Gatekeeper writes `gatekeeper.sonar.<state>` and
 * `gatekeeper.gitar.<state>` while it waits, and `gatekeeper.check.sonar` / `gatekeeper.check.gitar`
 * with `data.status` when a gate answered; both forms count. `module_started` starts a new travel.
 */
export function travelOn(travel: Travel, event: Pick<CrewEvent, "kind" | "data">): Travel {
  const current = event.kind === "module_started" ? newTravel() : travel;
  const simple = SIMPLE_STOPS[event.kind];
  // The Characterizer's own Tirion run (`data.key` `characterize-…`) belongs to the Tests station.
  const characterizing =
    event.kind === "tirion.received" && (str(event.data, "key") ?? "").startsWith("characterize-");
  if (simple !== undefined && !characterizing) current.stops.add(simple);
  const status = str(event.data, "status");
  const isSonar =
    event.kind.startsWith("gatekeeper.sonar.") || event.kind === "gatekeeper.check.sonar";
  const isGitar =
    event.kind.startsWith("gatekeeper.gitar.") ||
    event.kind === "gatekeeper.gitar_waits_for_newer" ||
    event.kind === "gatekeeper.check.gitar";
  if (isSonar) {
    current.stops.add(STATION.sonar);
    if (event.kind === "gatekeeper.sonar.passed" || status === "passed") current.sonarPassed = true;
  }
  if (isGitar) {
    current.gitarSeen = true;
    if (event.kind === "gatekeeper.gitar.passed" || (isGitar && status === "passed"))
      current.gitarPassed = true;
  }
  if (current.sonarPassed && current.gitarSeen) current.stops.add(STATION.gitar);
  if (current.sonarPassed && current.gitarPassed) current.stops.add(STATION.challenger);
  return current;
}

/** The furthest station of a travel, `Yard` when it proved none. */
export function stationOf(travel: Travel): number {
  return Math.max(STATION.yard, ...travel.stops);
}

export interface Links {
  trace?: string;
  sonar?: string;
  gitar?: string;
}

export interface ModuleEntry {
  repo: string;
  module: string;
  state: ModuleState;
  lane: Lane;
  /** The full reason, local paths hidden. */
  reason: string | null;
  /** The reason in one plain sentence (`causeSentence`); null without a reason. */
  cause: string | null;
  dependencies: string[];
  pullRequest: string | null;
  attempts: number;
  links: Links;
  /** The furthest station reached since the last `module_started`, an index of `STATIONS`. */
  station: number;
  /** The stations its events proved, in order; a recipe-only module has no `Tirion` stop. */
  stops: number[];
}

/** A pull request a person has to merge themselves. */
export interface MergeNeed {
  repo: string;
  module: string;
  pullRequest: string;
  /** Its address, when the repository is `owner/name` on GitHub; else null. */
  url: string | null;
}

export interface NightView {
  epoch: string;
  startedAt: string | null;
  lastEventAt: string | null;
  finished: boolean;
  modules: ModuleEntry[];
  inProgress: { repo: string; module: string; step: string | null; ts: string } | null;
  /** The night's spend: `usedUsd` in all, `reportedUsd` as Tirion reported it, `estimatedUsd` estimated. */
  budget: {
    usedUsd: number;
    reportedUsd: number;
    estimatedUsd: number;
    capUsd: number | null;
    /** `night` when the cap is the night's own (from its events), `config` otherwise. */
    capFrom: "night" | "config" | null;
  };
  /** The shift's hours; every time is ISO 8601. */
  shift: {
    openedAt: string | null;
    endedAt: string | null;
    /** The first event, when it came before the shift opened (the Scout reading); else null. */
    scoutingSince: string | null;
    window: ShiftWindow | null;
  };
  counts: Record<Lane, number>;
  durability: { kills: number; stepsResumed: number; journalHits: number; stepsRunAgain: number };
  approvals: {
    id: string;
    action: string;
    reason: string;
    repo: string | null;
    module: string | null;
    requestedAt: string;
  }[];
  /** Pull requests waiting for a person to merge them (`awaiting merge of test pull request N`). */
  merges: MergeNeed[];
  eol: {
    label: string;
    endOfLife: string;
    days: number;
  }[];
  burnDown: { ts: string; left: number }[];
  links: Links;
  /**
   * Modules whose only event this night is `dispatcher.done`: finished on an earlier night. They are
   * left out of `modules`, `counts` and the burn-down.
   */
  finishedEarlier: number;
}

export interface NightSources {
  runsDir: string;
  budgetDir: string;
  eolFile: string;
  capUsd?: number;
  window?: ShiftWindow;
  /** The approval store; its pending requests for the epoch are listed. Skipped when the file is absent. */
  approvalStore: string;
}

export const EPOCH_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const TERMINAL: Record<string, ModuleState> = {
  [REPORT_EVENT_TYPES.merged]: "merged",
  [REPORT_EVENT_TYPES.refused]: "refused",
  [REPORT_EVENT_TYPES.parked]: "parked",
  [REPORT_EVENT_TYPES.skipped]: "skipped",
};

const LINK_KEYS = [
  ["traceUrl", "trace"],
  ["sonarUrl", "sonar"],
  ["gitarUrl", "gitar"],
] as const;

/** The kinds a worktree writes: `repo` is a worktree directory, `module` a step, never a module. */
const WORKTREE_KINDS: ReadonlySet<string> = new Set([
  "worktree_created",
  "worktree_reused",
  "worktree_kept",
]);

const EARLIER_KIND = "dispatcher.done";

/**
 * Whether an event names a module: it has `repo` and `module`, is not a worktree event, and is not
 * a worktree's step (a `repo` without `/` with a `module` ending in `:characterize`).
 */
export function namesModule(event: Pick<CrewEvent, "kind" | "repo" | "module">): boolean {
  if (event.repo === undefined || event.module === undefined) return false;
  if (WORKTREE_KINDS.has(event.kind)) return false;
  return event.repo.includes("/") || !event.module.endsWith(":characterize");
}

function str(data: CrewEvent["data"], key: string): string | undefined {
  const value = data?.[key];
  return typeof value === "string" ? value : undefined;
}

function isWebUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function linksOf(event: CrewEvent, into: Links): void {
  for (const [key, name] of LINK_KEYS) {
    const value = str(event.data, key);
    if (value !== undefined && isWebUrl(value)) into[name] = value;
  }
}

/** The modification time of an epoch's `events.jsonl` in milliseconds, or null when it has none. */
function eventsWrittenAt(runsDir: string, epoch: string): number | null {
  const file = join(runsDir, epoch, "events.jsonl");
  if (!existsSync(file)) return null;
  const stat = statSync(file);
  return stat.isFile() ? stat.mtimeMs : null;
}

/**
 * The epochs that have a run directory, the night most recently written to first: ordered by the
 * modification time of `events.jsonl`, latest first. Folders without an events file (seeded test
 * nights holding only manifests) come after every folder that has one. Equal times, and the folders
 * without an events file, keep date order, newest first. Night Control opens on the first entry.
 */
export function listEpochs(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir)
    .filter((name) => EPOCH_PATTERN.test(name) && statSync(join(runsDir, name)).isDirectory())
    .map((name) => ({ name, writtenAt: eventsWrittenAt(runsDir, name) }))
    .toSorted((a, b) => {
      if (a.writtenAt !== b.writtenAt) {
        if (a.writtenAt === null) return 1;
        if (b.writtenAt === null) return -1;
        return b.writtenAt - a.writtenAt;
      }
      return compareCodeUnits(b.name, a.name);
    })
    .map((entry) => entry.name);
}

function dependenciesOf(event: CrewEvent): string[] | undefined {
  const value = event.data?.dependsOn;
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

/**
 * The module in progress from a heartbeat's `data.inProgress`: the first entry that is an object whose
 * `module` string is a key (`<repo>/<module>`) of the view's module map. Repos and module paths may
 * both hold `/`, so the key is looked up, never split. Anything else gives null.
 */
function heartbeatModule(
  list: unknown,
  modules: ReadonlyMap<string, ModuleEntry>,
): { repo: string; module: string; step: string | null } | null {
  if (!Array.isArray(list)) return null;
  for (const item of list as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const name: unknown = (item as Record<string, unknown>).module;
    if (typeof name !== "string") continue;
    const found = modules.get(name);
    if (found === undefined) continue;
    const step: unknown = (item as Record<string, unknown>).step;
    return { repo: found.repo, module: found.module, step: typeof step === "string" ? step : null };
  }
  return null;
}

export async function buildNightView(epoch: string, sources: NightSources): Promise<NightView> {
  const events = readEvents(runDir(sources.runsDir, epoch));
  const facts = collectFacts(epoch, {
    runsRoot: sources.runsDir,
    budgetDir: sources.budgetDir,
    eolFile: sources.eolFile,
    ...(sources.capUsd === undefined ? {} : { capUsd: sources.capUsd }),
    ...(sources.window === undefined ? {} : { window: sources.window }),
    events,
  });

  const modules = new Map<string, ModuleEntry>();
  const links: Links = {};
  // One terminal time per module key: the last one, so a module that ends twice counts once.
  const terminalAt = new Map<string, string>();
  // The last heartbeat's entries, resolved after all events: it may precede its modules' events.
  let beat: { ts: string; entries: unknown } | null = null;
  let resumed = 0;
  let hits = 0;
  let finished = false;
  let nightCap: number | undefined;
  let checkedCap: number | undefined;
  let plannedCap: number | undefined;
  let openedAt: string | null = null;
  const started = new Set<string>();
  const travels = new Map<string, Travel>();
  // Modules with an event other than `dispatcher.done`: the rest were finished on an earlier night.
  const tonight = new Set<string>();
  for (const event of events) {
    linksOf(event, links);
    if (event.kind === "controller.resubmitted" || event.kind === "controller.already_submitted")
      resumed += 1;
    else if (event.kind === "effect.reused") hits += 1;
    else if (event.kind === "controller.night_ended") {
      finished = true;
      nightCap = numberOf(event.data, "capUsd") ?? nightCap;
    } else if (event.kind === "budget_checked" || event.kind.endsWith(".budget_checked")) {
      if (!finished) checkedCap = numberOf(event.data, "capUsd") ?? checkedCap;
    } else if (event.kind === NIGHT_START_KIND) {
      plannedCap = numberOf(event.data, "capUsd") ?? plannedCap;
      if (openedAt === null) openedAt = event.ts;
    } else if (event.kind === "controller.heartbeat")
      beat = { ts: event.ts, entries: event.data?.inProgress };
    if (event.repo === undefined || event.module === undefined || !namesModule(event)) continue;
    const key = `${event.repo}/${event.module}`;
    if (event.kind !== EARLIER_KIND) tonight.add(key);
    let entry = modules.get(key);
    if (entry === undefined) {
      entry = {
        repo: event.repo,
        module: event.module,
        state: "queued",
        lane: "notStarted",
        reason: null,
        cause: null,
        dependencies: [],
        pullRequest: null,
        attempts: 0,
        links: {},
        station: STATION.yard,
        stops: [],
      };
      modules.set(key, entry);
    }
    travels.set(key, travelOn(travels.get(key) ?? newTravel(), event));
    linksOf(event, entry.links);
    const deps = dependenciesOf(event);
    if (deps !== undefined) entry.dependencies = deps;
    if (event.attempt !== undefined) entry.attempts = Math.max(entry.attempts, event.attempt);
    if (event.kind === "module_started") {
      entry.state = "running";
      started.add(key);
      terminalAt.delete(key);
      if (event.attempt === undefined) entry.attempts += 1;
    }
    const terminal = TERMINAL[event.kind];
    if (terminal !== undefined) {
      entry.state = terminal;
      entry.reason = str(event.data, "reason") ?? null;
      entry.pullRequest = str(event.data, "pullRequest") ?? entry.pullRequest;
      terminalAt.set(key, event.ts);
    }
  }
  let finishedEarlier = 0;
  for (const key of [...modules.keys()]) {
    if (tonight.has(key)) continue;
    modules.delete(key);
    finishedEarlier += 1;
  }
  const resolved = beat === null ? null : heartbeatModule(beat.entries, modules);
  let inProgress: NightView["inProgress"] =
    beat === null || resolved === null ? null : { ...resolved, ts: beat.ts };
  if (finished) inProgress = null;
  else if (inProgress !== null) {
    const current = modules.get(`${inProgress.repo}/${inProgress.module}`);
    if (current !== undefined && current.state !== "running" && current.state !== "queued")
      inProgress = null;
  }

  const list = [...modules.values()].toSorted(
    (a, b) => compareCodeUnits(a.repo, b.repo) || compareCodeUnits(a.module, b.module),
  );
  const first = events[0]?.ts ?? null;
  const total = list.length;
  const burn: NightView["burnDown"] = [];
  if (first !== null) burn.push({ ts: first, left: total });
  const endTimes = [...terminalAt.values()].toSorted(compareCodeUnits);
  endTimes.forEach((ts, i) => {
    burn.push({ ts, left: Math.max(0, total - (i + 1)) });
  });

  for (const entry of list) {
    const travel = travels.get(`${entry.repo}/${entry.module}`) ?? newTravel();
    entry.station = stationOf(travel);
    entry.stops = [...travel.stops].toSorted((a, b) => a - b);
  }

  let approvals: NightView["approvals"] = [];
  // The last answered approval of each module this night, by its own state.
  const answered = new Map<string, string>();
  if (existsSync(sources.approvalStore)) {
    const all = (await listApprovals(sources.approvalStore, {})).filter(
      (record) => record.runId === epoch,
    );
    for (const record of all.toSorted((a, b) => compareCodeUnits(a.requestedAt, b.requestedAt))) {
      const meta = record.metadata ?? {};
      if (typeof meta.repo === "string" && typeof meta.module === "string")
        answered.set(`${meta.repo}/${meta.module}`, record.status);
    }
    approvals = all
      .filter((record) => record.status === "pending")
      .map((record) => {
        const meta = record.metadata ?? {};
        return {
          id: record.id,
          action: record.toolName,
          reason: record.reason,
          repo: typeof meta.repo === "string" ? meta.repo : null,
          module: typeof meta.module === "string" ? meta.module : null,
          requestedAt: record.requestedAt,
        };
      })
      .toSorted(
        (a, b) => compareCodeUnits(a.requestedAt, b.requestedAt) || compareCodeUnits(a.id, b.id),
      );
  }

  const waitingKeys = new Set(
    approvals.flatMap((a) =>
      a.repo === null || a.module === null ? [] : [`${a.repo}/${a.module}`],
    ),
  );
  const counts = Object.fromEntries(LANES.map((lane) => [lane, 0])) as Record<Lane, number>;
  for (const entry of list) {
    const key = `${entry.repo}/${entry.module}`;
    entry.lane = laneOf(entry, started.has(key), waitingKeys.has(key));
    entry.cause = entry.reason === null ? null : causeSentence(entry.reason, entry.lane);
    if (
      entry.lane === "parked" &&
      entry.reason !== null &&
      causeOf(entry.reason) === APPROVAL_GROUP
    )
      entry.cause = answeredCause(answered.get(key)) ?? entry.cause;
    counts[entry.lane] += 1;
  }
  const merges = list.flatMap((entry) => mergeNeedOf(entry));

  const ownCap = nightCap ?? checkedCap ?? plannedCap;
  const configCap = facts.cost.capUsd.value;
  const usedUsd = facts.cost.spentUsd.value;
  const estimatedUsd = Math.min(usedUsd, estimatedUsdOf(events));
  const endMs = nightEndMsOf(events);
  const firstMs = first === null ? Number.NaN : Date.parse(first);
  const openedMs = openedAt === null ? Number.NaN : Date.parse(openedAt);

  return redactDeep<NightView>({
    epoch,
    startedAt: first,
    lastEventAt: events.at(-1)?.ts ?? null,
    finished,
    modules: list,
    inProgress,
    budget: {
      usedUsd,
      reportedUsd: Math.round((usedUsd - estimatedUsd) * 100) / 100,
      estimatedUsd,
      capUsd: ownCap ?? configCap,
      capFrom: ownCap !== undefined ? "night" : configCap !== null ? "config" : null,
    },
    shift: {
      openedAt,
      endedAt: Number.isNaN(endMs) ? null : new Date(endMs).toISOString(),
      scoutingSince: firstMs < openedMs && first !== null ? first : null,
      window: sources.window ?? null,
    },
    counts,
    durability: {
      kills: facts.kills.value,
      stepsResumed: resumed,
      journalHits: hits,
      stepsRunAgain: facts.repeatedEffects.value,
    },
    approvals,
    merges,
    eol: facts.burnDown.map((entry) => ({
      label: entry.label.value,
      endOfLife: entry.endOfLife.value,
      days: entry.days.value,
    })),
    burnDown: burn,
    links,
    finishedEarlier,
  });
}

/** The sentence of an approval a person already answered; null while it waits or when it expired. */
export function answeredCause(status: string | undefined): string | null {
  if (status === "approved") return "Approved, merges on the next run";
  if (status === "rejected") return "Refused at approval";
  return null;
}

const MERGE_MARK = "awaiting merge of test pull request ";

/** The pull request a parked module waits for a person to merge, from its reason. */
export function mergeNeedOf(entry: ModuleEntry): MergeNeed[] {
  if (entry.state !== "parked" || entry.reason === null) return [];
  if (!entry.reason.startsWith(MERGE_MARK)) return [];
  const pullRequest = entry.reason.slice(MERGE_MARK.length).trim();
  if (pullRequest === "") return [];
  const digits = [...pullRequest].every((ch) => ch >= "0" && ch <= "9");
  const owned = entry.repo.split("/").length === 2;
  const url = isWebUrl(pullRequest)
    ? pullRequest
    : digits && owned
      ? `https://github.com/${entry.repo}/pull/${pullRequest}`
      : null;
  return [{ repo: entry.repo, module: entry.module, pullRequest, url }];
}

function numberOf(data: CrewEvent["data"], key: string): number | undefined {
  const value = data?.[key];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * A module's lane: `waiting` when parked with a pending approval, `notStarted` when it never had
 * `module_started` and has no end state or was parked as `not started: …`, else its state.
 */
export function laneOf(entry: ModuleEntry, started: boolean, waiting: boolean): Lane {
  if (entry.state === "parked" && waiting) return "waiting";
  if (entry.state === "queued") return started ? "running" : "notStarted";
  if (entry.state === "parked" && (entry.reason ?? "").startsWith(NOT_STARTED_MARK))
    return "notStarted";
  return entry.state;
}
