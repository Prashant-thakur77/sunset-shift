/**
 * The behaviour checks: golden outputs, PIT and differential fuzzing. `captureBehaviour` records the
 * old build's side for the manifest; `challengeBehaviour` checks the new build against it. Every
 * step and every failure emits an event; a check that cannot run is `not_run` with its reason.
 */
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
  appendEvent,
  type Check,
  type CrewEvent,
  compareCodeUnits,
  type JsonObject,
  type Refusal,
  redact,
  sunsetPath,
} from "@sunset-shift/core";
import {
  type ChildBaseline,
  childCopy,
  childEvidence,
  childModules,
  childrenLimitMs,
  countClasses,
  type KeptClasses,
  NO_CLASSES_REASON,
  PARENT_PIT_DETAIL,
} from "./children.js";
import { fuzz, NO_FUZZ_TARGET, type ProposeInputs } from "./fuzz.js";
import {
  type AloneBudget,
  compareGolden,
  type GoldenBaseline,
  MAX_ASKED_ALONE,
  NO_ENTRY_POINT,
  recordGolden,
} from "./golden.js";
import { sha256, toPosix } from "./inventory.js";
import { type HarnessRunner, type JvmSide, jvmHarness } from "./jvm.js";
import type { MavenRunner } from "./maven.js";
import {
  comparePit,
  type JarFetcher,
  lostSuspected,
  type PitBaseline,
  pitSummary,
  runPit,
} from "./pit.js";
import { type CheckCause, errorEnvironmentCause } from "./run-dir.js";
import { isWithin } from "./sandbox.js";
import { prepareWorkCopy, type WorkCopy } from "./workcopy.js";

/** The default seed; recorded in the manifest so every run uses the same inputs. */
export const DEFAULT_SEED = 20_090_009;

export interface BehaviourBaseline {
  seed: number;
  golden?: GoldenBaseline;
  goldenNotRun?: string;
  /** `environment` when `goldenNotRun` came from the machine; measured again on a later night. */
  goldenNotRunCause?: CheckCause;
  pit: PitBaseline;
  /**
   * A module without production classes (a parent POM): the golden part of every module below it
   * that has classes and whose Java level comes from it or is changed by it, by module path.
   */
  children?: Record<string, ChildBaseline>;
  /** Problems the reactor reported when the children were recorded; named as not checked. */
  childProblems?: string[];
  /** The old build's classes, kept below SUNSET_HOME for the fuzz check. */
  oldClasses?: { path: string; sha256: string };
  /** Dependency JARs of the old build's test class path. */
  oldClasspath: string[];
  /** SHA-256 of every file below `src/main/java`, by module-relative path. */
  sources: Record<string, string>;
}

export type EventSink = (kind: string, data: JsonObject) => void;

/** An event sink that appends `CrewEvent`s to `<dir>/events.jsonl` through `appendEvent`. */
export function crewEventSink(
  dir: string,
  base: Omit<CrewEvent, "ts" | "kind" | "data">,
): EventSink {
  return (kind, data) => appendEvent(dir, { ...base, ts: new Date().toISOString(), kind, data });
}

export interface BehaviourOptions {
  localRepo?: string;
  offline?: boolean;
  runner?: MavenRunner;
  /** Harness runner; default the real JVM harness compiled on the old JDK. */
  harness?: HarnessRunner;
  /** Fetches a JAR PIT needs; default the pinned dependency plugin's `get`. */
  fetchJar?: JarFetcher;
  /** Replaces {@link runPit} on the old build, for tests. */
  runPit?: typeof runPit;
  /** Milliseconds now; replaced in tests of the children's time limit. */
  clock?: () => number;
  /** Golden time for each child; the limit of all children is this times their number, at most 20 minutes. */
  goldenLimitMs?: number;
  emit: EventSink;
}

const message = (error: unknown): string =>
  redact(error instanceof Error ? error.message : String(error));

/** SHA-256 of every file below `dir`, keyed by relative path. Empty when `dir` does not exist. */
export async function fileHashes(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const visit = async (d: string): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) await visit(full);
      else out[toPosix(relative(dir, full))] = sha256(await readFile(full));
    }
  };
  await visit(dir);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => compareCodeUnits(a, b)));
}

export const treeHash = (hashes: Record<string, string>): string =>
  sha256(
    Object.entries(hashes)
      .map(([p, h]) => `${p}\u0000${h}`)
      .join("\n"),
  );

const copyOptions = (javaHome: string, o: BehaviourOptions) => ({
  javaHome,
  emit: o.emit,
  ...(o.localRepo === undefined ? {} : { localRepo: o.localRepo }),
  ...(o.offline === undefined ? {} : { offline: o.offline }),
  ...(o.runner === undefined ? {} : { runner: o.runner }),
});

const sideOf = (javaHome: string, classesDir: string, deps: readonly string[]): JvmSide => ({
  javaHome,
  classpath: [classesDir, ...deps],
});

