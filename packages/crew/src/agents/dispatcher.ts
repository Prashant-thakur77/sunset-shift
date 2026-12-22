/**
 * The Dispatcher plans one night: which modules run, in which order.
 *
 * Repository score, higher first. Every term is in [0, 1] and rounded to six decimals:
 *
 *   testDensity = min(1, testMethods / (50 * max(1, modules)))
 *   coverage    = mean line coverage of the Scout's SonarQube coverage (0 when unavailable;
 *                 values above 1 are read as percent)
 *   build       = 1 when the Scout detected a Maven build, else 0
 *   readiness   = 0.4 * testDensity + 0.3 * coverage + 0.3 * build
 *
 *   sizeRisk     = min(1, modules / 20)
 *   historyRisk  = min(1, (earlierRefusals + earlierParks) / 5)
 *                  earlierRefusals: lessons learned in the repository plus refused carried modules
 *                  earlierParks: parked carried modules
 *   approvalRisk = min(1, openApprovals / 3)
 *   risk         = 0.4 * sizeRisk + 0.4 * historyRisk + 0.2 * approvalRisk
 *
 *   score = readiness - risk
 *
 * Order: repositories with carried-over modules first, then by score descending, ties by
 * repository name in code unit order. Inside a repository modules follow the Scout's leaf-first
 * order (`orderModules`). A module awaiting approval is planned only once its approval is decided.
 * A module whose dependency ended refused or parked is parked itself (`dependency <name> <state>`).
 * `skipModules` of the roster are left out, and so is a module the done ledger (`recordDone`) holds
 * for the repository, module and first pack; its end state seeds the dependants.
 * At most `maxModulesPerNight` modules are planned; the
 * rest are carried over with reason `night_limit`. A module carried over `MAX_CARRY_NIGHTS` times
 * is retired (see there).
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import {
  type BudgetStatus,
  type CrewEvent,
  compareCodeUnits,
  type EnvSource,
  type JsonObject,
  type RosterConfig,
  sunsetPath,
} from "@sunset-shift/core";
import type { LessonMemory } from "../learning/memory.js";
import { isExcluded, type ResolvedOverrides } from "../overrides.js";
import { type ApprovalPort, approvalKey, type ModuleEnd, type ModuleOutcome } from "../pipeline.js";
import type { ScoutReport } from "./scout.js";

export const FORMULA_WEIGHTS = {
  readiness: { testDensity: 0.4, coverage: 0.3, build: 0.3 },
  risk: { size: 0.4, history: 0.4, approvals: 0.2 },
} as const;

/**
 * Nights a module may be carried over after a refusal or a park before it ends for good. Retrying
 * helps when the cause was lessons, the budget or a flaky environment, which a few nights settle; a
 * module that still fails after three tries is stuck, and trying it every night would spend the
 * budget on the same failure. A person looks at it from the report.
 */
export const MAX_CARRY_NIGHTS = 3;

/** Tests per module at which test density is full. */
const FULL_TESTS_PER_MODULE = 50;
/** Modules at which the size risk is full. */
const FULL_MODULES = 20;
/** Earlier refusals and parks at which the history risk is full. */
const FULL_HISTORY = 5;
/** Open approvals at which the approval risk is full. */
const FULL_APPROVALS = 3;

export interface DispatchInput {
  epoch: string;
  roster: RosterConfig;
  /** The Scout's report of each repository, by `owner/name`. */
  reports: Readonly<Record<string, ScoutReport>>;
  /** Default: the carry-over file of the last epoch before this one. */
  carryOver?: readonly ModuleOutcome[];
  budget: BudgetStatus;
  maxModulesPerNight: number;
  /**
   * The `.sunset.yml` of each repository, by `owner/name` (see `overrides.ts`). An exclusion ends a
   * module and its dependants `skipped`, `packs` narrows the roster's packs, and an invalid file
   * parks every module of the repository for the night.
   */
  overrides?: Readonly<Record<string, ResolvedOverrides>>;
}

