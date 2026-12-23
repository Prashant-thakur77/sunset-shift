/**
 * The frozen manifest: inventory, build settings, per-test outcomes on the old JDK and the class
 * version target. `lockManifest` hashes canonical JSON; `loadManifest` throws when the hash does
 * not match the content.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits, redact } from "@sunset-shift/core";
import { type BehaviourBaseline, captureBehaviour, type EventSink } from "./behaviour.js";
import { type BuildSettings, hidesAllTests, readBuildSettings } from "./build-settings.js";
import { separateParentChildren } from "./children.js";
import { type ClassScan, scanClasses } from "./class-version.js";
import { buildInventory, type Inventory, sha256 } from "./inventory.js";
import type { HarnessRunner } from "./jvm.js";
import { type MavenRunner, runMaven } from "./maven.js";
import { mavenCause } from "./maven-cause.js";
import { errorLines } from "./packaging.js";
import type { TestOutcome, TestResults } from "./surefire.js";

export interface Manifest {
  formatVersion: 1;
  inventory: Inventory;
  settings: BuildSettings;
  results: TestResults;
  totals: TestOutcome;
  /** Tests that already failed on the old JDK; their outcome never fails the module. */
  failingBefore: string[];
  /**
   * `observed` and `target` count only classes the build compiled. `sourceClasses` lists `.class`
   * files of the source tree (test data); they are never checked, but a new one is refused.
   */
  classVersion: { observed: number[]; target: number; sourceClasses: string[] };
  /** Golden outputs, PIT numbers, seed and old classes of the old build. */
  behaviour?: BehaviourBaseline;
  /** Line coverage on the old JDK, recorded by the Characterizer. */
  coverage?: { covered: number; missed: number; minLineCoverage: number };
  /**
   * Whole seconds the capture build took on the old JDK (task 123); absent in older manifests. A
   * timing, not a fact of the module: `manifestHash` leaves it out, so a repeated capture that takes
   * another number of seconds has the same hash.
   */
  buildSeconds?: number;
  /** Keys of the SonarQube issues open at the base commit, or why they could not be read. */
  sonarIssues?: { status: "ok"; keys: string[] } | { status: "unavailable"; reason: string };
}

export interface LockedManifest {
  hash: string;
  manifest: Manifest;
}