/** Records the old build's behaviour. Never throws; what cannot run is recorded as not run. */
export async function captureBehaviour(
  moduleDir: string,
  options: BehaviourOptions & { javaHome: string; seed?: number; suiteGreen: boolean },
): Promise<BehaviourBaseline> {
  const { emit } = options;
  const seed = options.seed ?? DEFAULT_SEED;
  const sources = await fileHashes(join(moduleDir, "src", "main", "java"));
  emit("behaviour_capture_started", { seed });
  let copy: WorkCopy;
  try {
    copy = await prepareWorkCopy(moduleDir, "old", copyOptions(options.javaHome, options));
  } catch (error) {
    // No work copy: a directory that is missing or a class path that could not be read. Both are
    // the machine's state at that moment, so the baseline is marked to be measured again.
    const reason = message(error);
    emit("behaviour_capture_failed", { step: "work_copy", reason, cause: "environment" });
    return {
      seed,
      goldenNotRun: reason,
      goldenNotRunCause: "environment",
      pit: { status: "not_run", reason, cause: "environment" },
      oldClasspath: [],
      sources,
    };
  }
  const baseline: BehaviourBaseline = {
    seed,
    pit: { status: "not_run", reason: "not started" },
    oldClasspath: copy.dependencies,
    sources,
  };
  await recordGoldenInto(baseline, copy, options);
  baseline.pit = await pitOf(copy, options, options.suiteGreen);
  await recordChildrenInto(baseline, moduleDir, copy, options);
  return baseline;
}

/** Whether the work copy holds no class of its own: a parent POM. Throws when a class cannot be read. */
async function hasNoClasses(copy: WorkCopy): Promise<boolean> {
  return (await countClasses(copy.classesDir)) === 0;
}

/** A child that was not recorded, with its reason; `cause` when the machine failed. */
const lostChild = (reason: string, cause?: CheckCause): ChildBaseline => ({
  goldenNotRun: reason,
  ...(cause === undefined ? {} : { goldenNotRunCause: cause }),
  oldClasspath: [],
  sources: {},
});

/** SHA-256 of the `pom.xml` in `dir`, or undefined when it cannot be read. */
const pomHash = (dir: string): Promise<string | undefined> =>
  readFile(join(dir, "pom.xml")).then(sha256, () => undefined);

interface ChildRecording {
  moduleDir: string;
  copy: WorkCopy;
  options: BehaviourOptions & { javaHome: string };
  baseline: BehaviourBaseline;
  children: Record<string, ChildBaseline>;
  /** Classes of sibling modules, kept once each, by their folder in the work copy. */
  kept: Map<string, KeptClasses>;
}

/**
 * A folder of the work copy on the class path (a sibling's classes) is kept below SUNSET_HOME: the
 * work copy is gone, or another run's, when the new build is compared.
 */
async function keepSiblings(
  rec: ChildRecording,
  now: WorkCopy,
): Promise<{ classpath: string[]; libraries: KeptClasses[] }> {
  const libraries: KeptClasses[] = [];
  const classpath: string[] = [];
  for (const dep of now.dependencies) {
    if (!isWithin(rec.copy.dir, dep) || !(await isDirectory(dep))) {
      classpath.push(dep);
      continue;
    }
    let kept = rec.kept.get(dep);
    if (kept === undefined) {
      kept = await keepClasses(dep);
      rec.kept.set(dep, kept);
    }
    libraries.push(kept);
    classpath.push(kept.path);
  }
  return { classpath, libraries };
}

/** Records one child into `rec.children`; a child that cannot be recorded is kept with its reason. */
async function recordChild(path: string, ownLevel: boolean, rec: ChildRecording): Promise<void> {
  const { options, children } = rec;
  const fail = (step: string, error: unknown, cause?: CheckCause): void => {
    const reason = message(error);
    options.emit("behaviour_capture_failed", { step, path, reason });
    children[path] = lostChild(reason, cause);
  };
  let now: WorkCopy;
  try {
    now = await childCopy(rec.copy, path);
  } catch (error) {
    // Maven wrote no class path file for the module: the machine's state at that moment.
    fail("child_class_path", error, "environment");
    return;
  }
  try {
    // A module without production classes is not part of the baseline.
    if (await hasNoClasses(now)) {
      delete children[path];
      return;
    }
  } catch (error) {
    fail("child_classes", error);
    return;
  }
  let libs: { classpath: string[]; libraries: KeptClasses[] };
  try {
    libs = await keepSiblings(rec, now);
  } catch (error) {
    fail("child_libraries", error, causeOf(error));
    return;
  }
  const dir = join(rec.moduleDir, path);
  const fresh: BehaviourBaseline = {
    seed: rec.baseline.seed,
    pit: rec.baseline.pit,
    oldClasspath: libs.classpath,
    sources: await fileHashes(join(dir, "src", "main", "java")),
  };
  await recordGoldenInto(fresh, now, options, libs.classpath);
  const pom = ownLevel ? await pomHash(dir) : undefined;
  children[path] = {
    oldClasspath: libs.classpath,
    ...(libs.libraries.length === 0 ? {} : { oldLibraries: libs.libraries }),
    sources: fresh.sources,
    ...(ownLevel ? { ownLevel } : {}),
    ...(pom === undefined ? {} : { pom }),
    ...(fresh.golden === undefined ? {} : { golden: fresh.golden }),
    ...(fresh.goldenNotRun === undefined ? {} : { goldenNotRun: fresh.goldenNotRun }),
    ...(fresh.goldenNotRunCause === undefined
      ? {}
      : { goldenNotRunCause: fresh.goldenNotRunCause }),
    ...(fresh.oldClasses === undefined ? {} : { oldClasses: fresh.oldClasses }),
  };
  options.emit("child_recorded", { path, calls: fresh.golden?.calls.length ?? 0 });
}