export interface DispatcherDeps {
  emit: (event: CrewEvent) => void;
  lessons: Pick<LessonMemory, "lessons">;
  approvals: Pick<ApprovalPort, "state">;
  env?: EnvSource;
  now?: () => Date;
}

export interface RepoScore {
  repo: string;
  testMethods: number;
  modules: number;
  coverage: number;
  build: boolean;
  earlierRefusals: number;
  earlierParks: number;
  openApprovals: number;
  testDensity: number;
  readiness: number;
  risk: number;
  score: number;
  carriedModules: number;
}

export interface PlannedModule {
  repo: string;
  module: string;
  path: string;
  dependsOn: string[];
  packs: string[];
  /** The outcome of an earlier night, for a carried-over module. */
  carried?: ModuleOutcome;
}

export interface NightPlan {
  epoch: string;
  scores: RepoScore[];
  /** Modules to run tonight, in order. */
  modules: PlannedModule[];
  /** Modules that wait for a later night, with the reason and state they carry. */
  carriedOver: ModuleOutcome[];
  /**
   * Modules that ended for good after `MAX_CARRY_NIGHTS`, new and earlier ones. Save them with the
   * carried-over modules (`saveCarryOver`) so that they are not planned again.
   */
  retired: ModuleOutcome[];
  skipped: { repo: string; module: string; reason: string }[];
  /** Modules left out because an earlier night finished them for the same pack. */
  done: { repo: string; module: string; state: "merged" | "skipped" }[];
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

// ---------------------------------------------------------------------------------------------
// Carry-over files

export function carryOverDir(env: EnvSource = process.env): string {
  return sunsetPath(["state", "carry-over"], env);
}

export function carryOverFile(epoch: string, env: EnvSource = process.env): string {
  return sunsetPath(["state", "carry-over", `${epoch}.json`], env);
}

/** Writes the modules carried over from `epoch` to the next night, through a rename. */
export function saveCarryOver(
  epoch: string,
  outcomes: readonly ModuleOutcome[],
  env: EnvSource = process.env,
): string {
  const file = carryOverFile(epoch, env);
  mkdirSync(dirname(file), { recursive: true });
  const kept = outcomes.filter((o) => o.carryOver || o.retired === true);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, epoch, outcomes: kept }, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
}

const STATES: readonly ModuleEnd[] = ["merged", "refused", "parked", "skipped"];

function isOutcome(value: unknown): value is ModuleOutcome {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.repo === "string" &&
    typeof o.module === "string" &&
    typeof o.reason === "string" &&
    typeof o.state === "string" &&
    (STATES as readonly string[]).includes(o.state)
  );
}

/** The modules saved for `epoch`; none when the file is missing or damaged. */
export function loadCarryOver(epoch: string, env: EnvSource = process.env): ModuleOutcome[] {
  const file = carryOverFile(epoch, env);
  if (!existsSync(file)) return [];
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { outcomes?: unknown };
    return Array.isArray(data.outcomes) ? data.outcomes.filter(isOutcome) : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------
// Done ledger: modules that ended `merged` or `skipped`, kept across all nights

export interface DoneEntry {
  repo: string;
  module: string;
  pack: string;
  state: "merged" | "skipped";
  epoch: string;
  pullRequest?: number;
  mergeCommit?: string;
  baseCommit?: string;
  /**
   * Set on every entry written since the patch is measured against the base commit. A `skipped`
   * entry without it may have measured an earlier night's leftovers as an empty patch, so it is
   * not done (`countsAsDone`).
   */
  measuredAgainst?: "base";
}

/** Whether a ledger entry keeps its module out of the plan: `merged`, or `skipped` with the marker. */
export const countsAsDone = (entry: DoneEntry): boolean =>
  entry.state === "merged" || entry.measuredAgainst === "base";

/** A file name for `owner/name`: every character outside `[A-Za-z0-9._-]` becomes `_`. */
function repoSlug(repo: string): string {
  return repo.replaceAll("/", "__").replaceAll(/[^A-Za-z0-9._-]/g, "_");
}

export function doneFile(repo: string, env: EnvSource = process.env): string {
  return sunsetPath(["state", "done", `${repoSlug(repo)}.json`], env);
}

function isDoneEntry(value: unknown): value is DoneEntry {
  if (typeof value !== "object" || value === null) return false;
  const o = value as Record<string, unknown>;
  return (
    typeof o.repo === "string" &&
    typeof o.module === "string" &&
    typeof o.pack === "string" &&
    typeof o.epoch === "string" &&
    (o.state === "merged" || o.state === "skipped") &&
    (o.measuredAgainst === undefined || o.measuredAgainst === "base")
  );
}

/** The finished modules of a repository; none when the file is missing or damaged. */
export function loadDone(repo: string, env: EnvSource = process.env): DoneEntry[] {
  const file = doneFile(repo, env);
  if (!existsSync(file)) return [];
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as { entries?: unknown };
    return Array.isArray(data.entries) ? data.entries.filter(isDoneEntry) : [];
  } catch {
    return [];
  }
}

