/**
 * The frozen oracle. `challenge` gathers what the migrated worktree does and `evaluate` compares it
 * with the locked manifest. Every refusal is returned, not just the first. No model decides.
 */
import { join } from "node:path";
import {
  type Check,
  compareCodeUnits,
  type Refusal,
  redact,
  type Verdict,
} from "@sunset-shift/core";
import { causeOf, challengeBehaviour, type EventSink, notRun } from "./behaviour.js";
import {
  type ArgLineContext,
  argLineChange,
  type BuildSettings,
  readBuildSettings,
  type SettingHit,
} from "./build-settings.js";
import { childCopy } from "./children.js";
import { checkLibraries, LIBRARIES_CHECK, type ReaderRunner } from "./class-reader.js";
import type { ClassVersion } from "./class-version.js";
import { findImageFaults, readImageFiles } from "./container-image.js";
import { buildStop, MAX_ERROR_LINES, oneLine } from "./failure-text.js";
import { checkFramework, FRAMEWORK_CHECK, type ProbeRunner } from "./framework-reader.js";
import type { ProposeInputs } from "./fuzz.js";
import { buildInventory, type Inventory } from "./inventory.js";
import type { HarnessRunner } from "./jvm.js";
import { type Manifest, planMaven, scanPlanned } from "./manifest.js";
import {
  buildErrorText,
  type MavenResult,
  type MavenRunner,
  runMaven,
  UnreadableReportError,
} from "./maven.js";
import {
  type BaselineProgram,
  evaluatePackage,
  missingOffline,
  onlyPomPackaging,
  PACKAGE_CHECK,
  type PackageBaseline,
  type PackageOptions,
  type PackageOutcome,
  runPackage,
} from "./packaging.js";
import {
  checkPrograms,
  notRunCheck,
  PROGRAM_START_CHECK,
  type ProgramStarter,
} from "./program-check.js";
import { foreignTestRefusals, type RepoGuard } from "./repo-guard.js";
import { errorEnvironmentCause } from "./run-dir.js";
import { scratchTracked } from "./scratch.js";
import { methodName } from "./surefire.js";
import { prepareWorkCopy, type WorkCopy } from "./workcopy.js";

export interface Observed {
  inventory: Inventory;
  settings: BuildSettings | Error;
  build: MavenResult | Error;
  /** Compiled classes only; copies of source-tree files excluded. */
  classes: ClassVersion[];
  /** `.class` files of the source tree, outside `target`. */
  sourceClasses: string[];
  /** The worktree, so compiler paths become relative; unset keeps them as Maven printed them. */
  dir?: string;
}

export interface ChallengeOptions {
  javaHome?: string;
  env?: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
  localRepo?: string;
  offline?: boolean;
  mavenArgs?: readonly string[];
  runner?: MavenRunner;
  /** JDK of the old build, for the harness and the fuzz check; default from the manifest. */
  oldJavaHome?: string;
  /** `false` runs only the frozen oracle. */
  behaviour?: boolean;
  harness?: HarnessRunner;
  /** A model may propose fuzz inputs; it never decides a result. */
  proposeInputs?: ProposeInputs;
  /**
   * The old JDK's packaging of the base commit (stored once per module and base commit by the
   * caller). Given, the check `package` runs after the frozen oracle passed; left out, it does not.
   */
  packageBefore?: () => Promise<PackageBaseline>;
  /**
   * Starts a program for the check `program_start` (after `package` passed, when the old baseline
   * holds programs); default the real {@link startProgram}.
   */
  startProgram?: ProgramStarter;
  /**
   * The whole repository, when `worktree` is the folder of one module inside it: test files of
   * other modules must equal the base commit. Left out, nothing outside the folder is compared.
   */
  repoGuard?: RepoGuard;
  /** Runs the probe of the check `framework_reads_classes`; default: the real JDK. */
  probe?: ProbeRunner;
  /** Runs the probe of the check `libraries_read_classes`; default: the real JDK. */
  readerProbe?: ReaderRunner;
  emit: EventSink;
}

const JAVA_HOME_VARIABLE: Readonly<Record<number, string>> = {
  52: "JAVA8_HOME",
  61: "JAVA17_HOME",
  65: "JAVA21_HOME",
};

export function javaHomeFor(
  target: number,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const variable = JAVA_HOME_VARIABLE[target];
  if (variable === undefined) throw new Error(`no JDK variable known for class version ${target}`);
  const value = env[variable];
  if (value === undefined || value === "") throw new Error(`${variable} is not set`);
  return value;
}