/**
 * For a module without classes, records the golden part of every module below it. Never throws: a
 * child that cannot be recorded is kept with its reason, so the new build lists it as not checked.
 * With `only`, just those children are measured again and the others stay as they are.
 */
async function recordChildrenInto(
  baseline: BehaviourBaseline,
  moduleDir: string,
  copy: WorkCopy,
  options: BehaviourOptions & { javaHome: string },
  only?: ReadonlySet<string>,
): Promise<void> {
  const { emit } = options;
  try {
    if (!(await hasNoClasses(copy))) return;
  } catch (error) {
    // An unreadable class file is not "no classes": the module is never taken for a parent.
    const reason = message(error);
    emit("behaviour_capture_failed", { step: "classes", reason });
    delete baseline.golden;
    baseline.goldenNotRun = reason;
    return;
  }
  const children: Record<string, ChildBaseline> =
    only === undefined ? {} : (baseline.children ?? {});
  baseline.children = children;
  // PIT never covers the modules below a parent in this version; whatever it said, this is why.
  baseline.pit = { status: "not_run", reason: PARENT_PIT_DETAIL };
  let listed: Awaited<ReturnType<typeof childModules>>;
  try {
    listed = await childModules(moduleDir);
  } catch (error) {
    emit("behaviour_capture_failed", { step: "children", reason: message(error) });
    return;
  }
  if (listed.problems.length > 0) baseline.childProblems = listed.problems;
  else delete baseline.childProblems;
  const modules = listed.modules.filter((m) => only === undefined || only.has(m.path));
  const clock = options.clock ?? Date.now;
  const limit = childrenLimitMs(modules.length, options.goldenLimitMs);
  const started = clock();
  const rec: ChildRecording = { moduleDir, copy, options, baseline, children, kept: new Map() };
  for (const { path, ownLevel } of modules) {
    if (clock() - started > limit) {
      children[path] = lostChild(
        `not recorded: the time limit of ${Math.round(limit / 1000)} s for the children was reached`,
        "environment",
      );
      emit("behaviour_capture_failed", { step: "children", path, reason: "time limit" });
      continue;
    }
    await recordChild(path, ownLevel, rec);
  }
}

const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );

/**
 * Keeps a copy of the classes in `dir` below SUNSET_HOME, named by their hash. A copy that is there
 * with the same hash is left alone, so runs side by side do not delete each other's files.
 */
export async function keepClasses(dir: string): Promise<KeptClasses> {
  const hash = treeHash(await fileHashes(dir));
  const keep = sunsetPath(["baselines", hash.slice(0, 32), "classes"]);
  const parent = dirname(keep);
  const isRight = async (): Promise<boolean> =>
    (await isDirectory(keep)) && treeHash(await fileHashes(keep)) === hash;
  // Local scratch below SUNSET_HOME, not an external write; every step is safe to repeat.
  await mkdir(parent, { recursive: true });
  for (let attempt = 0; attempt < 5; attempt++) {
    if (await isRight()) return { path: keep, sha256: hash };
    // Another content (damaged, half written): move it aside with a rename, then remove it.
    if ((await stat(keep).catch(() => undefined)) !== undefined) {
      const aside = `${keep}-old-${randomUUID()}`;
      try {
        await rename(keep, aside);
        await rm(aside, { recursive: true, force: true });
      } catch (error) {
        if (!isErrno(error, ["ENOENT"])) throw error;
      }
    }
    const tmp = await mkdtemp(join(parent, "classes-tmp-"));
    try {
      await cp(dir, tmp, { recursive: true });
      await rename(tmp, keep);
      return { path: keep, sha256: hash };
    } catch (error) {
      await rm(tmp, { recursive: true, force: true });
      // Somebody else was faster: use their folder when it has the hash, else try again.
      if (!isErrno(error, ["EEXIST", "ENOTEMPTY", "ENOTDIR"])) throw error;
      if (await isRight()) return { path: keep, sha256: hash };
    }
  }
  throw new Error(`the kept classes at ${keep} could not be written with their hash`);
}

const isErrno = (error: unknown, codes: readonly string[]): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string" &&
  codes.includes(error.code);

/**
 * Records the golden outputs and the kept old classes into `baseline`; a failure is recorded.
 * `dependencies` replaces the work copy's class path (siblings kept below SUNSET_HOME).
 */