/**
 * Adds an entry to the ledger of its repository, through a temporary file and a rename. An entry
 * for the same module and pack is replaced, so a repeat after a crash changes nothing.
 */
export function recordDone(entry: DoneEntry, env: EnvSource = process.env): string {
  const file = doneFile(entry.repo, env);
  mkdirSync(dirname(file), { recursive: true });
  const entries = loadDone(entry.repo, env).filter(
    (e) => !(e.module === entry.module && e.pack === entry.pack),
  );
  entries.push(entry);
  entries.sort((a, b) => compareCodeUnits(a.module, b.module) || compareCodeUnits(a.pack, b.pack));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
}

/** The ledger entry of a module that ended `merged` or `skipped`; none for any other end. */
export function doneEntryOf(
  epoch: string,
  pack: string,
  outcome: ModuleOutcome,
): DoneEntry | undefined {
  if (outcome.state !== "merged" && outcome.state !== "skipped") return undefined;
  return {
    repo: outcome.repo,
    module: outcome.module,
    pack: outcome.pack ?? pack,
    state: outcome.state,
    epoch,
    measuredAgainst: "base",
    ...(outcome.pullRequest === undefined ? {} : { pullRequest: outcome.pullRequest }),
    ...(outcome.mergeCommit === undefined ? {} : { mergeCommit: outcome.mergeCommit }),
    ...(outcome.baseCommit === undefined ? {} : { baseCommit: outcome.baseCommit }),
  };
}

/** The last epoch before `epoch` that has a carry-over file. */
export function previousCarryEpoch(
  epoch: string,
  env: EnvSource = process.env,
): string | undefined {
  const dir = carryOverDir(env);
  if (!existsSync(dir)) return undefined;
  return readdirSync(dir)
    .map((name) => /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1])
    .filter((name): name is string => name !== undefined && compareCodeUnits(name, epoch) < 0)
    .toSorted(compareCodeUnits)
    .at(-1);
}

// ---------------------------------------------------------------------------------------------
// Dependencies

/** A dependency link inside a cycle that is not waited for. */
export interface CycleLink {
  repo: string;
  module: string;
  dependency: string;
}

/**
 * Breaks the cycles left in planned modules, which are in the order of `orderModules`: a link from
 * a module to a later module of the same repository that leads back to it is not waited for. Links
 * to earlier modules stay, so a module that really failed still parks its dependants. Returns the
 * modules (unchanged ones as they are) and the dropped links.
 */
