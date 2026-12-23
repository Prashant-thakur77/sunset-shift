/**
 * Parts of the real wiring that the Gatekeeper and the Characterizer need: the release gate over a
 * Tirion worker patch, the Challenger step of the head commit (default or `test-migration` mode) and
 * the test-keeper's pull request gateway. Each takes its collaborators as arguments so a test can
 * pass fakes; `wiring.ts` passes the real ones. Every path emits an event through `emit`.
 */
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type BaselineProgram,
  type ChallengeOptions,
  challenge as challengeModule,
  challengeTestMigration,
  collectReports,
  type Manifest,
  type MavenRunner,
  type MigrationSnapshot,
  measureBaselinePrograms,
  measurePackageBaseline,
  type PackageBaseline,
  type PackageOptions,
  type PackageOutcome,
  type ProgramStarter,
  readSurefireReports,
  resolveModuleDir,
  runPackage,
  snapshotForMigration,
  type TestMigrationOptions,
} from "@sunset-shift/challenger";
import {
  type CommandRunner,
  compareCodeUnits,
  type EnvSource,
  type JsonObject,
  moduleSlug,
  redact,
  runCommand,
  SYSTEM_PROGRAM_PATH,
  sunsetPath,
  systemProgram,
  type Verdict,
} from "@sunset-shift/core";
import {
  type GateCheck,
  type GateContext,
  type GithubClient,
  type GitRunner,
  markerComment,
  type ReleaseGateInput,
  type ReleaseGateResult,
  releaseGate,
} from "@sunset-shift/tools";
import type { PullRequestGateway } from "./agents/characterizer.js";
import { sandboxedRunner } from "./release-sandbox.js";

export type Emit = (kind: string, data?: JsonObject) => void;

/**
 * Time limit of the module's Maven test run in the release gate. It is the limit the Challenger
 * gives its own Maven run (`challenge()` default, 30 minutes): a first run with an empty local
 * repository downloads plugins and a large module's tests take minutes.
 */
export const RELEASE_CHECK_TIMEOUT_MS = 30 * 60_000;

export interface ReleaseChecksOptions {
  /** The module's worktree. */
  dir: string;
  /** Folder of the module from the repository root (`.` for the root); the check runs there. */
  modulePath: string;
  /** The target JDK, as the Challenger uses it. */
  javaHome: string;
  env: EnvSource;
  /** Same meaning as the Challenger's `offline`; left out it is online, like the Challenger. */
  offline?: boolean;
  timeoutMs?: number;
  /**
   * Adds `-Dmaven.test.failure.ignore=true` before `test`, so every module is tested and only a
   * compile error or a broken plugin fails the exit code. Used with {@link knownFailureRunner}.
   */
  ignoreTestFailures?: boolean;
}

/**
 * The module's own build and tests on the target JDK, as one check: a program and an argument
 * array, never a shell string. `env` sets `JAVA_HOME`, `PATH` and a `HOME` below SUNSET_HOME, since
 * the gate runs the check with a replaced environment. The local repository is the Challenger's
 * (`<SUNSET_HOME>/m2`). `-Drat.skip=true` is added as `runMaven` does. The command's program is `env`;
 * `workerReleaseGate` runs it in the build sandbox (`sandboxedRunner`) unless a runner is given.
 */
export function releaseChecks(options: ReleaseChecksOptions): GateCheck[] {
  const home = sunsetPath(["release-gate-home"], options.env);
  mkdirSync(home, { recursive: true });
  const path = `${join(options.javaHome, "bin")}:${options.env.PATH ?? SYSTEM_PROGRAM_PATH}`;
  return [
    {
      id: "maven-test",
      command: [
        systemProgram("env"),
        `JAVA_HOME=${options.javaHome}`,
        `PATH=${path}`,
        `HOME=${home}`,
        "mvn",
        "-B",
        "--no-transfer-progress",
        // A file the crew's setup put into the repository is not a licence fault of the module.
        "-Drat.skip=true",
        ...(options.offline === true ? ["-o"] : []),
        `-Dmaven.repo.local=${sunsetPath(["m2"], options.env)}`,
        ...(options.ignoreTestFailures === true ? ["-Dmaven.test.failure.ignore=true"] : []),
        "test",
      ],
      // Only the check runs in the module's folder; the patch and diff belong to the worktree.
      cwd: resolveModuleDir(options.dir, options.modulePath),
      timeoutMs: options.timeoutMs ?? RELEASE_CHECK_TIMEOUT_MS,
    },
  ];
}