async function recordGoldenInto(
  baseline: BehaviourBaseline,
  copy: WorkCopy,
  options: BehaviourOptions & { javaHome: string },
  dependencies: readonly string[] = copy.dependencies,
): Promise<void> {
  const { emit } = options;
  const seed = baseline.seed;
  try {
    baseline.oldClasses = await keepClasses(copy.classesDir);
    const harness = options.harness ?? jvmHarness(options.javaHome);
    baseline.golden = await recordGolden(
      harness,
      sideOf(options.javaHome, copy.classesDir, dependencies),
      copy.classesDir,
      seed,
    );
    emit("golden_recorded", {
      calls: baseline.golden.calls.length,
      unstable: baseline.golden.unstableEntryPoints,
      skipped: baseline.golden.skipped.map((s) => s.id),
      refused: baseline.golden.skipped
        .filter((s) => s.reasons.some((r) => r.startsWith("refused: ")))
        .map((s) => s.id),
      timedOut: baseline.golden.timedOut,
    });
  } catch (error) {
    baseline.goldenNotRun = message(error);
    const cause = causeOf(error);
    if (cause !== undefined) baseline.goldenNotRunCause = cause;
    emit("behaviour_capture_failed", {
      step: "golden",
      reason: baseline.goldenNotRun,
      ...(cause === undefined ? {} : { cause }),
    });
  }
}

const pitOptions = (options: BehaviourOptions & { javaHome: string }) => ({
  javaHome: options.javaHome,
  localRepo: options.localRepo ?? sunsetPath(["m2"]),
  emit: options.emit,
  ...(options.fetchJar === undefined ? {} : { fetch: options.fetchJar }),
  ...(options.runner === undefined ? {} : { runner: options.runner }),
  ...(options.offline === undefined ? {} : { offline: options.offline }),
});

/** The old build's PIT baseline; every failure is a `not_run` with an event. */
async function pitOf(
  copy: WorkCopy,
  options: BehaviourOptions & { javaHome: string },
  suiteGreen: boolean,
): Promise<PitBaseline> {
  const measure = (alone: boolean): Promise<PitBaseline> =>
    (options.runPit ?? runPit)(copy, {
      ...pitOptions(options),
      suiteGreen,
      ...(alone ? { alone } : {}),
    }).catch((error: unknown) => ({
      status: "not_run" as const,
      reason: message(error),
      ...(causeOf(error) === undefined ? {} : { cause: "environment" as const }),
    }));
  let pit = await measure(false);
  // Results the machine lost would make the old score too low and let a weaker suite through:
  // measure once more, alone, and keep the run that lost fewer.
  if (pit.status === "ran" && (pit.lost ?? 0) > 0) {
    const first = pit;
    const second = await measure(true);
    options.emit("pit_measured_again", {
      build: "old",
      first: pitSummary(first, first),
      second:
        second.status === "ran"
          ? pitSummary(first, second)
          : { status: "not_run", reason: second.reason },
    });
    if (second.status === "ran" && (second.lost ?? 0) < (first.lost ?? 0)) pit = second;
    const lost = pit.status === "ran" ? (pit.lost ?? 0) : 0;
    if (lost > 0)
      pit = {
        status: "not_run",
        cause: "environment",
        reason: `PIT lost ${lost} mutation ${lost === 1 ? "result" : "results"} of the old build in two runs (run error, not started or still running), so its score would be too low`,
      };
  }
  options.emit(
    pit.status === "ran" ? "pit_recorded" : "behaviour_capture_failed",
    pit.status === "ran"
      ? { classes: pit.targetClasses }
      : {
          step: "pit",
          reason: pit.reason,
          ...(pit.cause === undefined ? {} : { cause: pit.cause }),
        },
  );
  return pit;
}

/**
 * Reasons of manifests written before `cause` existed that came from the machine, not from the
 * module: a JAR that had not been fetched, a directory that was missing, a class path that could
 * not be read. A red suite, no classes or PIT past its time limit are the module's own reasons.
 */
const OLD_ENVIRONMENT_REASONS = [
  "is not in the local Maven repository",
  "the test class path could not be read",
  "ENOENT: no such file or directory",
] as const;

/** Whether a `not_run` baseline part came from the machine and may be measured again. */
export function fromMachine(reason: string | undefined, cause: CheckCause | undefined): boolean {
  if (cause === "environment") return true;
  return reason !== undefined && OLD_ENVIRONMENT_REASONS.some((r) => reason.includes(r));
}

export type RemeasurePart = "golden" | "pit" | "children";

/**
 * Whether a stored baseline is a parent's from before `children` existed: no classes of its own
 * (PIT said so, golden called nothing) and no `children` key. A plain module is never one.
 */
export const isOldParentBaseline = (baseline: BehaviourBaseline): boolean =>
  baseline.children === undefined &&
  baseline.pit.status === "not_run" &&
  baseline.pit.reason === NO_CLASSES_REASON &&
  baseline.golden !== undefined &&
  baseline.golden.calls.length === 0;