export interface CaptureOptions {
  javaHome: string;
  /** Major class version the migration must reach, for example 61 for Java 17. */
  targetClassVersion: number;
  timeoutMs?: number;
  localRepo?: string;
  offline?: boolean;
  mavenArgs?: readonly string[];
  /**
   * The repository root and the module's path in it. For a POM module that other modules name as
   * their parent and that lists none, Maven runs at the root for those modules (see
   * `separateParentChildren`), so the capture holds their tests.
   */
  repo?: { root: string; modulePath: string };
  runner?: MavenRunner;
  /** `false` skips the behaviour baseline; default records it with `DEFAULT_SEED`. */
  behaviour?: false | { seed?: number; harness?: HarnessRunner };
  emit: EventSink;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new Error("non-finite number in manifest");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => compareCodeUnits(a, b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * SHA-256 of the canonical JSON of the manifest without `buildSeconds`. Two manifests that differ
 * only in `buildSeconds` (or one with it and one without) have the same hash; any other difference
 * changes it. Hashes stored in older files, which were made over the whole manifest, are still
 * accepted by the loader for a manifest without `buildSeconds`; see `loadManifest`.
 */
export const manifestHash = (manifest: Manifest): string => {
  const { buildSeconds: _timing, ...rest } = manifest;
  return sha256(canonicalJson(rest));
};

export function totalsOf(results: TestResults): TestOutcome {
  const totals: TestOutcome = { executed: 0, passed: 0, failed: 0, skipped: 0 };
  for (const o of Object.values(results)) {
    totals.executed += o.executed;
    totals.passed += o.passed;
    totals.failed += o.failed;
    totals.skipped += o.skipped;
  }
  return totals;
}

/** How Maven runs for a module, and the modules whose classes are scanned. */
export interface MavenPlan {
  cwd: string;
  args: readonly string[];
  /** The separate parent's modules (see `separateParentChildren`); empty for any other module. */
  through: string[];
}

/**
 * The one place that decides where Maven runs and which modules are measured: capture and challenge
 * both call it, so the two sides cannot differ.
 */
export async function planMaven(
  moduleDir: string,
  repo: { root: string; modulePath: string } | undefined,
  mavenArgs?: readonly string[],
): Promise<MavenPlan> {
  const through =
    repo === undefined
      ? []
      : await separateParentChildren(repo.root, repo.modulePath).catch(() => []);
  if (through.length > 0 && repo !== undefined)
    return {
      cwd: repo.root,
      args: mavenArgs ?? ["-pl", through.join(","), "-am", "test"],
      through,
    };
  return { cwd: moduleDir, args: mavenArgs ?? ["test"], through };
}

/**
 * The class scan of a module; for a separate parent, the scan of each of its modules, with paths
 * relative to the repository root.
 */
export async function scanPlanned(
  moduleDir: string,
  plan: MavenPlan,
  repoRoot: string | undefined,
  options: { scanScratch?: boolean } = {},
): Promise<ClassScan> {
  if (plan.through.length === 0 || repoRoot === undefined) return scanClasses(moduleDir, options);
  const classes: ClassScan["classes"] = [];
  const sourceClasses: string[] = [];
  for (const child of plan.through) {
    const one = await scanClasses(join(repoRoot, child), options);
    classes.push(...one.classes.map((c) => ({ ...c, file: `${child}/${c.file}` })));
    sourceClasses.push(...one.sourceClasses.map((f) => `${child}/${f}`));
  }
  return {
    classes: classes.sort((a, b) => compareCodeUnits(a.file, b.file)),
    sourceClasses: sourceClasses.sort(compareCodeUnits),
  };
}

/** Captures the manifest of `moduleDir` on the old JDK. Throws when it cannot be trusted. */
export async function captureManifest(
  moduleDir: string,
  options: CaptureOptions,
): Promise<Manifest> {
  const { emit } = options;
  emit("capture_started", {});
  try {
    return await capture(moduleDir, options, emit);
  } catch (error) {
    emit("capture_failed", {
      reason: redact(error instanceof Error ? error.message : String(error)),
    });
    throw error;
  }
}

async function capture(
  moduleDir: string,
  options: CaptureOptions,
  emit: EventSink,
): Promise<Manifest> {
  const inventory = await buildInventory(moduleDir);
  const firstError = inventory.errors.find((e) => !e.skipped);
  if (firstError)
    throw new Error(`cannot capture: ${firstError.file}:${firstError.line} ${firstError.message}`);
  const settings = await readBuildSettings(moduleDir);
  // A flag may hide nothing (Failsafe only, an undefined property): the run decides, not the POM.
  const flag = settings.flags.find(hidesAllTests);
  const plan = await planMaven(moduleDir, options.repo, options.mavenArgs);
  if (plan.through.length > 0) emit("capture_through_children", { modules: plan.through });
  const run = await (options.runner ?? runMaven)({
    cwd: plan.cwd,
    args: plan.args,
    javaHome: options.javaHome,
    timeoutMs: options.timeoutMs ?? 30 * 60_000,
    ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
    ...(options.offline === undefined ? {} : { offline: options.offline }),
  });
  if (run.timedOut) throw new Error("cannot capture: Maven timed out on the old JDK");
  const totals = totalsOf(run.results);
  const failingBefore = Object.entries(run.results)
    .filter(([, o]) => o.failed > 0)
    .map(([id]) => id)
    .sort(compareCodeUnits);
  if (totals.executed === 0) {
    // A missing offline dependency looks like a missing test; Maven's own words tell them apart.
    const cause = mavenCause(run.outputTail);
    if (cause !== undefined && run.exitCode !== 0) {
      const hint = flag ? ` (${flag.setting} in ${flag.file} is set too)` : "";
      throw new Error(`cannot capture: Maven failed on the old JDK: ${cause}${hint}`);
    }
    if (flag) throw new Error(`cannot capture: tests hidden by ${flag.setting} in ${flag.file}`);
    if (cause !== undefined)
      throw new Error(`cannot capture: Maven failed on the old JDK: ${cause}`);
    const tail = redact(run.outputTail.slice(-1500)).trim();
    throw new Error(
      `cannot capture: no test ran on the old JDK${tail === "" ? "" : `; end of Maven output:\n${tail}`}`,
    );
  }
  if (run.exitCode !== 0 && failingBefore.length === 0) {
    // Maven's own first [ERROR] lines, redacted and cut, say why; else the end of its output.
    const lines = errorLines(run.outputTail);
    const tail = redact(run.outputTail.slice(-1500)).trim();
    let why = "";
    if (lines.length > 0) why = `: ${lines.join("\n")}`;
    else if (tail !== "") why = `; end of Maven output:\n${tail}`;
    throw new Error(
      `cannot capture: Maven exited ${run.exitCode} on the old JDK with no failing test${why}`,
    );
  }
  // Inventory methods without a result stay without one: `results` and `totals` hold only what ran.
  if (flag)
    emit("hiding_flag_tests_ran", {
      setting: flag.setting,
      file: flag.file,
      tests: totals.executed,
    });
  const scan = await scanPlanned(moduleDir, plan, options.repo?.root);
  const observed = [...new Set(scan.classes.map((c) => c.major))].sort((a, b) => a - b);
  const behaviour =
    options.behaviour === false
      ? undefined
      : await captureBehaviour(moduleDir, {
          javaHome: options.javaHome,
          suiteGreen: run.exitCode === 0 && failingBefore.length === 0,
          emit,
          ...(options.behaviour?.seed === undefined ? {} : { seed: options.behaviour.seed }),
          ...(options.behaviour?.harness === undefined
            ? {}
            : { harness: options.behaviour.harness }),
          ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
          ...(options.offline === undefined ? {} : { offline: options.offline }),
          ...(options.runner === undefined ? {} : { runner: options.runner }),
        });
  emit("manifest_captured", { tests: totals.executed });
  return {
    ...(behaviour === undefined ? {} : { behaviour }),
    formatVersion: 1,
    inventory,
    settings,
    results: run.results,
    totals,
    failingBefore,
    ...(Number.isFinite(run.durationMs) && run.durationMs >= 0
      ? { buildSeconds: Math.round(run.durationMs / 1000) }
      : {}),
    classVersion: {
      observed,
      target: options.targetClassVersion,
      sourceClasses: scan.sourceClasses,
    },
  };
}

/**
 * Whether `hash` is the hash of `manifest`: the current one, or the one older files hold, made over
 * the whole manifest with `buildSeconds`.
 */
export const manifestHashMatches = (manifest: Manifest, hash: string): boolean =>
  hash === manifestHash(manifest) || hash === sha256(canonicalJson(manifest));

/** Hashes the manifest and, given a path, writes `{ hash, manifest }` there. */
export async function lockManifest(manifest: Manifest, path?: string): Promise<LockedManifest> {
  const locked = { hash: manifestHash(manifest), manifest };
  if (path !== undefined)
    await writeFile(path, `${JSON.stringify(locked, null, 2)}\n`, { flag: "wx" });
  return locked;
}

/** Loads a locked manifest. Throws when the hash does not match, or differs from `expectedHash`. */
export async function loadManifest(path: string, expectedHash?: string): Promise<Manifest> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<LockedManifest>;
  if (
    typeof parsed.hash !== "string" ||
    typeof parsed.manifest !== "object" ||
    parsed.manifest === null
  ) {
    throw new Error("manifest file has no hash or manifest");
  }
  const actual = manifestHash(parsed.manifest);
  if (!manifestHashMatches(parsed.manifest, parsed.hash))
    throw new Error("manifest hash does not match its content");
  if (expectedHash !== undefined && expectedHash !== actual && expectedHash !== parsed.hash)
    throw new Error("manifest hash differs from the expected hash");
  if (parsed.manifest.formatVersion !== 1) throw new Error("unknown manifest format");
  return parsed.manifest;
}