export interface WorkerReleaseGateOptions extends ReleaseChecksOptions {
  epoch: string;
  runDir: string;
  repo: string;
  module: string;
  /** The commit the worker started from. */
  baseCommit: string;
  emit: Emit;
  /** Default `releaseGate` of `packages/tools`. Tests pass a fake. */
  gate?: (ctx: GateContext, input: ReleaseGateInput) => Promise<ReleaseGateResult>;
  runCheck?: GateContext["runCheck"];
  /**
   * The ids (`Class#method`) of the tests that failed before the change, from the module's recorded
   * manifest. Left out or empty, the check is judged by its exit code alone.
   */
  failingBefore?: () => readonly string[] | Promise<readonly string[]>;
}

/** Most test ids named in a line or an event. */
const NAMED_TESTS = 5;
const EVENT_TESTS = 10;

/**
 * Wraps a runner for a Maven test run that ignores test failures. After exit code 0 the Surefire
 * reports written since the start are read: the run passes only when a test ran and every failed
 * test is in `known`. A new failure, an unreadable report or no report turns the result into exit
 * code 1 with one line added to `stdout`. The result of a run that did not exit 0 is returned as is.
 * The wrapped runner owns the child process, its time limit and its output limit.
 */
export function knownFailureRunner(
  known: readonly string[],
  emit: Emit,
  run: CommandRunner = runCommand,
): CommandRunner {
  const allowed = new Set(known);
  return async (file, args, options) => {
    const startedAt = Date.now();
    const result = await run(file, args, options);
    if (result.exitCode !== 0 || result.timedOut || result.overflow === true) return result;
    const fail = (line: string): typeof result => ({
      ...result,
      exitCode: 1,
      stdout: `${result.stdout}${result.stdout.endsWith("\n") || result.stdout === "" ? "" : "\n"}${line}\n`,
    });
    let results: ReturnType<typeof readSurefireReports>;
    try {
      const reports = await collectReports(options.cwd ?? process.cwd(), startedAt);
      if (reports.xml.length === 0) return fail("no test report was written by the check");
      results = readSurefireReports(reports.xml);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail(`a test report could not be read: ${message.split("\n", 1)[0] ?? ""}`);
    }
    const outcomes = Object.entries(results);
    if (!outcomes.some(([, o]) => o.executed > 0)) return fail("no test was executed");
    const failed = outcomes
      .filter(([, o]) => o.failed > 0)
      .map(([id]) => id)
      .sort(compareCodeUnits);
    const fresh = failed.filter((id) => !allowed.has(id));
    if (fresh.length > 0) {
      return fail(
        `${fresh.length} tests failed that did not fail before: ${fresh.slice(0, NAMED_TESTS).join(", ")}`,
      );
    }
    if (failed.length === 0) return result;
    emit("release_gate_known_failures", {
      count: failed.length,
      tests: failed.slice(0, EVENT_TESTS),
    });
    return {
      ...result,
      stdout: `${result.stdout}${result.stdout.endsWith("\n") || result.stdout === "" ? "" : "\n"}${failed.length} tests fail as they did before the change: ${failed.slice(0, NAMED_TESTS).join(", ")}\n`,
    };
  };
}