/** The children that were not recorded because of the machine: a fault or the time limit. */
export const lostChildren = (baseline: BehaviourBaseline): string[] =>
  Object.entries(baseline.children ?? {})
    .filter(
      ([, c]) =>
        c.golden === undefined &&
        c.goldenNotRun !== undefined &&
        fromMachine(c.goldenNotRun, c.goldenNotRunCause),
    )
    .map(([path]) => path)
    .sort(compareCodeUnits);

/**
 * The parts of a stored baseline to measure again: `golden` (with the old classes), `pit`, and
 * `children` for a parent's baseline that has none.
 */
export function remeasureParts(baseline: BehaviourBaseline | undefined): RemeasurePart[] {
  if (baseline === undefined) return [];
  const parts: RemeasurePart[] = [];
  if (isOldParentBaseline(baseline) || lostChildren(baseline).length > 0) parts.push("children");
  if (
    baseline.golden === undefined &&
    baseline.goldenNotRun !== undefined &&
    fromMachine(baseline.goldenNotRun, baseline.goldenNotRunCause)
  )
    parts.push("golden");
  if (baseline.pit.status === "not_run" && fromMachine(baseline.pit.reason, baseline.pit.cause))
    parts.push("pit");
  return parts;
}

/**
 * Measures again, on the old JDK, the parts of `baseline` that were `not_run` because of the
 * machine. What was recorded stays as it is; only those parts are filled in. `filled` names what
 * now has a value; a part that is still `not_run` keeps its new reason and cause. Never throws.
 */
export async function remeasureBehaviour(
  moduleDir: string,
  baseline: BehaviourBaseline,
  options: BehaviourOptions & { javaHome: string; suiteGreen: boolean },
): Promise<{ baseline: BehaviourBaseline; filled: RemeasurePart[] }> {
  const { emit } = options;
  const parts = remeasureParts(baseline);
  if (parts.length === 0) return { baseline, filled: [] };
  emit("behaviour_remeasure_started", { parts });
  let copy: WorkCopy;
  try {
    copy = await prepareWorkCopy(moduleDir, "old", copyOptions(options.javaHome, options));
  } catch (error) {
    emit("behaviour_capture_failed", {
      step: "work_copy",
      reason: message(error),
      cause: "environment",
    });
    return { baseline, filled: [] };
  }
  const next: BehaviourBaseline = structuredClone(baseline);
  const filled: RemeasurePart[] = [];
  if (parts.includes("children")) {
    // An old parent's baseline is measured whole; otherwise only the children the machine lost.
    const only = isOldParentBaseline(baseline) ? undefined : new Set(lostChildren(baseline));
    await recordChildrenInto(next, moduleDir, copy, options, only);
    const done =
      only === undefined
        ? next.children !== undefined
        : [...only].some((p) => next.children?.[p]?.golden !== undefined);
    if (done) filled.push("children");
  }
  if (parts.includes("golden")) {
    const fresh: BehaviourBaseline = {
      seed: baseline.seed,
      pit: baseline.pit,
      oldClasspath: copy.dependencies,
      sources: baseline.sources,
    };
    await recordGoldenInto(fresh, copy, options);
    if (fresh.golden !== undefined && fresh.oldClasses !== undefined) {
      next.golden = fresh.golden;
      next.oldClasses = fresh.oldClasses;
      next.oldClasspath = copy.dependencies;
      delete next.goldenNotRun;
      delete next.goldenNotRunCause;
      filled.push("golden");
    }
  }
  if (parts.includes("pit")) {
    const pit = await pitOf(copy, options, options.suiteGreen);
    if (pit.status === "ran") filled.push("pit");
    next.pit = pit;
  }
  return { baseline: filled.length === 0 ? baseline : next, filled };
}

export const BEHAVIOUR_CHECKS = ["golden", "pit", "fuzz"] as const;

/** The checks as `not_run`; `cause` marks a machine failure the crew may retry later. */
export const notRun = (detail: string, cause?: CheckCause): Check[] =>
  BEHAVIOUR_CHECKS.map((name) => ({
    name,
    status: "not_run",
    detail,
    ...(cause === undefined ? {} : { cause }),
  }));

/** `environment` when the error shows the machine failed (quota, space, memory), else nothing. */
export const causeOf = (error: unknown): CheckCause | undefined =>
  errorEnvironmentCause(error) === undefined ? undefined : "environment";

/** Top-level class names whose source file changed, was added or removed. */
export function changedClasses(
  before: Record<string, string>,
  after: Record<string, string>,
): Set<string> {
  const out = new Set<string>();
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[path] === after[path] || !path.endsWith(".java")) continue;
    out.add(path.slice(0, -".java".length).replaceAll("/", "."));
  }
  return out;
}

export interface ChallengeBehaviourOptions extends BehaviourOptions {
  javaHome: string;
  oldJavaHome: string;
  proposeInputs?: ProposeInputs;
}