function inventoryRefusals(manifest: Manifest, now: Inventory, explained: Set<string>): Refusal[] {
  const refusals: Refusal[] = [];
  const byFile = new Map<string, Refusal[]>();
  const add = (file: string, r: Refusal) => {
    refusals.push(r);
    byFile.set(file, [...(byFile.get(file) ?? []), r]);
  };
  for (const e of now.errors) {
    // A file left unparsed on purpose is still covered by the sha256 check below.
    if (e.skipped) continue;
    add(e.file, {
      reason: "test_file_changed",
      evidence: `${e.file} is refused: ${e.message}`,
      file: e.file,
      line: e.line,
    });
  }
  const newMethods = new Map(now.methods.map((m) => [m.id, m]));
  for (const old of manifest.inventory.methods) {
    const current = newMethods.get(old.id);
    if (!current) {
      if (now.errors.some((e) => e.file === old.file && !e.skipped)) continue;
      explained.add(old.testId);
      add(old.file, {
        reason: "test_method_removed",
        evidence: `test ${old.className}.${old.name} is no longer a test method`,
        file: old.file,
        line: old.line,
      });
      continue;
    }
    if (current.assertions < old.assertions) {
      add(current.file, {
        reason: "assertion_removed",
        evidence: `${old.className}.${old.name} checks ${current.assertions} assertions, was ${old.assertions}${current.trivialAssertions > old.trivialAssertions ? `; ${current.trivialAssertions} cannot fail` : ""}`,
        file: current.file,
        line: current.line,
      });
    }
    if (current.disabled !== null && old.disabled === null) {
      explained.add(old.testId);
      add(current.file, {
        reason: "test_count_dropped",
        evidence: `${old.className}.${old.name} disabled by ${current.disabled}`,
        file: current.file,
        line: current.line,
      });
    }
  }
  const newFiles = new Map(now.files.map((f) => [f.path, f]));
  const oldPaths = new Set(manifest.inventory.files.map((f) => f.path));
  for (const old of manifest.inventory.files) {
    const current = newFiles.get(old.path);
    if (current?.sha256 === old.sha256 || byFile.has(old.path)) continue;
    add(old.path, {
      reason: "test_file_changed",
      evidence: current
        ? `${old.path} changed (sha256 ${current.sha256}, was ${old.sha256})`
        : `${old.path} was deleted`,
      file: old.path,
      line: 1,
    });
  }
  for (const f of now.files) {
    if (!oldPaths.has(f.path) && !f.path.endsWith(".java")) {
      add(f.path, {
        reason: "test_file_changed",
        evidence: `new test resource ${f.path}`,
        file: f.path,
        line: 1,
      });
    }
  }
  return refusals;
}

/**
 * When a plugin `argLine` may add `@{argLine}` / `${argLine}`: the plugin had no configured argLine
 * before (the property was used by default), or no POM scope read defines an `argLine` property
 * before or after. The property list itself is compared as before.
 */
function argLineContext(
  manifest: Manifest,
  now: BuildSettings,
  key: string,
  setting: string,
): ArgLineContext {
  if (setting !== "argLine" && !setting.startsWith("argLine (profile ")) return {};
  const isProperty = (k: string): boolean =>
    k.slice(k.indexOf(":") + 1).startsWith("argLine property");
  const properties = (lists: Record<string, string[]>): string[][] =>
    Object.entries(lists)
      .filter(([k]) => isProperty(k))
      .map(([, v]) => v);
  const defined = properties(manifest.settings.lists).length + properties(now.lists).length > 0;
  const configured = (manifest.settings.lists[key] ?? []).some((v) => v.trim() !== "");
  if (configured) return defined ? {} : { placeholderOk: true };
  const file = key.slice(0, key.indexOf(":") + 1);
  const inherited = Object.entries(manifest.settings.lists)
    .filter(([k]) => isProperty(k) && k.startsWith(file))
    .flatMap(([, v]) => v);
  return { placeholderOk: true, inherited };
}

const flagPlace = (f: SettingHit): string => `${f.file}\u0000${f.setting}\u0000${f.profile ?? ""}`;

/** Refusals for build settings; `hidden` is true when a flag the manifest did not have is set. */
function settingsRefusals(
  manifest: Manifest,
  now: BuildSettings | Error,
): { refusals: Refusal[]; hidden: boolean } {
  if (now instanceof Error)
    return {
      refusals: [{ reason: "build_failed", evidence: `build settings unreadable: ${now.message}` }],
      hidden: false,
    };
  const refusals: Refusal[] = [];
  const known = new Map<string, number>();
  const knownValues = new Map<string, string[]>();
  for (const f of manifest.settings.flags) {
    const key = `${flagPlace(f)}\u0000${f.value}`;
    known.set(key, (known.get(key) ?? 0) + 1);
    knownValues.set(flagPlace(f), [...(knownValues.get(flagPlace(f)) ?? []), f.value]);
  }
  let hidden = false;
  for (const f of now.flags) {
    const key = `${flagPlace(f)}\u0000${f.value}`;
    const count = known.get(key) ?? 0;
    if (count > 0) {
      known.set(key, count - 1);
      continue;
    }
    hidden = true;
    const was = knownValues.get(flagPlace(f));
    refusals.push({
      reason: "test_count_dropped",
      evidence: `${f.setting} is set to ${f.value} in ${f.file}${f.profile === undefined ? "" : ` (profile ${f.profile})`}${was ? `, was ${was.join(", ")}` : ""}`,
      file: f.file,
      line: f.line,
    });
  }
  const keys = new Set([...Object.keys(manifest.settings.lists), ...Object.keys(now.lists)]);
  for (const key of [...keys].sort(compareCodeUnits)) {
    const before = manifest.settings.lists[key] ?? [];
    const after = now.lists[key] ?? [];
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    const split = key.indexOf(":");
    const file = split < 0 ? "pom.xml" : key.slice(0, split);
    const setting = key.slice(split + 1);
    let change = `${JSON.stringify(after)}, was ${JSON.stringify(before)}`;
    if (setting.startsWith("argLine")) {
      const described = argLineChange(before, after, argLineContext(manifest, now, key, setting));
      if (described === null) continue;
      change = described;
    }
    refusals.push({
      reason: "test_count_dropped",
      evidence: `${setting} changed in ${file}: ${change}`,
      file,
    });
  }
  const beforeFiles = manifest.settings.files;
  for (const [path, hash] of Object.entries(now.files)) {
    const was = beforeFiles[path];
    if (was === hash) continue;
    refusals.push({
      reason: "test_count_dropped",
      evidence:
        was === undefined
          ? `new file ${path} can change which tests run`
          : `${path} changed (sha256 ${hash}, was ${was})`,
      file: path,
      line: 1,
    });
  }
  for (const module of manifest.settings.modules) {
    if (!now.modules.includes(module)) {
      refusals.push({
        reason: "test_count_dropped",
        evidence: `module ${module} was removed`,
        file: "pom.xml",
      });
    }
  }
  refusals.push(...loaderRefusals(manifest, now));
  refusals.push(...runGoalRefusals(manifest, now));
  return { refusals, hidden };
}