/** The Gatekeeper's `releaseGate` dependency: the gate over the Tirion session of the patch. */
export function workerReleaseGate(
  options: WorkerReleaseGateOptions,
): (headSha: string, sessionId: string) => Promise<{ consolidated: boolean; stage: string }> {
  return async (headSha, sessionId) => {
    options.emit("release_gate_started", { headSha });
    try {
      let known: readonly string[] = [];
      if (options.failingBefore !== undefined) {
        try {
          known = await options.failingBefore();
        } catch {
          // Stricter, never milder: without a baseline every failing test counts.
          options.emit("release_gate_baseline_missing", {});
        }
      }
      const tolerant = known.length > 0;
      // A given runner (tests) is used as it is; the real one runs in the build sandbox.
      const check =
        options.runCheck ?? sandboxedRunner({ javaHome: options.javaHome, env: options.env });
      const result = await (options.gate ?? releaseGate)(
        {
          epoch: options.epoch,
          runDir: options.runDir,
          env: options.env,
          repo: options.repo,
          module: options.module,
          runCheck: tolerant ? knownFailureRunner(known, options.emit, check) : check,
        },
        {
          worktree: options.dir,
          baseRef: options.baseCommit,
          sessionId,
          checks: releaseChecks({ ...options, ignoreTestFailures: tolerant }),
          lesson: `lesson:${moduleSlug(options.module)}-migration`,
          // A patch is judged by the crew's own checks: a session that ended `failed` is approved
          // when every check passed (task 102). Only this gate sets it, not the admission trial.
          acceptFailedSession: true,
        },
      );
      options.emit("release_gate_finished", {
        stage: result.stage,
        consolidated: result.consolidated,
      });
      return { consolidated: result.consolidated, stage: result.stage };
    } catch (error) {
      options.emit("release_gate_failed", {
        message: (error instanceof Error ? error.message : String(error)).split("\n", 1)[0] ?? "",
      });
      throw error;
    }
  };
}

/** Where the `test-migration` snapshot of a module's base commit is kept. */
export function migrationBeforeFile(runDir: string, module: string): string {
  return join(runDir, "manifests", `${moduleSlug(module)}.migration-before.json`);
}

/** The private index of a restore into `dir`: next to the folder, so the build never sees it. */
export function privateIndexFile(dir: string): string {
  return `${dir}.index`;
}

/** Removes a restore folder, its private index and that index's lock. Safe to repeat. */
export function removeFolderAndIndex(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  rmSync(privateIndexFile(dir), { force: true });
  rmSync(`${privateIndexFile(dir)}.lock`, { force: true });
}

/**
 * Writes `baseCommit` of the clone `repoPath` into the fresh folder `dir`. `git restore` locks the
 * index even with `--worktree`, so modules of one repository that restore at once would collide on
 * `<repo>/.git/index.lock`. `GIT_INDEX_FILE` gives the call an index of its own, so the clone's index
 * is neither read nor written. The caller removes it with {@link removeFolderAndIndex}.
 */
export async function restoreBaseCommit(
  git: GitRunner,
  repoPath: string,
  baseCommit: string,
  dir: string,
): Promise<void> {
  await git({
    cwd: dir,
    env: { GIT_INDEX_FILE: privateIndexFile(dir) },
    args: [
      `--git-dir=${join(repoPath, ".git")}`,
      `--work-tree=${dir}`,
      "restore",
      `--source=${baseCommit}`,
      "--worktree",
      "--",
      ".",
    ],
  });
}

/**
 * The snapshot of `baseCommit`, read through git and never from a worktree: git writes the commit's
 * files into a fresh folder below SUNSET_HOME (`restore --source <commit> --worktree`, with the
 * clone's own `.git`, so no index and no worktree of the module is touched), which is snapshotted
 * and removed. The bytes are git's, so binary files hash right. `git` must have a timeout that fits
 * a checkout of the whole repository (the caller sets it); its output is a few bytes.
 */
export async function snapshotAtCommit(options: {
  git: GitRunner;
  /** The clone that holds the commit. */
  repoPath: string;
  baseCommit: string;
  /** Folder of the module from the repository root; the snapshot is taken there, as after the patch. */
  modulePath: string;
  env: EnvSource;
}): Promise<MigrationSnapshot> {
  const base = sunsetPath(["base-snapshots"], options.env);
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "snapshot "));
  try {
    await restoreBaseCommit(options.git, options.repoPath, options.baseCommit, dir);
    return await snapshotForMigration(resolveModuleDir(dir, options.modulePath));
  } finally {
    removeFolderAndIndex(dir);
  }
}