/** Checks the new build in `worktree` (already built) against the baseline. */
export async function challengeBehaviour(
  baseline: BehaviourBaseline | undefined,
  worktree: string,
  options: ChallengeBehaviourOptions,
): Promise<{ checks: Check[]; refusals: Refusal[]; copy?: WorkCopy }> {
  const { emit } = options;
  if (baseline === undefined) {
    emit("behaviour_not_run", { reason: "no baseline" });
    return { checks: notRun("the manifest has no behaviour baseline"), refusals: [] };
  }
  let copy: WorkCopy;
  try {
    copy = await prepareWorkCopy(worktree, "new", copyOptions(options.javaHome, options));
  } catch (error) {
    const reason = message(error);
    const cause = causeOf(error);
    emit("behaviour_not_run", { step: "work_copy", reason, ...(cause ? { cause } : {}) });
    return { checks: notRun(reason, cause), refusals: [] };
  }
  const harness = options.harness ?? jvmHarness(options.oldJavaHome);
  const now = sideOf(options.javaHome, copy.classesDir, copy.dependencies);
  const checks: Check[] = [];
  const refusals: Refusal[] = [];
  let changed = new Set<string>();
  // The old build kept for the manifest, checked against its hash once; golden confirms its
  // differences on it and fuzz runs against it.
  type OldBuild = { side: JvmSide } | { detail: string };
  const oldBuilds = new Map<string, Promise<OldBuild>>();
  const keptOldOf = (key: string, part: ChildBaseline | BehaviourBaseline): Promise<OldBuild> => {
    let found = oldBuilds.get(key);
    if (found === undefined) {
      found = (async (): Promise<OldBuild> => {
        const kept = part.oldClasses;
        if (part.golden === undefined || kept === undefined)
          return {
            detail: `no old build to fuzz against: ${part.goldenNotRun ?? "not recorded"}`,
          };
        const libraries = "oldLibraries" in part ? (part.oldLibraries ?? []) : [];
        for (const k of [kept, ...libraries])
          if (treeHash(await fileHashes(k.path)) !== k.sha256)
            return {
              detail: `the old build's classes at ${k.path} do not match their hash in the manifest`,
            };
        return { side: sideOf(options.oldJavaHome, kept.path, part.oldClasspath) };
      })();
      oldBuilds.set(key, found);
    }
    return found;
  };
  const keptOld = (): Promise<OldBuild> => keptOldOf(".", baseline);
  // The children of a parent: their new work copies and the entry points golden refused.
  const childCopies = new Map<string, WorkCopy>();
  const childChanged = new Map<string, Set<string>>();
  const askedAlone = new Map<string, AloneBudget>();
  // The control side: the old class path on the new JDK.
  const controlOf = (old: JvmSide): JvmSide => ({
    javaHome: options.javaHome,
    classpath: old.classpath,
  });
  const step = async (name: string, body: () => Promise<{ check: Check; refusals: Refusal[] }>) => {
    emit("check_started", { check: name });
    try {
      const r = await body();
      checks.push(r.check);
      refusals.push(...r.refusals);
      emit(r.check.status === "failed" ? "check_failed" : "check_finished", {
        check: name,
        status: r.check.status,
        detail: r.check.detail,
      });
    } catch (error) {
      const detail = message(error);
      const cause = causeOf(error);
      checks.push({ name, status: "not_run", detail, ...(cause ? { cause } : {}) });
      emit("check_failed", { check: name, status: "not_run", detail, ...(cause ? { cause } : {}) });
    }
  };
  await step("golden", async () => {
    if (baseline.golden === undefined)
      return {
        check: {
          name: "golden",
          status: "not_run",
          detail: `no golden outputs: ${baseline.goldenNotRun ?? "not recorded"}`,
        },
        refusals: [],
      };
    if (baseline.children !== undefined) {
      const merged = await compareChildren(baseline.children, copy, options, {
        harness,
        keptOldOf,
        childCopies,
        childChanged,
        askedAlone,
        worktree,
        problems: baseline.childProblems ?? [],
      });
      return merged;
    }
    const old = await keptOld();
    if ("detail" in old) emit("golden_confirm_unavailable", { reason: old.detail });
    const r = await compareGolden(harness, now, baseline.golden, {
      emit,
      askedAlone: aloneBudget(askedAlone, "."),
      ...("side" in old ? { old: old.side, control: controlOf(old.side) } : {}),
    });
    changed = r.changed;
    return r;
  });
  await step("pit", async () => {
    const measure = (alone: boolean): Promise<PitBaseline> =>
      (options.runPit ?? runPit)(copy, {
        ...pitOptions(options),
        suiteGreen: true,
        ...(baseline.pit.status === "ran" ? { targetClasses: baseline.pit.targetClasses } : {}),
        ...(alone ? { alone } : {}),
      });
    const first = await measure(false);
    if (!lostSuspected(baseline.pit, first)) return comparePit(baseline.pit, first);
    // The score fell and the machine may have lost results: measure once more, alone. The second
    // run counts; comparePit makes it `not_run` only when the results still lost could explain the
    // drop, and refuses it when even all of them counted as killed leave the score too low.
    const second = await measure(true);
    if (baseline.pit.status === "ran" && first.status === "ran")
      emit("pit_measured_again", {
        build: "new",
        was: pitSummary(baseline.pit, baseline.pit),
        first: pitSummary(baseline.pit, first),
        second:
          second.status === "ran"
            ? pitSummary(baseline.pit, second)
            : { status: "not_run", reason: second.reason },
      });
    return comparePit(baseline.pit, second);
  });
  await step("fuzz", async () => {
    if (baseline.children !== undefined)
      return fuzzChildren(baseline.children, worktree, options, {
        harness,
        keptOldOf,
        childCopies,
        childChanged,
        askedAlone,
        worktree,
        problems: baseline.childProblems ?? [],
      });
    const golden = baseline.golden;
    const old = await keptOld();
    if (golden === undefined || "detail" in old)
      return {
        check: {
          name: "fuzz",
          status: "not_run",
          detail: "detail" in old ? old.detail : "no golden outputs",
        },
        refusals: [],
      };
    const after = await fileHashes(join(worktree, "src", "main", "java"));
    return fuzz(harness, {
      old: old.side,
      control: controlOf(old.side),
      now,
      emit,
      baseline: golden,
      changedClasses: changedClasses(baseline.sources, after),
      alreadyChanged: changed,
      askedAlone: aloneBudget(askedAlone, "."),
      ...(options.proposeInputs === undefined ? {} : { proposeInputs: options.proposeInputs }),
    });
  });
  if (baseline.children !== undefined) {
    // A parent has no classes: the mutation check does not reach the modules below it.
    const at = checks.findIndex((c) => c.name === "pit" && c.status === "not_run");
    const pit = checks[at];
    if (pit !== undefined) checks[at] = { ...pit, detail: PARENT_PIT_DETAIL };
  }
  return { checks, refusals, copy };
}

