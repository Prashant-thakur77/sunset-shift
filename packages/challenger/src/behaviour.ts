/**
 * The behaviour checks: golden outputs, PIT and differential fuzzing. `captureBehaviour` records the
 * old build's side for the manifest; `challengeBehaviour` checks the new build against it. Every
 * step and every failure emits an event; a check that cannot run is `not_run` with its reason.
 */
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, relative } from "node:path";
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
import { fuzz, type ProposeInputs } from "./fuzz.js";
import { compareGolden, type GoldenBaseline, recordGolden } from "./golden.js";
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
  return baseline;
}

/** Records the golden outputs and the kept old classes into `baseline`; a failure is recorded. */
async function recordGoldenInto(
  baseline: BehaviourBaseline,
  copy: WorkCopy,
  options: BehaviourOptions & { javaHome: string },
): Promise<void> {
  const { emit } = options;
  const seed = baseline.seed;
  try {
    const hash = treeHash(await fileHashes(copy.classesDir));
    const keep = sunsetPath(["baselines", hash.slice(0, 32), "classes"]);
    // Local scratch below SUNSET_HOME, not an external write.
    await rm(keep, { recursive: true, force: true });
    await mkdir(keep, { recursive: true });
    await cp(copy.classesDir, keep, { recursive: true });
    baseline.oldClasses = { path: keep, sha256: hash };
    const harness = options.harness ?? jvmHarness(options.javaHome);
    baseline.golden = await recordGolden(
      harness,
      sideOf(options.javaHome, copy.classesDir, copy.dependencies),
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
    emit("behaviour_capture_failed", { step: "golden", reason: baseline.goldenNotRun });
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

/** The parts of a stored baseline to measure again: `golden` (with the old classes) and `pit`. */
export function remeasureParts(baseline: BehaviourBaseline | undefined): ("golden" | "pit")[] {
  if (baseline === undefined) return [];
  const parts: ("golden" | "pit")[] = [];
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
): Promise<{ baseline: BehaviourBaseline; filled: ("golden" | "pit")[] }> {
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
  const filled: ("golden" | "pit")[] = [];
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
  let oldBuild: Promise<{ side: JvmSide } | { detail: string }> | undefined;
  const keptOld = (): Promise<{ side: JvmSide } | { detail: string }> => {
    oldBuild ??= (async () => {
      const kept = baseline.oldClasses;
      if (baseline.golden === undefined || kept === undefined)
        return {
          detail: `no old build to fuzz against: ${baseline.goldenNotRun ?? "not recorded"}`,
        };
      if (treeHash(await fileHashes(kept.path)) !== kept.sha256)
        return {
          detail: `the old build's classes at ${kept.path} do not match their hash in the manifest`,
        };
      return { side: sideOf(options.oldJavaHome, kept.path, baseline.oldClasspath) };
    })();
    return oldBuild;
  };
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
    const old = await keptOld();
    if ("detail" in old) emit("golden_confirm_unavailable", { reason: old.detail });
    const r = await compareGolden(harness, now, baseline.golden, {
      emit,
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
      ...(options.proposeInputs === undefined ? {} : { proposeInputs: options.proposeInputs }),
    });
  });
  return { checks, refusals, copy };
}