export interface BaseSnapshotOptions {
  runDir: string;
  module: string;
  /** Folder of the module from the repository root; `.` for the root. */
  modulePath: string;
  git: GitRunner;
  repoPath: string;
  baseCommit: string;
  env: EnvSource;
  emit: Emit;
}

/** The cache file holds the snapshot and the commit it was taken from. */
interface CachedSnapshot {
  baseCommit: string;
  snapshot: MigrationSnapshot;
}

function readCache(file: string, baseCommit: string): MigrationSnapshot | undefined {
  let value: Partial<CachedSnapshot> | null;
  try {
    value = JSON.parse(readFileSync(file, "utf8")) as Partial<CachedSnapshot> | null;
  } catch {
    return undefined;
  }
  const s = value?.snapshot;
  if (
    value?.baseCommit !== baseCommit ||
    s === undefined ||
    typeof s.hashes !== "object" ||
    typeof s.testSources !== "object" ||
    typeof s.poms !== "object"
  ) {
    return undefined;
  }
  return s;
}

/**
 * The `test-migration` "before" snapshot of a module: always the base commit's. The saved file is a
 * cache, used only when its recorded base commit is the one asked for; otherwise it is rebuilt from
 * git and replaced (written to a temporary file and renamed). Safe to repeat after a crash.
 */
export async function baseSnapshot(options: BaseSnapshotOptions): Promise<MigrationSnapshot> {
  const file = migrationBeforeFile(options.runDir, options.module);
  const cached = readCache(file, options.baseCommit);
  if (cached !== undefined) {
    options.emit("migration_before_cached", { module: options.module });
    return cached;
  }
  const snapshot = await snapshotAtCommit(options);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ baseCommit: options.baseCommit, snapshot }));
  renameSync(tmp, file);
  options.emit("migration_before_saved", {
    module: options.module,
    baseCommit: options.baseCommit,
  });
  return snapshot;
}

/** Where the old JDK's packaging of a module's base commit is kept, beside the manifest. */
export function packageBeforeFile(runDir: string, module: string): string {
  return join(runDir, "manifests", `${moduleSlug(module)}.package-before.json`);
}

export interface PackageBaselineOptions {
  runDir: string;
  module: string;
  /** Folder of the module from the repository root; the build runs there, as after the patch. */
  modulePath: string;
  git: GitRunner;
  /** The clone that holds the commit. */
  repoPath: string;
  baseCommit: string;
  /** The old JDK. */
  oldJavaHome: string;
  env: EnvSource;
  emit: Emit;
  /** Default `runPackage` with the default Maven runner. */
  runPackage?: (dir: string, options: PackageOptions) => Promise<PackageOutcome>;
  runner?: MavenRunner;
  /** Starts a program of the old build; default the real one. Tests start nothing. */
  startProgram?: ProgramStarter;
}

function readPackageCache(
  file: string,
  baseCommit: string,
  modulePath: string,
): PackageBaseline | undefined {
  let value: {
    baseCommit?: unknown;
    modulePath?: unknown;
    baseline?: { status?: unknown };
  } | null;
  try {
    value = JSON.parse(readFileSync(file, "utf8")) as typeof value;
  } catch {
    return undefined;
  }
  const status = value?.baseline?.status;
  if (value?.baseCommit !== baseCommit) return undefined;
  // A baseline stored without a folder was measured at the repository root.
  if ((value?.modulePath ?? ".") !== modulePath) return undefined;
  if (status !== "passed" && status !== "failed" && status !== "not_run") return undefined;
  // A baseline without a goal was measured with `package`, before the check ran `verify`.
  const goal = (value?.baseline as { goal?: unknown } | undefined)?.goal;
  if (goal !== "verify" && goal !== "package") return undefined;
  // A passed baseline without `programs` was measured before programs were started.
  const programs = (value?.baseline as { programs?: unknown } | undefined)?.programs;
  if (status === "passed" && !Array.isArray(programs)) return undefined;
  return value?.baseline as PackageBaseline;
}

