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
import { comparePit, type PitBaseline, runPit } from "./pit.js";
import { type CheckCause, errorEnvironmentCause } from "./run-dir.js";
import { prepareWorkCopy, type WorkCopy } from "./workcopy.js";

/** The default seed; recorded in the manifest so every run uses the same inputs. */
export const DEFAULT_SEED = 20_090_009;

export interface BehaviourBaseline {
  seed: number;
  golden?: GoldenBaseline;
  goldenNotRun?: string;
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
    const reason = message(error);
    emit("behaviour_capture_failed", { step: "work_copy", reason });
    return {
      seed,
      goldenNotRun: reason,
      pit: { status: "not_run", reason },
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
  baseline.pit = await runPit(copy, {
    javaHome: options.javaHome,
    localRepo: options.localRepo ?? sunsetPath(["m2"]),
    suiteGreen: options.suiteGreen,
  }).catch((error: unknown) => ({
    status: "not_run" as const,
    reason: message(error),
    ...(causeOf(error) === undefined ? {} : { cause: "environment" as const }),
  }));
  emit(
    baseline.pit.status === "ran" ? "pit_recorded" : "behaviour_capture_failed",
    baseline.pit.status === "ran"
      ? { classes: baseline.pit.targetClasses }
      : { step: "pit", reason: baseline.pit.reason },
  );
  return baseline;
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
): Promise<{ checks: Check[]; refusals: Refusal[] }> {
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
    const r = await compareGolden(harness, now, baseline.golden);
    changed = r.changed;
    return r;
  });
  await step("pit", async () => {
    const after = await runPit(copy, {
      javaHome: options.javaHome,
      localRepo: options.localRepo ?? sunsetPath(["m2"]),
      suiteGreen: true,
      ...(baseline.pit.status === "ran" ? { targetClasses: baseline.pit.targetClasses } : {}),
    });
    return comparePit(baseline.pit, after);
  });
  await step("fuzz", async () => {
    const golden = baseline.golden;
    const kept = baseline.oldClasses;
    if (golden === undefined || kept === undefined)
      return {
        check: {
          name: "fuzz",
          status: "not_run",
          detail: `no old build to fuzz against: ${baseline.goldenNotRun ?? "not recorded"}`,
        },
        refusals: [],
      };
    if (treeHash(await fileHashes(kept.path)) !== kept.sha256)
      return {
        check: {
          name: "fuzz",
          status: "not_run",
          detail: `the old build's classes at ${kept.path} do not match their hash in the manifest`,
        },
        refusals: [],
      };
    const after = await fileHashes(join(worktree, "src", "main", "java"));
    return fuzz(harness, {
      old: sideOf(options.oldJavaHome, kept.path, baseline.oldClasspath),
      now,
      baseline: golden,
      changedClasses: changedClasses(baseline.sources, after),
      alreadyChanged: changed,
      ...(options.proposeInputs === undefined ? {} : { proposeInputs: options.proposeInputs }),
    });
  });
  return { checks, refusals };
}