export function breakCycles<T extends Pick<PlannedModule, "repo" | "module" | "dependsOn">>(
  modules: readonly T[],
): { modules: T[]; dropped: CycleLink[] } {
  const position = new Map<string, number>();
  const byKey = new Map<string, T>();
  modules.forEach((m, at) => {
    const key = JSON.stringify([m.repo, m.module]);
    if (!position.has(key)) position.set(key, at);
    if (!byKey.has(key)) byKey.set(key, m);
  });
  // Whether `from` reaches `to` through the dependencies of the planned modules of `repo`.
  const reaches = (repo: string, from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
      if (at === to) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(byKey.get(JSON.stringify([repo, at]))?.dependsOn ?? []));
    }
    return false;
  };
  const dropped: CycleLink[] = [];
  const out = modules.map((m, at) => {
    const kept = m.dependsOn.filter((dep) => {
      const later = (position.get(JSON.stringify([m.repo, dep])) ?? -1) > at;
      if (!later || !reaches(m.repo, dep, m.module)) return true;
      dropped.push({ repo: m.repo, module: m.module, dependency: dep });
      return false;
    });
    return kept.length === m.dependsOn.length ? m : { ...m, dependsOn: kept };
  });
  return { modules: out, dropped };
}

export type DependencyGate = { run: true } | { run: false; outcome: ModuleOutcome };

/**
 * Whether a module may start: every module it depends on must have ended `merged` or `skipped`.
 * `ended` holds the end state of modules by name. A dependency with no end state yet, or one that
 * was refused or parked, parks the module with `dependency <name> <state>`.
 */
export function dependencyGate(
  module: Pick<PlannedModule, "repo" | "module" | "dependsOn" | "carried">,
  ended: ReadonlyMap<string, ModuleEnd>,
): DependencyGate {
  for (const dep of [...module.dependsOn].sort(compareCodeUnits)) {
    const state = ended.get(dep);
    if (state === "merged" || state === "skipped") continue;
    return {
      run: false,
      outcome: {
        repo: module.repo,
        module: module.module,
        state: "parked",
        reason: `dependency ${dep} ${state ?? "waiting"}`,
        carryOver: true,
        // A park by dependency uses up a night, so a module behind a stuck one retires too.
        nightsCarried: module.carried === undefined ? 0 : (module.carried.nightsCarried ?? 0) + 1,
        attempts: 0,
        refusals: [],
        environmentRetries: 0,
      },
    };
  }
  return { run: true };
}

// ---------------------------------------------------------------------------------------------
// Scoring

function meanCoverage(report: ScoutReport): number {
  const part = report.sonar.coverage;
  if (part.status !== "ok" || part.data.length === 0) return 0;
  const values = part.data.map((f) => (f.coverage > 1 ? f.coverage / 100 : f.coverage));
  return clamp01(values.reduce((a, b) => a + b, 0) / values.length);
}

export function scoreRepo(
  repo: string,
  report: ScoutReport,
  history: { earlierRefusals: number; earlierParks: number; openApprovals: number },
  carriedModules: number,
): RepoScore {
  const modules = report.modules.length;
  const testMethods = report.totals.testMethods;
  const coverage = round6(meanCoverage(report));
  const build = report.buildSystem === "maven";
  const testDensity = round6(clamp01(testMethods / (FULL_TESTS_PER_MODULE * Math.max(1, modules))));
  const w = FORMULA_WEIGHTS;
  const readiness = round6(
    w.readiness.testDensity * testDensity +
      w.readiness.coverage * coverage +
      w.readiness.build * (build ? 1 : 0),
  );
  const risk = round6(
    w.risk.size * clamp01(modules / FULL_MODULES) +
      w.risk.history * clamp01((history.earlierRefusals + history.earlierParks) / FULL_HISTORY) +
      w.risk.approvals * clamp01(history.openApprovals / FULL_APPROVALS),
  );
  return {
    repo,
    testMethods,
    modules,
    coverage,
    build,
    ...history,
    testDensity,
    readiness,
    risk,
    score: round6(readiness - risk),
    carriedModules,
  };
}