/**
 * The old JDK's `mvn verify -DskipTests` of the base commit (or `package` when it fails at
 * `verify`, see `measurePackageBaseline`), measured once per module and base commit. A stored
 * baseline without a goal was measured with `package` and is measured again. Measured once per
 * module and base commit and kept in its own file beside the manifest (the manifest and its hash stay as they are),
 * like the `test-migration` snapshot. git writes the commit's files into a fresh folder below
 * SUNSET_HOME, which is built online and removed. A result the machine caused (`cause:
 * "environment"`) is not kept, so a later night measures it again. Safe to repeat after a crash.
 */
export async function packageBaseline(options: PackageBaselineOptions): Promise<PackageBaseline> {
  const file = packageBeforeFile(options.runDir, options.module);
  const cached = readPackageCache(file, options.baseCommit, options.modulePath);
  if (cached !== undefined) {
    options.emit("package_before_cached", { module: options.module, status: cached.status });
    return cached;
  }
  const base = sunsetPath(["base-builds"], options.env);
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "package "));
  options.emit("package_before_started", {
    module: options.module,
    baseCommit: options.baseCommit,
  });
  let baseline: PackageBaseline;
  // The programs of the latest passed build; `verify` that failed has none, `package` replaces them.
  let programs: BaselineProgram[] = [];
  let notStarted = 0;
  try {
    await restoreBaseCommit(options.git, options.repoPath, options.baseCommit, dir);
    const build = options.runPackage ?? runPackage;
    // The same folder as the Challenger's run after the patch.
    const moduleDir = resolveModuleDir(dir, options.modulePath);
    // `verify` first; when the old code fails there, `package` decides and both builds use it.
    baseline = await measurePackageBaseline(async (goal) => {
      const outcome = await build(moduleDir, {
        // The Challenger's local repository (`runMaven`'s default), as for the head commit.
        // Online, as the other builds of the old code, so it fills that repository with what
        // the phase needs; still in `runMaven`'s file sandbox.
        javaHome: options.oldJavaHome,
        online: true,
        env: options.env,
        goal,
        ...(options.runner === undefined ? {} : { runner: options.runner }),
      });
      if (goal === "package")
        options.emit("package_before_fell_back", {
          module: options.module,
          goal,
          status: outcome.status,
        });
      // The folder goes away afterwards: the programs of a passed build start now, on the old JDK.
      if (outcome.status === "passed") {
        const measured = await measureBaselinePrograms({
          moduleDir,
          javaHome: options.oldJavaHome,
          module: options.module,
          emit: options.emit,
          ...(options.startProgram === undefined ? {} : { start: options.startProgram }),
        });
        programs = measured.programs;
        notStarted = measured.notStarted;
      }
      return outcome;
    });
    if (baseline.status === "passed")
      baseline = {
        ...baseline,
        programs,
        ...(notStarted > 0 ? { programsNotStarted: notStarted } : {}),
      };
  } catch (error) {
    options.emit("package_before_failed", {
      module: options.module,
      message: redact(error instanceof Error ? error.message : String(error), options.env),
    });
    throw error;
  } finally {
    removeFolderAndIndex(dir);
  }
  if (baseline.status === "not_run" && baseline.cause === "environment") {
    options.emit("package_before_not_kept", { module: options.module, reason: baseline.reason });
    return baseline;
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(
    tmp,
    JSON.stringify({
      baseCommit: options.baseCommit,
      modulePath: options.modulePath,
      baseline,
    }),
  );
  renameSync(tmp, file);
  options.emit("package_before_saved", {
    module: options.module,
    baseCommit: options.baseCommit,
    status: baseline.status,
    goal: baseline.goal ?? "package",
  });
  return baseline;
}

/** What {@link packageBaselines} needs of one module. */
export interface ModuleBaseline {
  repo: string;
  module: string;
  /** Folder of the module from the repository root; `.` for the root. */
  modulePath: string;
  /** The clone that holds the commit. */
  repoPath: string;
  baseCommit: string;
  /** The events of the agent that asks. */
  emit: Emit;
}