interface ChildContext {
  harness: HarnessRunner;
  keptOldOf: (key: string, part: ChildBaseline) => Promise<{ side: JvmSide } | { detail: string }>;
  childCopies: Map<string, WorkCopy>;
  childChanged: Map<string, Set<string>>;
  /** Per module (`.` for a single one): the calls still allowed to be asked alone, golden and fuzz together. */
  askedAlone: Map<string, AloneBudget>;
  worktree: string;
  /** Problems the reactor reported when the children were recorded. */
  problems: string[];
}

/** The one allowance of a module for calls asked alone; made on first use. */
function aloneBudget(budgets: Map<string, AloneBudget>, key: string): AloneBudget {
  let budget = budgets.get(key);
  if (budget === undefined) {
    budget = { left: MAX_ASKED_ALONE };
    budgets.set(key, budget);
  }
  return budget;
}

const controlSide = (options: ChallengeBehaviourOptions, old: JvmSide): JvmSide => ({
  javaHome: options.javaHome,
  classpath: old.classpath,
});

/**
 * Golden of every child of a parent, one after the other, inside one time limit. A difference of a
 * child is a refusal that begins with its path. Children not reached, without a recorded baseline
 * or whose class path cannot be read are listed in the detail and count as not checked.
 */
async function compareChildren(
  children: Record<string, ChildBaseline>,
  copy: WorkCopy,
  options: ChallengeBehaviourOptions,
  ctx: ChildContext,
): Promise<{ check: Check; refusals: Refusal[] }> {
  const clock = options.clock ?? Date.now;
  const paths = Object.keys(children).sort(compareCodeUnits);
  const limit = childrenLimitMs(paths.length, options.goldenLimitMs);
  const started = clock();
  const refusals: Refusal[] = [];
  const notChecked: string[] = [];
  const unchanged: string[] = [];
  const details: string[] = [];
  let calls = 0;
  let points = 0;
  let recorded = 0;
  let compared = 0;
  for (const path of paths) {
    const part = children[path] as ChildBaseline;
    if (await unchangedOwnLevel(part, ctx.worktree, path)) {
      unchanged.push(path);
      continue;
    }
    if (clock() - started > limit) {
      notChecked.push(`${path} (time limit of ${Math.round(limit / 1000)} s reached)`);
      options.emit("children_time_limit", { path });
      continue;
    }
    if (part.golden === undefined) {
      notChecked.push(`${path} (no golden outputs: ${part.goldenNotRun ?? "not recorded"})`);
      continue;
    }
    const one = await compareOne(path, part.golden, part, copy, options, ctx);
    refusals.push(...one.refusals);
    recorded += part.golden.calls.length;
    if (one.notChecked !== undefined) notChecked.push(one.notChecked);
    if (one.detail === undefined) continue;
    // Only a module whose check ran counts: calls that all timed out compared nothing.
    calls += part.golden.calls.length;
    points += part.golden.entryPoints.length;
    compared++;
    details.push(one.detail);
  }
  const parts = [
    `${compared} of ${paths.length - unchanged.length} modules below the parent compared: ${calls} calls of ${points} entry points`,
    ...details,
  ];
  if (unchanged.length > 0)
    parts.push(`not compared, unchanged and with a Java level of its own: ${unchanged.join(", ")}`);
  for (const problem of ctx.problems) notChecked.push(`reactor problem ${problem}`);
  if (notChecked.length > 0) parts.push(`not checked: ${notChecked.join(", ")}`);
  const nothing = compared === 0 && refusals.length === 0;
  return {
    check: {
      name: "golden",
      status: refusals.length > 0 ? "failed" : nothing ? "not_run" : "passed",
      detail: `${nothing && recorded === 0 ? `${NO_ENTRY_POINT}: ` : ""}${parts.join("; ")}`,
    },
    refusals,
  };
}

