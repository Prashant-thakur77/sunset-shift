/**
 * Parts of the real wiring that the Gatekeeper and the Characterizer need: the release gate over a
 * Tirion worker patch, the Challenger step of the head commit (default or `test-migration` mode) and
 * the test-keeper's pull request gateway. Each takes its collaborators as arguments so a test can
 * pass fakes; `wiring.ts` passes the real ones. Every path emits an event through `emit`.
 */
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type ChallengeOptions,
  challenge as challengeModule,
  challengeTestMigration,
  type Manifest,
  type MigrationSnapshot,
  snapshotForMigration,
  type TestMigrationOptions,
} from "@sunset-shift/challenger";
import {
  type EnvSource,
  type JsonObject,
  moduleSlug,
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
  /** The target JDK, as the Challenger uses it. */
  javaHome: string;
  env: EnvSource;
  /** Same meaning as the Challenger's `offline`; left out it is online, like the Challenger. */
  offline?: boolean;
  timeoutMs?: number;
}

/**
 * The module's own build and tests on the target JDK, as one check: a program and an argument
 * array, never a shell string. `env` sets `JAVA_HOME`, `PATH` and a `HOME` below SUNSET_HOME, since
 * the gate runs the check with a replaced environment. The local repository is the Challenger's
 * (`<SUNSET_HOME>/m2`).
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
        ...(options.offline === true ? ["-o"] : []),
        `-Dmaven.repo.local=${sunsetPath(["m2"], options.env)}`,
        "test",
      ],
      cwd: options.dir,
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
}

/** The Gatekeeper's `releaseGate` dependency: the gate over the Tirion session of the patch. */
export function workerReleaseGate(
  options: WorkerReleaseGateOptions,
): (headSha: string, sessionId: string) => Promise<{ consolidated: boolean; stage: string }> {
  return async (headSha, sessionId) => {
    options.emit("release_gate_started", { headSha });
    try {
      const result = await (options.gate ?? releaseGate)(
        {
          epoch: options.epoch,
          runDir: options.runDir,
          env: options.env,
          repo: options.repo,
          module: options.module,
          ...(options.runCheck === undefined ? {} : { runCheck: options.runCheck }),
        },
        {
          worktree: options.dir,
          baseRef: options.baseCommit,
          sessionId,
          checks: releaseChecks(options),
          lesson: `lesson:${moduleSlug(options.module)}-migration`,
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
  env: EnvSource;
}): Promise<MigrationSnapshot> {
  const base = sunsetPath(["base-snapshots"], options.env);
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "snapshot "));
  try {
    await options.git({
      cwd: dir,
      args: [
        `--git-dir=${join(options.repoPath, ".git")}`,
        `--work-tree=${dir}`,
        "restore",
        `--source=${options.baseCommit}`,
        "--worktree",
        "--",
        ".",
      ],
    });
    return await snapshotForMigration(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface BaseSnapshotOptions {
  runDir: string;
  module: string;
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

export interface GatekeeperChallengeOptions {
  module: string;
  /** The module's worktree. */
  dir: string;
  runDir: string;
  /** The pack's `challengeMode`. */
  challengeMode: "test-migration" | undefined;
  /** The snapshot of the base commit; read only for `test-migration` (see {@link baseSnapshot}). */
  before?: () => Promise<MigrationSnapshot>;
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

/**
 * The Gatekeeper's Challenger step on the head commit. A pack with `challengeMode: test-migration`
 * runs the test-migration evaluator against the snapshot taken before the codemod, so the verdict
 * carries `mode: "test-migration"`; any other pack runs the default Challenger.
 */
export function gatekeeperChallenge(
  options: GatekeeperChallengeOptions,
): (headSha: string) => Promise<Verdict> {
  return async (headSha) => {
    const file = join(options.runDir, "manifests", `${moduleSlug(options.module)}.json`);
    const stored = JSON.parse(readFileSync(file, "utf8")) as { manifest: Manifest };
    const emit = (kind: string, data?: JsonObject): void =>
      options.emit(`challenger.${kind}`, data);
    if (options.challengeMode === "test-migration") {
      options.emit("challenger_mode", { mode: "test-migration", headSha });
      if (options.before === undefined) throw new Error("no base-commit snapshot is configured");
      const before = await options.before();
      return (options.challengeTestMigration ?? challengeTestMigration)(
        before,
        stored.manifest,
        options.dir,
        { javaHome: options.javaHome, emit },
      );
    }
    options.emit("challenger_mode", { mode: "default", headSha });
    return (options.challenge ?? challengeModule)(stored.manifest, options.dir, {
      javaHome: options.javaHome,
      oldJavaHome: options.oldJavaHome,
      env: options.env,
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