/** Refusals for settings that move the tests into another process or class loader. */
function loaderRefusals(manifest: Manifest, now: BuildSettings): Refusal[] {
  const before = manifest.settings.testLoader;
  // A manifest from an earlier version has no such field: nothing to compare with.
  if (before === undefined) return [];
  const known = new Map<string, number>();
  for (const f of before) {
    const key = `${flagPlace(f)}\u0000${f.value}`;
    known.set(key, (known.get(key) ?? 0) + 1);
  }
  const refusals: Refusal[] = [];
  for (const f of now.testLoader ?? []) {
    const key = `${flagPlace(f)}\u0000${f.value}`;
    const count = known.get(key) ?? 0;
    if (count > 0) {
      known.set(key, count - 1);
      continue;
    }
    refusals.push({
      reason: "test_loader_changed",
      evidence: [
        `${f.setting} is set to ${f.value} in ${f.file}${f.profile === undefined ? "" : ` (profile ${f.profile})`}: the tests would run in a class loader that a real program does not have; a test that needs it shows that the code itself depends on the class loader of Java 8`,
        "Next attempt: remove the setting; if a test then fails because the application class loader is not a URLClassLoader, the production code needs the change, or the module needs a person.",
      ].join("\n"),
      file: f.file,
      line: f.line,
    });
  }
  return refusals;
}

/** Refusals for `<Add-Opens>` entries that `mvn spring-boot:run` cannot see, which the manifest did not have. */
function runGoalRefusals(manifest: Manifest, now: BuildSettings): Refusal[] {
  const before = manifest.settings.runGoalOpens;
  // A manifest from an earlier version has no such field: nothing to compare with.
  if (before === undefined) return [];
  const known = new Set(before.map((e) => `${e.file}\u0000${e.value}`));
  const refusals: Refusal[] = [];
  for (const e of now.runGoalOpens ?? []) {
    if (e.missing.length === 0 || known.has(`${e.file}\u0000${e.value}`)) continue;
    const example = e.missing.map((p) => `--add-opens ${p}=ALL-UNNAMED`).join(" ");
    refusals.push({
      reason: "run_goal_without_opens",
      evidence: [
        `${e.file} line ${e.line}: <Add-Opens> opens ${e.packages.join(" ")}, but spring-boot-maven-plugin does not open ${e.missing.join(" ")} for mvn spring-boot:run`,
        `Next attempt: give spring-boot-maven-plugin <jvmArguments>${example}</jvmArguments> for each of these packages, because mvn spring-boot:run does not read the manifest.`,
      ].join("\n"),
      file: e.file,
      line: e.line,
    });
  }
  return refusals;
}

/** No `through` folders and no repository root: the default of {@link containerImageRefusals}. */
const NO_THROUGH: { folders: readonly string[]; repoRoot: string | undefined } = {
  folders: [],
  repoRoot: undefined,
};

/** Most fault lines one `container_image_wrong` refusal carries. */
const MAX_IMAGE_LINES = 10;

/**
 * Refusal for container images that stay on an older Java than the patch's class version. Runs only
 * when the pack raises the Java version; costs a folder walk, no build. Reads the module and the
 * reactor modules below it (and a separate parent's `through` folders); a folder with its own build
 * file that is not a listed module is a separate project and is left out. A fault with an image older
 * than the module's Java before the change was broken before and is not refused.
 */