/**
 * The one function every Challenger run of the night asks for a module's old packaging: the run
 * after the codemod, the runs inside the Migrator's attempts and the Gatekeeper's run. A module and
 * base commit is measured once: callers that ask while it is measured, or later, share its result,
 * which {@link packageBaseline} also stores beside the manifest. A failed measurement or one the
 * machine spoiled is not kept here, so a later run measures it again. Different modules, of one
 * repository too, measure at once, each in its own folder (`mkdtemp`) and its own file.
 */
export function packageBaselines(
  common: Omit<
    PackageBaselineOptions,
    "module" | "modulePath" | "repoPath" | "baseCommit" | "emit"
  >,
): (input: ModuleBaseline) => Promise<PackageBaseline> {
  const known = new Map<string, Promise<PackageBaseline>>();
  return (input) => {
    const key = JSON.stringify([input.repo, input.module, input.modulePath, input.baseCommit]);
    const shared = known.get(key);
    if (shared !== undefined) {
      input.emit("package_before_shared", { module: input.module });
      return shared;
    }
    const measured = packageBaseline({
      ...common,
      module: input.module,
      modulePath: input.modulePath,
      repoPath: input.repoPath,
      baseCommit: input.baseCommit,
      emit: input.emit,
    });
    known.set(key, measured);
    measured.then(
      (baseline) => {
        if (baseline.status === "not_run" && baseline.cause === "environment") known.delete(key);
      },
      () => known.delete(key),
    );
    return measured;
  };
}

export interface GatekeeperChallengeOptions {
  module: string;
  /** Folder of the module from the repository root; `.` for the root. */
  modulePath: string;
  /** The base commit, for the guard over the test files of the other modules. */
  baseCommit?: string;
  /** The repository's worktree; the Challenger judges `<dir>/<modulePath>`. */
  dir: string;
  runDir: string;
  /** The pack's `challengeMode`. */
  challengeMode: "test-migration" | undefined;
  /** The snapshot of the base commit; read only for `test-migration` (see {@link baseSnapshot}). */
  before?: () => Promise<MigrationSnapshot>;
  /** The old JDK's packaging of the base commit (see {@link packageBaseline}); default Challenger. */
  packageBefore?: () => Promise<PackageBaseline>;
  javaHome: string;
  /** Old JDK, for the default Challenger. */
  oldJavaHome: string;
  env: EnvSource;
  emit: Emit;
  /** Default `challenge`. */
  challenge?: (manifest: Manifest, dir: string, options: ChallengeOptions) => Promise<Verdict>;
  /** Default `challengeTestMigration`, which calls `evaluateTestMigration`. */
  challengeTestMigration?: (
    before: MigrationSnapshot,
    manifest: Manifest,
    dir: string,
    options: TestMigrationOptions,
  ) => Promise<Verdict>;
}