/** A child with a Java level of its own whose POM and sources are the base's: it is not compared. */
async function unchangedOwnLevel(
  part: ChildBaseline,
  worktree: string,
  path: string,
): Promise<boolean> {
  if (part.ownLevel !== true || part.pom === undefined) return false;
  const dir = join(worktree, path);
  if ((await pomHash(dir)) !== part.pom) return false;
  const after = await fileHashes(join(dir, "src", "main", "java"));
  return treeHash(after) === treeHash(part.sources);
}

/**
 * Golden of one child. A crash of the harness for this child is not thrown: it is listed as not
 * checked with a `child_not_run` event, so the next child is still compared.
 */
async function compareOne(
  path: string,
  golden: GoldenBaseline,
  part: ChildBaseline,
  copy: WorkCopy,
  options: ChallengeBehaviourOptions,
  ctx: ChildContext,
): Promise<{ refusals: Refusal[]; notChecked?: string; detail?: string }> {
  const lost = (error: unknown) => {
    const reason = message(error);
    ctx.childCopies.delete(path);
    options.emit("child_not_run", { path, reason });
    return { refusals: [], notChecked: `${path} (${reason})` };
  };
  let now: WorkCopy;
  try {
    now = await childCopy(copy, path);
  } catch (error) {
    return lost(error);
  }
  ctx.childCopies.set(path, now);
  try {
    const old = await ctx.keptOldOf(path, part);
    if ("detail" in old) options.emit("golden_confirm_unavailable", { path, reason: old.detail });
    const r = await compareGolden(
      ctx.harness,
      sideOf(options.javaHome, now.classesDir, now.dependencies),
      golden,
      {
        emit: options.emit,
        askedAlone: aloneBudget(ctx.askedAlone, path),
        ...("side" in old ? { old: old.side, control: controlSide(options, old.side) } : {}),
      },
    );
    ctx.childChanged.set(path, r.changed);
    const refusals = r.refusals.map((x) => ({ ...x, evidence: childEvidence(path, x.evidence) }));
    if (r.check.status === "not_run")
      return { refusals, notChecked: `${path} (${r.check.detail})` };
    return { refusals, detail: childEvidence(path, r.check.detail) };
  } catch (error) {
    return lost(error);
  }
}

/** Fuzzes the changed public entry points of the children golden compared. */
async function fuzzChildren(
  children: Record<string, ChildBaseline>,
  worktree: string,
  options: ChallengeBehaviourOptions,
  ctx: ChildContext,
): Promise<{ check: Check; refusals: Refusal[] }> {
  const refusals: Refusal[] = [];
  const details: string[] = [];
  const notChecked: string[] = [];
  let ran = false;
  for (const path of Object.keys(children).sort(compareCodeUnits)) {
    const part = children[path] as ChildBaseline;
    const now = ctx.childCopies.get(path);
    if (part.golden === undefined || now === undefined) continue;
    try {
      const old = await ctx.keptOldOf(path, part);
      if ("detail" in old) {
        details.push(childEvidence(path, old.detail));
        continue;
      }
      const after = await fileHashes(join(worktree, path, "src", "main", "java"));
      const r = await fuzz(ctx.harness, {
        old: old.side,
        control: controlSide(options, old.side),
        now: sideOf(options.javaHome, now.classesDir, now.dependencies),
        emit: options.emit,
        baseline: part.golden,
        changedClasses: changedClasses(part.sources, after),
        alreadyChanged: ctx.childChanged.get(path) ?? new Set<string>(),
        askedAlone: aloneBudget(ctx.askedAlone, path),
        ...(options.proposeInputs === undefined ? {} : { proposeInputs: options.proposeInputs }),
      });
      ran ||= r.check.status !== "not_run";
      refusals.push(
        ...r.refusals.map((x) => ({ ...x, evidence: childEvidence(path, x.evidence) })),
      );
      details.push(childEvidence(path, r.check.detail));
    } catch (error) {
      // One module's crash does not hide the next module's result.
      const reason = message(error);
      options.emit("child_not_run", { path, reason });
      notChecked.push(`${path} (${reason})`);
    }
  }
  const status = refusals.length > 0 ? "failed" : ran ? "passed" : "not_run";
  if (notChecked.length > 0) details.push(`not checked: ${notChecked.join(", ")}`);
  const text = details.length === 0 ? "no module below the parent to fuzz" : details.join("; ");
  return {
    check: {
      name: "fuzz",
      status,
      detail: status === "not_run" ? `${NO_FUZZ_TARGET}: ${text}` : text,
    },
    refusals,
  };
}