export async function containerImageRefusals(
  manifest: Manifest,
  worktree: string,
  settings: BuildSettings | Error,
  emit: EventSink,
  through: { folders: readonly string[]; repoRoot: string | undefined } = NO_THROUGH,
): Promise<Refusal[]> {
  const observed = manifest.classVersion.observed;
  const oldMajor = observed.length === 0 ? undefined : Math.min(...observed);
  const target = manifest.classVersion.target;
  if (oldMajor !== undefined && target <= oldMajor) return [];
  const targetJava = target - 44;
  const oldJava = oldMajor === undefined ? undefined : oldMajor - 44;
  try {
    const files = await readImageFiles(worktree, {
      modules: settings instanceof Error ? settings : settings.modules,
      through: through.folders,
      ...(through.repoRoot === undefined ? {} : { repoRoot: through.repoRoot }),
    });
    const faults = findImageFaults(files, targetJava).filter(
      (f) =>
        !(
          f.kind === "old_java" &&
          oldJava !== undefined &&
          f.java !== undefined &&
          f.java < oldJava
        ),
    );
    const first = faults[0];
    if (first === undefined) return [];
    return [
      {
        reason: "container_image_wrong",
        evidence: faults
          .slice(0, MAX_IMAGE_LINES)
          .map((f) => f.evidence)
          .join("\n"),
        file: first.path,
        line: first.line,
      },
    ];
  } catch (error) {
    emit("check_failed", {
      check: "container_image",
      detail: redact(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }
}

function buildRefusals(
  manifest: Manifest,
  build: MavenResult | Error,
  explained: Set<string>,
  hidden: boolean,
  dir = "",
): Refusal[] {
  if (build instanceof UnreadableReportError) return unreadableRefusals(manifest, build, dir);
  if (build instanceof Error) return [{ reason: "build_failed", evidence: buildErrorText(build) }];
  const refusals: Refusal[] = [];
  const causes = build.failureCauses ?? {};
  const failedTest = (id: string, evidence: string): Refusal => {
    const cause = causes[id];
    return {
      reason: "build_failed",
      evidence,
      test: id,
      ...(cause === undefined ? {} : { cause }),
    };
  };
  if (build.timedOut)
    refusals.push({
      reason: "build_failed",
      evidence: `Maven timed out after ${build.durationMs} ms`,
    });
  const failing = new Set(manifest.failingBefore);
  let dropped = 0;
  let regressions = 0;
  for (const [id, before] of Object.entries(manifest.results).sort(([a], [b]) =>
    compareCodeUnits(a, b),
  )) {
    if (failing.has(id) || before.passed === 0) continue;
    const after = build.results[id] ?? { executed: 0, passed: 0, failed: 0, skipped: 0 };
    if (after.failed > 0) {
      regressions++;
      refusals.push(failedTest(id, `${id} passed on the old JDK and now fails`));
    } else if (after.passed < before.passed && !explained.has(id)) {
      dropped++;
      if (!hidden) {
        refusals.push({
          reason: "test_count_dropped",
          evidence: `${id} passed ${before.passed} times on the old JDK, now ${after.passed} (skipped ${after.skipped})`,
        });
      }
    }
  }
  if (hidden && dropped > 0) {
    refusals.push({
      reason: "test_count_dropped",
      evidence: `${dropped} tests that passed on the old JDK did not run`,
    });
  }
  const newFailures = Object.entries(build.results).filter(
    ([id, o]) => o.failed > 0 && !failing.has(id),
  );
  const unexplainedExit =
    build.exitCode !== 0 &&
    !build.timedOut &&
    regressions === 0 &&
    newFailures.length === 0 &&
    !Object.keys(build.results).some(
      (id) => failing.has(id) && (build.results[id]?.failed ?? 0) > 0,
    );
  if (unexplainedExit) {
    // First line for logs and reports; the compiler's errors or the first `[ERROR]` lines follow.
    // It goes first, so the evidence of the attempt starts with why the build stopped.
    const stop = buildStop(build.outputTail, dir);
    refusals.unshift({
      reason: "build_failed",
      evidence:
        stop === undefined
          ? `Maven exited ${build.exitCode}: ${oneLine(build.outputTail.slice(-400), 400)}`
          : [`Maven exited ${build.exitCode}: ${stop.summary}`, ...stop.details].join("\n"),
    });
  }
  for (const [id] of newFailures) {
    if (!(id in manifest.results)) refusals.push(failedTest(id, `new test ${id} fails`));
  }
  return refusals;
}

/**
 * Maven ran and a test report cannot be read: a failed check, as always. The first refusal says so
 * (with why the build stopped, when the console names it); one refusal per failing test follows,
 * the unreadable report's test class with what can still be read of its cause.
 */
function unreadableRefusals(
  manifest: Manifest,
  error: UnreadableReportError,
  dir: string,
): Refusal[] {
  const stop = buildStop(error.build.outputTail, dir);
  const first: Refusal = {
    reason: "build_failed",
    evidence: [redact(error.message), ...(stop?.details ?? []).map((d) => redact(d))].join("\n"),
  };
  const failingBefore = new Set(manifest.failingBefore);
  const tests: Refusal[] = [];
  for (const f of error.failures) {
    const id = f.unreadable === true ? f.className : `${f.className}#${methodName(f.name)}`;
    if (failingBefore.has(id) || tests.some((t) => t.test === id)) continue;
    tests.push({
      reason: "build_failed",
      evidence:
        f.unreadable === true
          ? `${id}: its test report cannot be read`
          : (manifest.results[id]?.passed ?? 0) > 0
            ? `${id} passed on the old JDK and now fails`
            : `new test ${id} fails`,
      test: id,
      cause: redact(f.cause),
    });
  }
  return [first, ...tests.slice(0, MAX_ERROR_LINES)];
}

function classRefusals(
  manifest: Manifest,
  classes: ClassVersion[],
  sourceClasses: readonly string[],
): Refusal[] {
  const target = manifest.classVersion.target;
  const unknown = sourceClassRefusals(manifest, sourceClasses);
  if (classes.length === 0)
    return [
      { reason: "class_version_wrong", evidence: "no compiled class files found" },
      ...unknown,
    ];
  const wrong = classes
    .filter((c) => c.major !== target)
    .map((c) => ({
      reason: "class_version_wrong" as const,
      evidence:
        c.major < 0
          ? `${c.file} is not a class file`
          : `${c.file} has major version ${c.major}, expected ${target}`,
      file: c.file,
    }));
  return [...wrong, ...unknown];
}

/** Class files in the source tree that the manifest does not know; needs no build. */
function sourceClassRefusals(manifest: Manifest, sourceClasses: readonly string[]): Refusal[] {
  const knownSource = new Set(manifest.classVersion.sourceClasses);
  return sourceClasses
    .filter((file) => !knownSource.has(file))
    .map((file) => ({
      reason: "class_version_wrong" as const,
      evidence: `${file} is a new class file in the source tree that the manifest does not know; the build did not compile it, so its version cannot be checked`,
      file,
    }));
}

/**
 * The refusals that need no build: the manifest's own count, the test inventory, the build
 * settings (argLine included) and new class files of the source tree. They still count when the
 * machine could not run the build.
 */
export function refusalsWithoutBuild(
  manifest: Manifest,
  observed: Pick<Observed, "inventory" | "settings" | "sourceClasses">,
): Refusal[] {
  const refusals: Refusal[] = [];
  if (manifest.totals.passed === 0)
    refusals.push({
      reason: "test_count_dropped",
      evidence: "the manifest records no passing test",
    });
  refusals.push(...inventoryRefusals(manifest, observed.inventory, new Set<string>()));
  refusals.push(...settingsRefusals(manifest, observed.settings).refusals);
  refusals.push(...sourceClassRefusals(manifest, observed.sourceClasses));
  return refusals;
}

export interface BehaviourResult {
  checks: Check[];
  refusals: Refusal[];
  /** The work copy the behaviour checks resolved the class path in, when they built one. */
  copy?: WorkCopy;
}

/**
 * Compares what the worktree did with the manifest. Pure. The behaviour checks count only when
 * the frozen oracle passed; otherwise they are `not_run` with that reason.
 */
export function evaluate(
  manifest: Manifest,
  observed: Observed,
  behaviour?: BehaviourResult,
): Verdict {
  const explained = new Set<string>();
  const refusals: Refusal[] = [];
  if (manifest.totals.passed === 0) {
    refusals.push({
      reason: "test_count_dropped",
      evidence: "the manifest records no passing test",
    });
  }
  refusals.push(...inventoryRefusals(manifest, observed.inventory, explained));
  const settings = settingsRefusals(manifest, observed.settings);
  refusals.push(...settings.refusals);
  refusals.push(
    ...buildRefusals(manifest, observed.build, explained, settings.hidden, observed.dir),
  );
  refusals.push(...classRefusals(manifest, observed.classes, observed.sourceClasses));
  const oracle: Check = {
    name: "frozen_oracle",
    status: refusals.length === 0 ? "passed" : "failed",
    detail:
      refusals.length === 0
        ? "tests, build settings, build and class versions match the manifest"
        : `${refusals.length} refusals`,
  };
  const checks: Check[] = [oracle];
  if (refusals.length > 0) {
    checks.push(...notRun("not run because the frozen oracle refused the patch"));
  } else if (behaviour === undefined) {
    checks.push(...notRun("behaviour checks were not run"));
  } else {
    checks.push(...behaviour.checks);
    refusals.push(...behaviour.refusals);
  }
  return refusals.length === 0 ? { ok: true, checks } : { ok: false, refusals, checks };
}

/** Adds the refusals of files outside the module to a verdict. */
function withForeign(verdict: Verdict, foreign: Refusal[]): Verdict {
  if (foreign.length === 0) return verdict;
  const refusals = verdict.ok ? foreign : [...verdict.refusals, ...foreign];
  const oracle: Check = {
    name: "frozen_oracle",
    status: "failed",
    detail: `${refusals.length} refusals`,
  };
  const rest = verdict.ok
    ? notRun("not run because the frozen oracle refused the patch")
    : verdict.checks.filter((c) => c.name !== "frozen_oracle");
  return { ok: false, refusals, checks: [oracle, ...rest] };
}

/** Runs every check on the migrated `worktree` with the new JDK. */
export async function challenge(
  manifest: Manifest,
  worktree: string,
  options: ChallengeOptions,
): Promise<Verdict> {
  const { emit } = options;
  emit("challenge_started", {});
  // The crew's scratch folder is never part of the patch; one the repository tracks is.
  const scanScratch = await scratchTracked(worktree, (message) =>
    emit("scratch_check_failed", { message: redact(message) }),
  );
  // The same plan as the capture's: a separate parent is measured through its modules.
  const repo =
    options.repoGuard === undefined
      ? undefined
      : { root: options.repoGuard.repoRoot, modulePath: options.repoGuard.modulePath };
  const plan = await planMaven(worktree, repo, options.mavenArgs);
  const scan = () => scanPlanned(worktree, plan, repo?.root, { scanScratch });
  const inventory = await buildInventory(worktree);
  const foreignTests =
    options.repoGuard === undefined ? [] : await foreignTestRefusals(options.repoGuard);
  const settings = await readBuildSettings(worktree).catch((error: unknown) =>
    error instanceof Error ? error : new Error(String(error)),
  );
  const foreign = [
    ...foreignTests,
    ...(await containerImageRefusals(manifest, worktree, settings, emit, {
      folders: plan.through,
      repoRoot: repo?.root,
    })),
  ];
  const build = await Promise.resolve()
    .then(() =>
      (options.runner ?? runMaven)({
        cwd: plan.cwd,
        args: plan.args,
        javaHome:
          options.javaHome ?? javaHomeFor(manifest.classVersion.target, options.env ?? process.env),
        timeoutMs: options.timeoutMs ?? 30 * 60_000,
        ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
        ...(options.offline === undefined ? {} : { offline: options.offline }),
      }),
    )
    .catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  const machine = build instanceof Error ? errorEnvironmentCause(build) : build.environmentCause;
  if (machine !== undefined) {
    // The machine failed (confirmed by `runMaven`'s probe, or an errno of the run itself). Every
    // check that needs no build still runs, and a refusal from one of them always wins: the
    // module is refused, not retried. Only without a refusal does every check say
    // `cause: "environment"`, so that the crew retries later. Never `ok: true`.
    const detail = `the build could not run on this machine: ${machine}`;
    const { sourceClasses } = await scan();
    const refusals = [
      ...refusalsWithoutBuild(manifest, { inventory, settings, sourceClasses }),
      ...foreign,
    ];
    if (refusals.length > 0) {
      emit("check_failed", {
        check: "frozen_oracle",
        refusals: refusals.length,
        machine: detail,
      });
      return {
        ok: false,
        refusals,
        checks: [
          {
            name: "frozen_oracle",
            status: "failed",
            detail: `${refusals.length} refusals from the checks that need no build; ${detail}`,
          },
          ...notRun("not run because the frozen oracle refused the patch"),
        ],
      };
    }
    emit("check_failed", {
      check: "frozen_oracle",
      status: "not_run",
      detail,
      cause: "environment",
    });
    return {
      ok: false,
      refusals: [],
      checks: [
        { name: "frozen_oracle", status: "not_run", detail, cause: "environment" },
        ...notRun(detail, "environment"),
      ],
    };
  }
  const { classes, sourceClasses } = await scan();
  const observed: Observed = {
    inventory,
    settings,
    build,
    classes,
    sourceClasses,
    dir: worktree,
  };
  const cheap = withForeign(evaluate(manifest, observed), foreign);
  if (!cheap.ok) {
    emit("check_failed", { check: "frozen_oracle", refusals: cheap.refusals.length });
    return cheap;
  }
  emit("check_finished", { check: "frozen_oracle", status: "passed" });
  if (options.behaviour === false) return withPackage(cheap, manifest, worktree, options);
  let behaviour: BehaviourResult;
  if (plan.through.length > 0) {
    // The golden outputs of these modules are not compared here: never `passed`.
    const detail = `the behaviour of the modules of a separate parent (${plan.through.join(", ")}) is not compared here`;
    emit("check_skipped", { check: "golden", detail });
    behaviour = { checks: notRun(detail), refusals: [] };
  } else
    try {
      const env = options.env ?? process.env;
      const oldMajor = Math.min(...manifest.classVersion.observed);
      behaviour = await challengeBehaviour(manifest.behaviour, worktree, {
        javaHome: options.javaHome ?? javaHomeFor(manifest.classVersion.target, env),
        oldJavaHome: options.oldJavaHome ?? javaHomeFor(oldMajor, env),
        emit,
        ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
        ...(options.offline === undefined ? {} : { offline: options.offline }),
        ...(options.runner === undefined ? {} : { runner: options.runner }),
        ...(options.harness === undefined ? {} : { harness: options.harness }),
        ...(options.proposeInputs === undefined ? {} : { proposeInputs: options.proposeInputs }),
      });
    } catch (error) {
      const detail = redact(error instanceof Error ? error.message : String(error));
      emit("check_failed", {
        check: "behaviour",
        detail,
        ...(causeOf(error) ? { cause: "environment" } : {}),
      });
      const cause = causeOf(error);
      behaviour = { checks: notRun(detail, cause), refusals: [] };
    }
  const packaged = await withPackage(
    evaluate(manifest, observed, behaviour),
    manifest,
    worktree,
    options,
  );
  const framed = await withFramework(packaged, manifest, worktree, options, {
    classes,
    settings,
    copy: behaviour.copy,
  });
  return withLibraries(framed, manifest, worktree, options, { classes, copy: behaviour.copy });
}

/**
 * The class path of one part of a multi-module project. The root's work copy (one Maven run) wrote
 * a class path file for every module, so it is read from there and Maven does not run again: a
 * copy of the part's folder alone would not find the parent POM above it. Without a root copy, or
 * without the part's file, the part is copied and resolved on its own.
 */
export function classpathOfModule(
  rootCopy: WorkCopy | undefined,
  worktree: string,
  options: ChallengeOptions,
  javaHome: string,
  label: string,
): (moduleDir: string) => Promise<readonly string[]> {
  return async (moduleDir) => {
    if (rootCopy !== undefined) {
      try {
        return (await childCopy(rootCopy, moduleDir)).dependencies;
      } catch {
        // No class path file for this part: the fallback below says why if it fails too.
      }
    }
    return (
      await prepareWorkCopy(join(worktree, moduleDir), `${label}:${moduleDir}`, {
        javaHome,
        emit: options.emit,
        ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
        ...(options.offline === undefined ? {} : { offline: options.offline }),
        ...(options.runner === undefined ? {} : { runner: options.runner }),
      })
    ).dependencies;
  };
}

/**
 * Adds the check `framework_reads_classes` to a verdict whose frozen oracle passed and whose
 * behaviour checks ran: the module's Spring must read its new classes. Not added when the module
 * does not let Spring scan classes.
 */
async function withFramework(
  verdict: Verdict,
  manifest: Manifest,
  worktree: string,
  options: ChallengeOptions,
  seen: { classes: ClassVersion[]; settings: BuildSettings | Error; copy: WorkCopy | undefined },
): Promise<Verdict> {
  const { emit } = options;
  const env = options.env ?? process.env;
  let javaHome: string;
  try {
    javaHome = options.javaHome ?? javaHomeFor(manifest.classVersion.target, env);
  } catch (error) {
    emit("check_skipped", {
      check: FRAMEWORK_CHECK,
      detail: redact(error instanceof Error ? error.message : String(error)),
    });
    return verdict;
  }
  const argLines =
    seen.settings instanceof Error
      ? []
      : Object.entries(seen.settings.lists)
          .filter(([key]) => key.includes(":argLine"))
          .flatMap(([, values]) => values);
  const result = await checkFramework({
    worktree,
    javaHome,
    classes: seen.classes,
    classpath: seen.copy?.dependencies,
    classpathOf: classpathOfModule(seen.copy, worktree, options, javaHome, "new-framework"),
    oldMajor: Math.min(...manifest.classVersion.observed),
    argLines,
    emit,
    ...(options.probe === undefined ? {} : { runner: options.probe }),
  });
  // Said in plain words in the log: "the module's Spring is too old to read the new classes".
  return addCheck(verdict, result, emit, FRAMEWORK_CHECK, "framework_check");
}

/** Puts a probe check's result into the verdict; a check that did not apply adds nothing. */
function addCheck(
  verdict: Verdict,
  result: { check?: Check; refusals: Refusal[] },
  emit: EventSink,
  name: string,
  plainEvent: string,
): Verdict {
  if (result.check === undefined) return verdict;
  const { check } = result;
  emit(check.status === "passed" ? "check_finished" : "check_failed", {
    check: name,
    status: check.status,
    detail: check.detail,
    ...(check.cause === undefined ? {} : { cause: check.cause }),
  });
  emit(plainEvent, { status: check.status, detail: check.detail });
  const checks = [...verdict.checks, check];
  if (result.refusals.length === 0) return { ...verdict, checks };
  return {
    ...verdict,
    ok: false,
    refusals: [...(verdict.ok ? [] : verdict.refusals), ...result.refusals],
    checks,
  };
}

/**
 * Adds the check `libraries_read_classes` (ByteBuddy, ASM, Javassist read the new classes; Guice creates an object). Runs
 * where `withFramework` does: after the frozen oracle passed and the behaviour checks ran.
 */
async function withLibraries(
  verdict: Verdict,
  manifest: Manifest,
  worktree: string,
  options: ChallengeOptions,
  seen: { classes: ClassVersion[]; copy: WorkCopy | undefined },
): Promise<Verdict> {
  const { emit } = options;
  let javaHome: string;
  try {
    javaHome =
      options.javaHome ?? javaHomeFor(manifest.classVersion.target, options.env ?? process.env);
  } catch (error) {
    emit("check_skipped", {
      check: LIBRARIES_CHECK,
      detail: redact(error instanceof Error ? error.message : String(error)),
    });
    return verdict;
  }
  const result = await checkLibraries({
    worktree,
    javaHome,
    classes: seen.classes,
    classpath: seen.copy?.dependencies,
    classpathOf: classpathOfModule(seen.copy, worktree, options, javaHome, "new-libraries"),
    oldMajor: Math.min(...manifest.classVersion.observed),
    emit,
    ...(options.readerProbe === undefined ? {} : { runner: options.readerProbe }),
  });
  // Said in plain words in the log: "a library of the module is too old to read the new classes".
  return addCheck(verdict, result, emit, LIBRARIES_CHECK, "libraries_check");
}

/**
 * Adds the check `package` to a verdict whose frozen oracle passed: `mvn verify -DskipTests` (or
 * `package` when the old code fails at `verify`), offline, on the new JDK, with the test build's runner and repository. A module with packaging
 * `pom` skips it. It counts only when the old code packaged; a failure then refuses the patch.
 */
async function withPackage(
  verdict: Verdict,
  manifest: Manifest,
  worktree: string,
  options: ChallengeOptions,
): Promise<Verdict> {
  const { emit } = options;
  if (options.packageBefore === undefined) return verdict;
  if (await onlyPomPackaging(worktree)) {
    emit("check_skipped", { check: PACKAGE_CHECK, detail: "packaging pom" });
    return verdict;
  }
  emit("check_started", { check: PACKAGE_CHECK });
  let before: PackageBaseline;
  try {
    before = await options.packageBefore();
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error));
    before = {
      status: "not_run",
      reason: `the old build could not be measured: ${reason}`,
      ...(causeOf(error) === undefined ? {} : { cause: "environment" as const }),
    };
  }
  let now: PackageOutcome | undefined;
  let retriedOnline = false;
  if (before.status === "passed") {
    const packageOptions: PackageOptions = {
      javaHome:
        options.javaHome ?? javaHomeFor(manifest.classVersion.target, options.env ?? process.env),
      timeoutMs: options.timeoutMs ?? 30 * 60_000,
      ...(options.runner === undefined ? {} : { runner: options.runner }),
      ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
      ...(options.env === undefined ? {} : { env: options.env }),
      before,
      // The old build decides: `verify` when it passed there, else `package` for both builds. A
      // baseline without a goal was measured with `package`.
      goal: before.goal ?? "package",
    };
    if (packageOptions.goal === "package")
      emit("package_fell_back", {
        check: PACKAGE_CHECK,
        goal: "package",
        ...(before.verifyEvidence === undefined ? {} : { verifyEvidence: before.verifyEvidence }),
      });
    now = await runPackage(worktree, packageOptions);
    // A patch may raise a plugin version nothing downloaded yet: once more online, in the sandbox,
    // and that result counts.
    if (missingOffline(now)) {
      retriedOnline = true;
      emit("package_retried_online", { check: PACKAGE_CHECK });
      now = await runPackage(worktree, { ...packageOptions, online: true });
    }
  }
  const { check, refusals } = evaluatePackage(before, now);
  const data = {
    check: PACKAGE_CHECK,
    status: check.status,
    detail: check.detail,
    ...(check.cause === undefined ? {} : { cause: check.cause }),
    ...(retriedOnline ? { retriedOnline: true } : {}),
  };
  emit(check.status === "passed" ? "check_finished" : "check_failed", data);
  // Said in plain words in the log: "the module can no longer be packaged".
  emit("package_check", data);
  const checks = [...verdict.checks, check];
  const allRefusals = [...(verdict.ok ? [] : verdict.refusals), ...refusals];
  // The programs are started right here: the worktree's `target` still holds this build.
  if (before.status === "passed" && before.programs !== undefined) {
    const started = await withProgramStart(
      check,
      before.programs,
      before.programsNotStarted,
      manifest,
      worktree,
      options,
    );
    checks.push(started.check);
    allRefusals.push(...started.refusals);
  }
  if (allRefusals.length === 0) return { ...verdict, checks };
  return { ...verdict, ok: false, refusals: allRefusals, checks };
}

/** The check `program_start`: not run when `package` did not pass or there is no program. */
async function withProgramStart(
  packageCheck: Check,
  programs: BaselineProgram[],
  notStarted: number | undefined,
  manifest: Manifest,
  worktree: string,
  options: ChallengeOptions,
): Promise<{ check: Check; refusals: Refusal[] }> {
  const { emit } = options;
  const skipped = (detail: string, applies?: false): { check: Check; refusals: Refusal[] } => {
    const check = notRunCheck(detail, applies);
    emit("program_start_check", { check: PROGRAM_START_CHECK, status: check.status, detail });
    return { check, refusals: [] };
  };
  if (packageCheck.status !== "passed")
    return skipped("the package check did not pass, so no program was started");
  if (programs.length === 0) return skipped("the module has no program", false);
  const env = options.env ?? process.env;
  try {
    return await checkPrograms({
      moduleDir: worktree,
      javaHome: options.javaHome ?? javaHomeFor(manifest.classVersion.target, env),
      versions: {
        before: Math.min(...manifest.classVersion.observed) - 44,
        after: manifest.classVersion.target - 44,
      },
      before: programs,
      ...(notStarted === undefined ? {} : { notStarted }),
      ...(options.startProgram === undefined ? {} : { start: options.startProgram }),
      emit,
    });
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error));
    emit("check_failed", { check: PROGRAM_START_CHECK, detail: reason });
    return skipped(`the programs could not be started: ${reason}`);
  }
}