/** Repositories with carried-over modules first, then score descending, ties by name. */
export function compareRepos(a: RepoScore, b: RepoScore): number {
  const carried = Number(b.carriedModules > 0) - Number(a.carriedModules > 0);
  if (carried !== 0) return carried;
  if (a.score !== b.score) return b.score - a.score;
  return compareCodeUnits(a.repo, b.repo);
}

// ---------------------------------------------------------------------------------------------
// The plan

export async function plan(input: DispatchInput, deps: DispatcherDeps): Promise<NightPlan> {
  const env = deps.env ?? process.env;
  const emit = (kind: string, data: JsonObject, repo?: string, module?: string): void =>
    deps.emit({
      ts: (deps.now?.() ?? new Date()).toISOString(),
      epoch: input.epoch,
      agent: "dispatcher",
      kind,
      ...(repo === undefined ? {} : { repo }),
      ...(module === undefined ? {} : { module }),
      data,
    });

  let carried = input.carryOver;
  if (carried === undefined) {
    const last = previousCarryEpoch(input.epoch, env);
    carried = last === undefined ? [] : loadCarryOver(last, env);
    emit("dispatcher.carry_over_read", { from: last ?? "none", modules: carried.length });
  }
  const carriedBy = new Map<string, ModuleOutcome>();
  for (const outcome of carried)
    carriedBy.set(JSON.stringify([outcome.repo, outcome.module]), outcome);

  const lessons = await deps.lessons.lessons();
  const result: NightPlan = {
    epoch: input.epoch,
    scores: [],
    modules: [],
    carriedOver: [],
    retired: [],
    skipped: [],
    done: [],
  };

  // Which carried modules may run: one awaiting approval only once that is decided.
  const decided = new Map<string, boolean>();
  let openApprovals = new Map<string, number>();
  for (const outcome of carried) {
    if (outcome.awaiting !== "approval") continue;
    const key = JSON.stringify([outcome.repo, outcome.module]);
    const state =
      outcome.patchHash === undefined
        ? "none"
        : await deps.approvals.state(approvalKey(outcome.repo, outcome.module, outcome.patchHash));
    const open = state === "pending";
    decided.set(key, !open);
    if (open)
      openApprovals = new Map(openApprovals).set(
        outcome.repo,
        (openApprovals.get(outcome.repo) ?? 0) + 1,
      );
  }

  const known = new Set(input.roster.repos.map((r) => r.repo));
  for (const outcome of carried) {
    if (!known.has(outcome.repo) || input.reports[outcome.repo] === undefined) {
      emit(
        "dispatcher.dropped",
        { reason: "repository is not on the roster or has no Scout report" },
        outcome.repo,
        outcome.module,
      );
    }
  }

  const doneStates = new Map<string, Map<string, ModuleEnd>>();
  const candidates: { score: RepoScore; modules: PlannedModule[]; parkReason?: string }[] = [];
  for (const entry of input.roster.repos) {
    const report = input.reports[entry.repo];
    if (report === undefined) {
      result.skipped.push({ repo: entry.repo, module: "*", reason: "no Scout report" });
      emit("dispatcher.skipped", { reason: "no Scout report" }, entry.repo);
      continue;
    }
    const skip = new Set(entry.skipModules ?? []);
    const modules: PlannedModule[] = [];
    const resolved = input.overrides?.[entry.repo];
    const own = resolved?.ok === true ? resolved.overrides : undefined;
    const parkReason = resolved?.ok === false ? resolved.reason : undefined;
    // The pack a module runs with is the first of the roster entry, or of the repository's narrower list.
    const packs = own?.packs ?? entry.packs;
    const pack = packs[0] ?? "";
    // Excluded modules and those behind them, by module id, with the excluded name.
    const excludedBy = new Map<string, string>();
    const ledger = loadDone(entry.repo, env)
      // An entry of this very epoch is a night in progress: a resume still reads its outcome.
      .filter((e) => e.pack === pack && e.epoch !== input.epoch);
    for (const e of ledger.filter((d) => !countsAsDone(d))) {
      emit(
        "dispatcher.done_remeasured",
        {
          state: e.state,
          epoch: e.epoch,
          reason: "skipped before the patch was measured against the base commit",
        },
        entry.repo,
        e.module,
      );
    }
    const finished = new Map(ledger.filter(countsAsDone).map((e) => [e.module, e] as const));
    const byId = new Map(report.modules.map((m) => [m.id, m]));
    for (const id of report.order) {
      const meta = byId.get(id);
      if (meta === undefined) continue;
      if (own !== undefined) {
        const blocker = meta.dependsOn.find((dep) => excludedBy.has(dep));
        const reason =
          blocker === undefined
            ? isExcluded(own.exclude, meta.id, meta.path)
              ? "excluded by .sunset.yml"
              : undefined
            : `depends on excluded ${excludedBy.get(blocker)}`;
        if (reason !== undefined) {
          excludedBy.set(id, blocker === undefined ? id : (excludedBy.get(blocker) ?? blocker));
          result.skipped.push({ repo: entry.repo, module: id, reason });
          emit("dispatcher.skipped", { reason }, entry.repo, id);
          continue;
        }
      }
      if (skip.has(meta.id) || skip.has(meta.path)) {
        result.skipped.push({ repo: entry.repo, module: id, reason: "skipModules" });
        emit("dispatcher.skipped", { reason: "skipModules" }, entry.repo, id);
        continue;
      }
      const finishedBefore = finished.get(id);
      if (finishedBefore !== undefined) {
        result.done.push({ repo: entry.repo, module: id, state: finishedBefore.state });
        const seeded = doneStates.get(entry.repo) ?? new Map<string, ModuleEnd>();
        seeded.set(id, finishedBefore.state);
        doneStates.set(entry.repo, seeded);
        emit(
          "dispatcher.done",
          {
            state: finishedBefore.state,
            pack,
            epoch: finishedBefore.epoch,
            ...(finishedBefore.pullRequest === undefined
              ? {}
              : { pullRequest: finishedBefore.pullRequest }),
            ...(finishedBefore.mergeCommit === undefined
              ? {}
              : { mergeCommit: finishedBefore.mergeCommit }),
          },
          entry.repo,
          id,
        );
        continue;
      }
      const prior = carriedBy.get(JSON.stringify([entry.repo, id]));
      modules.push({
        repo: entry.repo,
        module: id,
        path: meta.path,
        dependsOn: [...meta.dependsOn].sort(compareCodeUnits),
        packs: [...packs],
        ...(prior === undefined ? {} : { carried: prior }),
      });
    }
    // A cycle left in the reactor does not hold the night: its later links are not waited for.
    const broken = breakCycles(modules);
    modules.splice(0, modules.length, ...broken.modules);
    for (const link of broken.dropped) {
      emit(
        "dispatcher.cycle_link_dropped",
        { dependency: link.dependency, reason: "dependency cycle: later module not waited for" },
        link.repo,
        link.module,
      );
    }
    const mine = carried.filter((o) => o.repo === entry.repo);
    const refusedBefore = mine.filter((o) => o.state === "refused").length;
    const lessonsBefore = lessons.filter((l) => l.repo === entry.repo).length;
    const score = scoreRepo(
      entry.repo,
      report,
      {
        earlierRefusals: refusedBefore + lessonsBefore,
        earlierParks: mine.filter((o) => o.state === "parked").length,
        openApprovals: openApprovals.get(entry.repo) ?? 0,
      },
      modules.filter((m) => m.carried !== undefined).length,
    );
    candidates.push({ score, modules, ...(parkReason === undefined ? {} : { parkReason }) });
    if (parkReason !== undefined) {
      emit("dispatcher.repo_parked", { reason: parkReason }, entry.repo);
    }
  }
  candidates.sort((a, b) => compareRepos(a.score, b.score));

  for (const { score } of candidates) {
    result.scores.push(score);
    emit("dispatcher.scored", { ...score, formula: "readiness - risk" }, score.repo);
  }

  // Modules in order, with the limit, the budget and the carried approvals applied.
  const limit = Math.max(0, input.maxModulesPerNight);
  const stopped = input.budget.level !== "ok";
  const outcomeOf = (
    m: PlannedModule,
    reason: string,
    extra: Partial<ModuleOutcome> = {},
  ): ModuleOutcome => ({
    repo: m.repo,
    module: m.module,
    state: "parked",
    reason,
    carryOver: true,
    attempts: 0,
    refusals: [],
    environmentRetries: 0,
    ...m.carried,
    ...extra,
  });
  const ended = new Map<string, Map<string, ModuleEnd>>();
  const skippedIds = new Set(result.skipped.map((s) => JSON.stringify([s.repo, s.module])));
  for (const { modules, parkReason } of candidates) {
    for (const m of modules) {
      const key = JSON.stringify([m.repo, m.module]);
      const map = ended.get(m.repo) ?? new Map<string, ModuleEnd>(doneStates.get(m.repo));
      // Modules the roster leaves out have nothing for the crew to migrate.
      for (const dep of m.dependsOn) {
        if (skippedIds.has(JSON.stringify([m.repo, dep]))) map.set(dep, "skipped");
      }
      ended.set(m.repo, map);
      const carryOn = (outcome: ModuleOutcome): void => {
        result.carriedOver.push(outcome);
        emit("dispatcher.carried", { reason: outcome.reason }, m.repo, m.module);
        // Its dependants cannot start tonight.
        map.set(m.module, "parked");
      };
      if (m.carried?.awaiting === "approval" && decided.get(key) === false) {
        // Waiting for a person's decision does not use up a night.
        carryOn(m.carried);
        continue;
      }
      if (m.carried?.retired === true) {
        result.retired.push(m.carried);
        map.set(m.module, "parked");
        continue;
      }
      if (m.carried !== undefined && (m.carried.nightsCarried ?? 0) >= MAX_CARRY_NIGHTS) {
        const last = m.carried;
        const nights = last.nightsCarried ?? 0;
        const retired: ModuleOutcome = { ...last, carryOver: false, retired: true };
        result.retired.push(retired);
        map.set(m.module, "parked");
        emit(
          "dispatcher.retired",
          { state: last.state, reason: last.reason, nights },
          m.repo,
          m.module,
        );
        // The Clerk reads the end of a module from `module_parked`: a person has to look at it.
        emit(
          "module_parked",
          {
            reason: `retired after ${nights} nights carried over (last state ${last.state}): ${last.reason}`,
            retired: true,
          },
          m.repo,
          m.module,
        );
        continue;
      }
      if (parkReason !== undefined) {
        // An invalid `.sunset.yml` parks the repository for the night; a fixed file runs it again.
        carryOn(outcomeOf(m, parkReason, { reason: parkReason }));
        continue;
      }
      if (stopped) {
        carryOn(outcomeOf(m, `budget: ${input.budget.level}`, { awaiting: "budget" }));
        continue;
      }
      // A dependency that carried over refused or parked parks the dependant now; the others are
      // checked by `dependencyGate` as the night goes on.
      const gate = dependencyGate(m, ended.get(m.repo) ?? new Map());
      const blocked = m.dependsOn.find((dep) => {
        const s = ended.get(m.repo)?.get(dep);
        return s === "refused" || s === "parked";
      });
      if (!gate.run && blocked !== undefined) {
        carryOn(gate.outcome);
        continue;
      }
      if (result.modules.length >= limit) {
        carryOn(outcomeOf(m, "night_limit"));
        continue;
      }
      result.modules.push(m);
    }
  }
  emit("dispatcher.planned", {
    modules: result.modules.length,
    carriedOver: result.carriedOver.length,
    retired: result.retired.length,
    skipped: result.skipped.length,
    done: result.done.length,
    repos: result.scores.map((s) => s.repo),
  });
  return result;
}