/** The module's recorded manifest, as the Characterizer stored it. Throws when it cannot be read. */
export function readStoredManifest(
  runDir: string,
  module: string,
): { key?: { baseCommit?: unknown }; manifest: Manifest } {
  const file = join(runDir, "manifests", `${moduleSlug(module)}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as {
    key?: { baseCommit?: unknown };
    manifest: Manifest;
  };
}

/**
 * The Gatekeeper's Challenger step on the head commit. A pack with `challengeMode: test-migration`
 * runs the test-migration evaluator against the snapshot taken before the codemod, so the verdict
 * carries `mode: "test-migration"`; any other pack runs the default Challenger.
 */
export function gatekeeperChallenge(
  options: GatekeeperChallengeOptions,
): (headSha: string) => Promise<Verdict> {
  return async (headSha) => {
    const stored = readStoredManifest(options.runDir, options.module);
    // The Characterizer keys the manifest to the merge commit of the module's test pull request,
    // while `options.baseCommit` is the tip of the base branch. The tip is later when another module
    // was merged or a review file was added in between. The Characterizer already replaces a file
    // that is not for this run, so the stored file is the right one: report the difference, go on.
    if (
      options.baseCommit !== undefined &&
      typeof stored.key?.baseCommit === "string" &&
      stored.key.baseCommit !== options.baseCommit
    )
      options.emit("manifest_base_differs", {
        expected: options.baseCommit,
        stored: stored.key.baseCommit,
      });
    const emit = (kind: string, data?: JsonObject): void =>
      options.emit(`challenger.${kind}`, data);
    const moduleDir = resolveModuleDir(options.dir, options.modulePath);
    if (options.challengeMode === "test-migration") {
      options.emit("challenger_mode", { mode: "test-migration", headSha });
      if (options.before === undefined) throw new Error("no base-commit snapshot is configured");
      const before = await options.before();
      return (options.challengeTestMigration ?? challengeTestMigration)(
        before,
        stored.manifest,
        moduleDir,
        { javaHome: options.javaHome, emit },
      );
    }
    options.emit("challenger_mode", { mode: "default", headSha });
    return (options.challenge ?? challengeModule)(stored.manifest, moduleDir, {
      javaHome: options.javaHome,
      oldJavaHome: options.oldJavaHome,
      env: options.env,
      ...(options.baseCommit === undefined
        ? {}
        : {
            repoGuard: {
              repoRoot: options.dir,
              baseCommit: options.baseCommit,
              modulePath: options.modulePath,
            },
          }),
      // The packaging build of the head commit runs offline in the test build's local repository,
      // which `resolveDependencies` of the Migrator filled.
      ...(options.packageBefore === undefined ? {} : { packageBefore: options.packageBefore }),
      emit,
    });
  };
}

/** `merge_commit_sha` and `merged` of a pull request, read defensively. */
function parseMergeState(raw: unknown): {
  state: "open" | "merged" | "closed";
  mergeCommit?: string;
} {
  const pr = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (pr.merged === true) {
    const sha = pr.merge_commit_sha;
    return typeof sha === "string" && sha !== ""
      ? { state: "merged", mergeCommit: sha }
      : { state: "merged" };
  }
  return { state: pr.state === "closed" ? "closed" : "open" };
}

export interface GatewayOptions {
  client: Pick<GithubClient, "findPullRequest" | "request" | "repo">;
  git: GitRunner;
  /** The base branch of the pull request. */
  base: string;
  emit: Emit;
}

const keeperMarker = (branch: string): string => `sunset-shift:test-keeper:${branch}`;

/**
 * The test-keeper's pull request gateway over GitHub. `open` pushes the branch and creates the pull
 * request; the Characterizer calls it only inside `effect()`, so a crash between the two is found
 * again by `find`, which looks the branch and its marker up.
 */
export function githubGateway(options: GatewayOptions): PullRequestGateway {
  const { client, emit } = options;
  return {
    find: async ({ branch }) => {
      const found = await client.findPullRequest(branch, keeperMarker(branch));
      return found === undefined ? undefined : { id: String(found.number) };
    },
    open: async (input) => {
      emit("test_keeper_push", { branch: input.branch });
      await options.git({
        cwd: input.worktree,
        args: ["push", "origin", `HEAD:refs/heads/${input.branch}`],
      });
      const created = (await client.request("POST", `/repos/${client.repo}/pulls`, {
        title: input.title,
        head: input.branch,
        base: options.base,
        body: `${input.body}\n\n${markerComment(keeperMarker(input.branch))}`,
      })) as { number?: unknown; html_url?: unknown };
      if (typeof created.number !== "number") {
        throw new Error("GitHub did not return a pull request number");
      }
      emit("test_keeper_pull_request", { number: created.number });
      return {
        id: String(created.number),
        ...(typeof created.html_url === "string" ? { url: created.html_url } : {}),
      };
    },
    status: async (id) => {
      const number = Number(id);
      if (!Number.isInteger(number)) throw new Error(`not a pull request number: ${id}`);
      return parseMergeState(await client.request("GET", `/repos/${client.repo}/pulls/${number}`));
    },
  };
}
