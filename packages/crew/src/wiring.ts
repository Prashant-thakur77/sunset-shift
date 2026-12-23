/**
 * The real dependencies of a night: every agent's context built from `packages/core` config and the
 * environment. Nothing connects while the dependencies are built; a client opens its connection at
 * its first call. A required variable that is missing is an error that names the variable and never
 * shows a value (`readEnv`, `jdkHome`). See `docs/deviations.md`, 016, for what is not wired.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { type PackageBaseline, readReactor } from "@sunset-shift/challenger";
import {
  appendEvent,
  approvalStorePath,
  type Budget,
  budgetDir,
  type CommandRunner,
  type CrewConfig,
  type CrewContext,
  type CrewEvent,
  compareCodeUnits,
  createManifestMemory,
  DEFAULT_DASHBOARD_PORT,
  EnvError,
  type EnvSource,
  type GatesConfig,
  ghProgram,
  type JsonObject,
  listApprovals,
  moduleSlug,
  openBudget,
  openEffectStores,
  parseGates,
  readDashboardPublicUrl,
  readEnv,
  redact,
  runCommand,
  SYSTEM_PROGRAM_DIRS,
  sessionCapUsd,
  sunsetPath,
  tirionProgram,
} from "@sunset-shift/core";
import { runMergeSaga } from "@sunset-shift/saga";
import {
  type Admission,
  collectTemplates,
  createGitRunner,
  dataBlock,
  dockerTransport,
  ensureClone,
  GithubClient,
  GithubMergeRemote,
  type GitRunner,
  type McpTransport,
  type Part,
  prepareWorktree,
  pushTemplates,
  requireAdmitted,
  resolveCommit,
  runAdmitTrial,
  runTirion,
  SonarApi,
  SonarGate,
  type SonarIssue,
  smokeCaps,
  vortexGate,
} from "@sunset-shift/tools";
import { characterize } from "./agents/characterizer.js";
import { runClerk } from "./agents/clerk.js";
import { type GatekeeperDeps, gatekeep, gitarGateFn, sonarGateFn } from "./agents/gatekeeper.js";
import { migrate } from "./agents/migrator.js";
import { type ScoutReport, scout } from "./agents/scout.js";
import { MODEL_TIMEOUT_MS } from "./agents/triage.js";
import {
  chatAccountNotifier,
  chatApprovalNotifier,
  chatOptionsFor,
  postChatReport,
} from "./chat-wiring.js";
import { resetWorktreeForStart } from "./checkpoint.js";
import { findingAnswerer } from "./finding-answer.js";
import { LessonMemory } from "./learning/memory.js";
import type { NightDeps } from "./night.js";
import { readOverridesText } from "./overrides.js";
import { approvalKey, approvalReview, type ModuleInput, storeApprovals } from "./pipeline.js";
import { JDK_CLASS_MAJOR, jdkForClassMajor, jdkHome, loadPack } from "./recipes/pack.js";
import { removedAnswerer } from "./removed-lines.js";
import {
  CLERK_MODEL_TIMEOUT_MS,
  createRoleModel,
  TIRION_TRIAGE_TIMEOUT_MS,
  usesTirionModel,
} from "./role-model.js";
import { loadScout, saveScout } from "./scout-cache.js";
import {
  baseSnapshot,
  type Emit,
  gatekeeperChallenge,
  githubGateway,
  packageBaselines,
  readStoredManifest,
  workerReleaseGate,
} from "./wiring-gates.js";

/** `DASHBOARD_PUBLIC_URL` when it is set and valid, else the loopback address of the dashboard. */
function dashboardUrlOf(env: EnvSource, port: number): string {
  try {
    const publicUrl = readDashboardPublicUrl(env);
    if (publicUrl !== undefined) return `${publicUrl}/`;
  } catch {
    // An invalid value is reported where the environment is read; the report falls back to loopback.
  }
  return `http://127.0.0.1:${port}/`;
}

/** Where the repository root is: three levels above `packages/crew/src`. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Tirion's own `--timeout` for one Migrator attempt, in seconds. */
export const MIGRATOR_TIMEOUT_S = 1800;
/** `gh api` answers in seconds; 60 s covers a slow merge call, and its JSON is far below 8 MiB. */
const GH_TIMEOUT_MS = 60_000;
const GH_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** The main branch the pull requests go to when the roster names none. */
const DEFAULT_BASE = "main";
/** The Scout's worktree name; a `:` keeps it apart from a module id's slug of one word. */
const SCOUT_WORKTREE = "sunset:scout";

/** Limit of the base-commit snapshot's git checkout: a whole repository, so 5 minutes. */
export const SNAPSHOT_TIMEOUT_MS = 5 * 60_000;

/** What the wiring calls that reaches a service, Maven or Tirion; a test replaces any of them. */
export interface WiringImpl {
  characterize: typeof characterize;
  migrate: typeof migrate;
  gatekeep: typeof gatekeep;
  runClerk: typeof runClerk;
  scout: typeof scout;
  ensureClone: typeof ensureClone;
  prepareWorktree: typeof prepareWorktree;
  resolveCommit: typeof resolveCommit;
  runAdmitTrial: typeof runAdmitTrial;
  runTirion: typeof runTirion;
  runMergeSaga: typeof runMergeSaga;
  /** The SonarQube MCP server the Scout starts; default `dockerTransport` with the crew's variables. */
  sonarMcp?: () => McpTransport;
}

const REAL_IMPL: WiringImpl = {
  characterize,
  migrate,
  gatekeep,
  runClerk,
  scout,
  ensureClone,
  prepareWorktree,
  resolveCommit,
  runAdmitTrial,
  runTirion,
  runMergeSaga,
};

export interface WiringOptions {
  epoch: string;
  /** Holds `<epoch>/`: events, `night.log`, manifests. Default `runs/` in the repository root. */
  runsDir?: string;
  repoRoot?: string;
  /** Default `config/gates.json`. */
  gates?: GatesConfig;
  /** The HTTP client; default the global `fetch`. Tests pass one that fails. */
  fetch?: typeof fetch;
  /** Runs `gh`; default `runCommand` with a timeout and a buffer limit. */
  run?: CommandRunner;
  /** `moduleType` by `repo/module`, from the Scout's reports. Default `jar`. */
  moduleTypes?: ReadonlyMap<string, string>;
  /** The `gh` executable; default `SUNSET_GH`, else the one `systemProgram` finds. */
  gh?: string;
  /** Runs git; default the real runner. Tests pass a fake. */
  git?: GitRunner;
  /** The calls that need a service, a build or Tirion; default the real ones. Tests pass fakes. */
  impl?: Partial<WiringImpl>;
  /** The release gate; default `releaseGate` of `packages/tools`. Tests pass a fake. */
  releaseGate?: Parameters<typeof workerReleaseGate>[0]["gate"];
}

export interface RealNight {
  deps: NightDeps;
  /** The budget opened for the night. */
  budget: Budget;
  runDir: string;
}

/**
 * Check run names of the scan job of the workflow in each target repository. A person installs
 * that workflow when the repository joins the fleet, because the crew's token may not write
 * workflow files; its job `scan` shows on a pull request as the check run `scan`.
 */
export const SCAN_JOB_NAMES: readonly string[] = ["scan"];

/** The SonarQube project of a repository: `<organization>_<owner>_<name>`. */
export function sonarProjectKey(organization: string, repo: string): string {
  return `${organization}_${repo.replace("/", "_")}`;
}

/** The SonarQube MCP image reads its URL from this variable; SonarCloud is the Web API's default too. */
export const SONAR_MCP_URL = "https://sonarcloud.io";

/**
 * The environment of the SonarQube MCP container: the variables it reads, and the host's `PATH`,
 * `HOME` and `DOCKER_HOST` when set. The values go to the child only, never to a command line, an
 * event or an error. A missing crew variable is named by `readEnv`.
 */
export function sonarMcpEnv(env: EnvSource): Record<string, string | undefined> {
  const crewEnv = readEnv(env);
  return {
    SONARQUBE_TOKEN: crewEnv.sonarToken,
    SONARQUBE_ORG: crewEnv.sonarOrg,
    SONARQUBE_URL: SONAR_MCP_URL,
    PATH: env.PATH,
    HOME: env.HOME,
    DOCKER_HOST: env.DOCKER_HOST,
  };
}

/** The file of a SonarQube component `<project key>:<path>`; undefined for any other form. */
function componentFile(component: string, projectKey: string): string | undefined {
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : undefined;
}

/** A module path with no `./` and no trailing slash; the root module, `.`, is `""`. */
function dirKey(path: string): string {
  let out = path.startsWith("./") ? path.slice(2) : path;
  while (out.endsWith("/")) out = out.slice(0, -1);
  return out === "." ? "" : out;
}

/** Whether `file` lies in `dir`; `""` is the whole repository. */
const under = (file: string, dir: string): boolean =>
  dir === "" || file === dir || file.startsWith(`${dir}/`);

/**
 * The issues of one module: those whose file lies in its directory and not in a module of the same
 * reactor nested inside it. Undefined when an issue names no file of the project, so the caller
 * keeps them all rather than guess where they belong.
 */
export function moduleIssues(
  issues: readonly SonarIssue[],
  projectKey: string,
  modulePath: string,
  reactorPaths: readonly string[],
): SonarIssue[] | undefined {
  const own = dirKey(modulePath);
  const nested = reactorPaths.map(dirKey).filter((dir) => dir !== own && under(dir, own));
  const out: SonarIssue[] = [];
  for (const issue of issues) {
    const file = componentFile(issue.component.text, projectKey);
    if (file === undefined) return undefined;
    if (under(file, own) && !nested.some((dir) => under(file, dir))) out.push(issue);
  }
  return out;
}

export interface ModuleIssuesOptions {
  api: Pick<SonarApi, "issues">;
  projectKey: string;
  /** Replaced in any message, so the token is never recorded. */
  token: string;
  module: { path: string };
  /** Module paths of the repository's reactor, read when the issues are asked for. */
  reactorPaths: () => Promise<readonly string[]>;
  /** Told when the issues cannot be filtered by module; the issues are then kept whole. */
  onUnfiltered: (reason: string) => void;
}

/**
 * The open SonarQube issues of one module, for the Characterizer. A failure is an `unavailable` part
 * with a short reason and no token; the capture goes on without the issues.
 */
export async function moduleOpenIssues(options: ModuleIssuesOptions): Promise<Part<SonarIssue[]>> {
  const redact = (error: unknown): string => {
    const message = error instanceof Error ? error.message : String(error);
    return options.token === "" ? message : message.split(options.token).join("[redacted]");
  };
  let issues: SonarIssue[];
  try {
    issues = await options.api.issues({ projectKey: options.projectKey });
  } catch (error) {
    return {
      status: "unavailable",
      reason: `SonarQube issues could not be read: ${redact(error)}`,
    };
  }
  let reactor: readonly string[];
  try {
    reactor = await options.reactorPaths();
  } catch (error) {
    // The issues are kept whole: the reactor is only needed to filter them by module.
    const firstLine = redact(error).split("\n", 1)[0] ?? "";
    options.onUnfiltered(`the reactor could not be read (${firstLine}); not filtered by module`);
    return { status: "ok", data: issues };
  }
  const own = moduleIssues(issues, options.projectKey, options.module.path, reactor);
  if (own !== undefined) return { status: "ok", data: own };
  options.onUnfiltered("issues name no file of the project; not filtered by module");
  return { status: "ok", data: issues };
}

/**
 * The Scout's report of each repository (all of the roster, or `only`): a fresh clone, then the
 * analysis. A repository that cannot be scouted is left out and gets a `scout.failed` event, so the
 * Dispatcher does not plan it and the others still run.
 */
export async function realReports(
  env: EnvSource,
  config: CrewConfig,
  options: WiringOptions,
  only?: readonly string[],
): Promise<Record<string, ScoutReport>> {
  const crewEnv = readEnv(env);
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const runDir = join(options.runsDir ?? join(repoRoot, "runs"), options.epoch);
  const emit = (event: CrewEvent): void => appendEvent(runDir, event, env);
  const git = options.git ?? createGitRunner({ env, tokenVariable: "GITHUB_TOKEN" });
  const impl = { ...REAL_IMPL, ...options.impl };
  const doFetch = options.fetch ?? fetch;
  const api = new SonarApi({
    fetch: doFetch as never,
    token: crewEnv.sonarToken,
    tokenVariable: "SONAR_TOKEN",
  });
  // The MCP server of the night: the Docker image with the crew's variables; a test replaces it.
  const makeMcp = impl.sonarMcp ?? (() => dockerTransport(sonarMcpEnv(env)));
  // Every transport (a Docker child process with its pipes and listeners) started for the repository
  // being scouted; the Scout closes its own, and whatever is still open when it is done is closed here.
  let transports: McpTransport[] = [];
  const mcp = (): McpTransport => {
    const transport = makeMcp();
    transports.push(transport);
    return transport;
  };
  const releaseTransports = async (): Promise<void> => {
    const open = transports;
    transports = [];
    await Promise.all(open.map((t) => t.close().catch(() => undefined)));
  };
  const scoutEvent = (kind: string, repo: string, data: NonNullable<CrewEvent["data"]>): void =>
    emit({ ts: new Date().toISOString(), epoch: options.epoch, agent: "scout", kind, repo, data });
  const reports: Record<string, ScoutReport> = {};
  for (const entry of config.roster.repos) {
    if (only !== undefined && !only.includes(entry.repo)) continue;
    const [owner, name] = entry.repo.split("/");
    try {
      const cloneOptions = {
        run: git,
        env,
        emit: (e: Omit<CrewEvent, "ts" | "epoch" | "agent">) =>
          emit({
            ts: new Date().toISOString(),
            epoch: options.epoch,
            agent: "scout",
            ...e,
          }),
      };
      const clone = await impl.ensureClone(
        { name: `${owner}__${name}`, url: `https://github.com/${entry.repo}.git`, refresh: true },
        cloneOptions,
      );
      // The commit the crew works on: the roster's branch, as in `moduleInput`. The clone's own
      // working tree stays on the remote's default branch and is never read.
      const branch = entry.branch ?? DEFAULT_BASE;
      const sha = await impl.resolveCommit(clone, `origin/${branch}`, git);
      scoutEvent("scout.base_resolved", entry.repo, { branch, sha });
      const loaded = loadScout(env, options.epoch, entry.repo);
      if (loaded?.status === "ok" && loaded.saved.sha === sha) {
        reports[entry.repo] = loaded.saved.report;
        scoutEvent("scout.reused", entry.repo, { sha, savedAt: loaded.saved.savedAt });
        continue;
      }
      if (loaded?.status === "invalid")
        scoutEvent("scout.cache_ignored", entry.repo, { reason: loaded.reason });
      else if (loaded?.status === "ok")
        scoutEvent("scout.cache_ignored", entry.repo, {
          reason: "the saved report is for another commit",
        });
      // A detached worktree of that commit below SUNSET_HOME: made again when dirty or elsewhere, so
      // a resumed night is safe, and the clone's other worktrees are not touched.
      const tree = await impl.prepareWorktree(
        clone,
        {
          repo: `${owner}__${name}`,
          module: SCOUT_WORKTREE,
          attempt: 1,
          baseCommit: sha,
          onDirty: "recreate",
        },
        cloneOptions,
      );
      const report = await impl.scout(
        {
          name: entry.repo,
          path: tree.path,
          sonar: { projectKey: sonarProjectKey(crewEnv.sonarOrg, entry.repo) },
        },
        { epoch: options.epoch, emit, api, mcp },
      );
      reports[entry.repo] = report;
      try {
        saveScout(env, options.epoch, entry.repo, {
          sha,
          savedAt: new Date().toISOString(),
          report,
        });
      } catch (error) {
        scoutEvent("scout.save_failed", entry.repo, { message: describe(error) });
      }
    } catch (error) {
      emit({
        ts: new Date().toISOString(),
        epoch: options.epoch,
        agent: "scout",
        kind: "scout.failed",
        repo: entry.repo,
        data: { message: describe(error) },
      });
    } finally {
      await releaseTransports();
    }
  }
  return reports;
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n", 1)[0] ?? "";
}

/** Test files of the module, relative to the worktree root, in code unit order. */
export function frozenTestFiles(worktree: string, modulePath: string): string[] {
  const base = modulePath === "." ? worktree : join(worktree, modulePath);
  const out: string[] = [];
  const walk = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort(compareCodeUnits);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(worktree, full).split(sep).join("/"));
    }
  };
  walk(join(base, "src", "test"));
  return out;
}

function checkEnv(env: EnvSource): ReturnType<typeof readEnv> {
  const crewEnv = readEnv(env);
  // Each variable is checked on its own: the message names it and never its value.
  for (const jdk of [8, 17, 21] as const) jdkHome(jdk, env);
  return crewEnv;
}

/**
 * The `gh` of a night, resolved before it takes any work: `given` when a caller injects one, else
 * `SUNSET_GH` or the system folders. Emits `controller.gh_resolved`, or `controller.gh_missing` and
 * throws an error that says what to do. Neither the event nor the error shows the value.
 */
export function resolveNightGh(
  env: EnvSource,
  emit: (kind: string, data: JsonObject) => void,
  given?: string,
): string {
  if (given !== undefined) return given;
  const source = env.SUNSET_GH?.trim() ? "SUNSET_GH" : "system";
  try {
    const gh = ghProgram(env);
    emit("controller.gh_resolved", { source });
    return gh;
  } catch (error) {
    const message =
      error instanceof EnvError
        ? `${error.message}; install gh in one of ${SYSTEM_PROGRAM_DIRS.join(", ")}, or set SUNSET_GH to its absolute path`
        : error instanceof Error
          ? error.message
          : "the GitHub CLI could not be resolved";
    emit("controller.gh_missing", { source, message });
    throw new Error(`no module started: ${message}`);
  }
}

/** Builds the real dependencies of the night of `options.epoch`. */
export function realNightDeps(
  env: EnvSource,
  config: CrewConfig,
  options: WiringOptions,
): NightDeps {
  return realNight(env, config, options).deps;
}

export function realNight(env: EnvSource, config: CrewConfig, options: WiringOptions): RealNight {
  const crewEnv = checkEnv(env);
  const { epoch } = options;
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const runDir = join(options.runsDir ?? join(repoRoot, "runs"), epoch);
  const gates =
    options.gates ?? parseGates(readFileSync(join(repoRoot, "config", "gates.json"), "utf8"));
  const doFetch = options.fetch ?? fetch;
  const run: CommandRunner = options.run ?? runCommand;
  // `config.budget` is already merged with NIGHT_BUDGET_USD and REPO_BUDGET_USD, the lower winning.
  const budget = openBudget(budgetDir(env), epoch, config.budget);
  const emit = (event: CrewEvent): void => appendEvent(runDir, event, env);
  const event = (agent: CrewEvent["agent"], kind: string, data?: CrewEvent["data"]): void =>
    emit({
      ts: new Date().toISOString(),
      epoch,
      agent,
      kind,
      ...(data === undefined ? {} : { data }),
    });
  const lessons = new LessonMemory({ emit, env });
  // The model of the Clerk and Triage, charged to the night's ledger; none when `roleModel` is absent.
  const roleModel = createRoleModel({
    roleModel: config.nightly.roleModel,
    env,
    budget,
    epoch,
    emit,
  });
  // The port is the one Night Control listens on: `dashboardPort` of nightly.json, which its CLI reads.
  const chat = chatOptionsFor(env, config.nightly.dashboardPort ?? DEFAULT_DASHBOARD_PORT, doFetch);
  const approvals = storeApprovals(
    approvalStorePath(env),
    chat === undefined ? undefined : chatApprovalNotifier(env, chat, runDir),
    emit,
  );
  const tirionCommand = tirionProgram(env);
  const git = options.git ?? createGitRunner({ env, tokenVariable: "GITHUB_TOKEN" });
  // Reading a commit's files into a folder is a checkout of the whole repository: it gets its own
  // limit (5 minutes), not the 60 s of an ordinary git call. Its output is a few bytes.
  const snapshotGit =
    options.git ??
    createGitRunner({ env, tokenVariable: "GITHUB_TOKEN", timeoutMs: SNAPSHOT_TIMEOUT_MS });
  const impl = { ...REAL_IMPL, ...options.impl };
  // The Web API: the Characterizer's source of open issues, as the Scout's fallback is its own.
  const sonarApi = new SonarApi({
    fetch: doFetch as never,
    token: crewEnv.sonarToken,
    tokenVariable: "SONAR_TOKEN",
  });
  const modules = new Map<string, ModuleInput>();
  const keyOf = (repo: string, module: string) => `${repo}/${module}`;
  const packFor = (repo: string) => config.roster.repos.find((r) => r.repo === repo);

  const github = (repo: string) =>
    new GithubClient({
      repo,
      token: crewEnv.githubToken,
      fetch: doFetch as never,
      tokenVariable: "GITHUB_TOKEN",
    });

  // Only an admitted Tirion is kept for the night: a trial that failed or was refused is dropped, so
  // the next run asks again (task 094).
  let admission: Promise<Admission> | undefined;
  const ensureAdmission = (): Promise<Admission> => {
    admission ??= (async () => {
      event("controller", "tirion_admission_started");
      const result = await impl.runAdmitTrial({
        base: sunsetPath(["admit"], env),
        ...smokeCaps(env),
        tirionCommand,
        env,
        ...(env.TIRION_CONFIG_SET === undefined ? {} : { configSet: env.TIRION_CONFIG_SET }),
      });
      requireAdmitted(result.admission);
      return result.admission;
    })().catch((error: unknown) => {
      admission = undefined;
      event("controller", "tirion_admission_failed", {
        reason: redact(error instanceof Error ? error.message : String(error), env).slice(0, 200),
      });
      throw error;
    });
    return admission;
  };

  const worker = {
    epoch,
    runDir,
    budget,
    vortex: vortexGate(run, env),
    env,
    command: tirionCommand,
  };
  const maxUsd = sessionCapUsd(config.budget.repoUsd, config.nightly.maxAttemptsPerModule);

  /** The module's `test-migration` snapshot: its base commit's, read through git. */
  const snapshotOf = (input: ModuleInput, emit: Emit) =>
    baseSnapshot({
      runDir,
      module: input.module,
      modulePath: input.modulePath,
      git: snapshotGit,
      repoPath: input.repoPath,
      baseCommit: input.baseCommit,
      env,
      emit,
    });

  /** The merge saga's GitHub remote of `repo`, over `gh` with a timeout and a buffer limit. */
  const mergeRemote = (repo: string): GithubMergeRemote =>
    new GithubMergeRemote({
      repo,
      run: async (args) => {
        const result = await run(options.gh ?? ghProgram(env), args, {
          timeoutMs: GH_TIMEOUT_MS,
          maxOutputBytes: GH_MAX_OUTPUT_BYTES,
          env: { GH_TOKEN: crewEnv.githubToken },
        });
        return {
          exitCode: result.exitCode ?? 1,
          stdout: result.stdout,
          stderr: result.stderr,
        };
      },
    });

  /**
   * The old JDK's packaging of a module's base commit: one function for the Challenger runs after the
   * codemod, inside the Migrator's attempts and in the Gatekeeper, so it is measured once per module
   * and base commit. A `test-migration` pack keeps its own evaluator and never asks for it.
   */
  const packageBefore = packageBaselines({
    runDir,
    git: snapshotGit,
    oldJavaHome: jdkHome(8, env),
    env,
  });
  // One memory file handle for the characterizer and for the Gatekeeper's manifest restore.
  const manifestMemory = createManifestMemory(sunsetPath(["memory", "manifests.json"], env));
  const packageBeforeOf = (input: ModuleInput, emit: Emit) => () =>
    packageBefore({
      repo: input.repo,
      module: input.module,
      modulePath: input.modulePath,
      repoPath: input.repoPath,
      baseCommit: input.baseCommit,
      emit,
    });

  const gatekeeperDeps = (
    durable: Parameters<NightDeps["pipeline"]>[0],
    repo: string,
    module: string,
  ) => {
    const input = modules.get(keyOf(repo, module));
    const client = github(repo);
    const ctx: CrewContext = {
      epoch,
      agent: "gatekeeper",
      runDir,
      ledger: durable.ledger,
      claims: durable.claims,
    };
    const projectKey = sonarProjectKey(crewEnv.sonarOrg, repo);
    const sonar = new SonarGate({
      fetch: doFetch as never,
      token: crewEnv.sonarToken,
      projectKey,
      scan: {
        jobNames: SCAN_JOB_NAMES,
        checkRuns: (sha) => client.checkRuns(sha),
        jobLog: (id) => client.jobLog(id),
      },
    });
    const deps: GatekeeperDeps = {
      ctx,
      github: client,
      gates,
      sonar: sonarGateFn(sonar, gates),
      scanJobNames: SCAN_JOB_NAMES,
      gitar: gitarGateFn(client, gates),
      reattempt: async (name, evidence) => {
        event("gatekeeper", "reattempt_recorded", { module: name, refusals: evidence.length });
      },
      merge: async (m) => {
        const remote = mergeRemote(repo);
        return impl.runMergeSaga(
          { ...ctx, journal: durable.journal },
          {
            repo,
            module,
            patchHash: m.patchHash,
            prNumber: m.prNumber,
            headSha: m.headSha,
            baseBranch: input?.base ?? DEFAULT_BASE,
          },
          remote,
        );
      },
    };
    if (input !== undefined) {
      const files =
        input.pack.gitar === undefined ? [] : collectTemplates(repoRoot, input.pack.dir);
      if (files.length > 0) {
        deps.pushTemplates = () => pushTemplates(ctx, client, input.base, files);
      }
      // The patch is pushed to the module's branch before its pull request is opened. The commit
      // has no fixed author: GitHub sets the token's account and the real time.
      deps.worktree = { dir: input.dir, baseCommit: input.baseCommit, git };
      const gatekeeperEmit: Emit = (kind, data) => event("gatekeeper", kind, data);
      const targetJavaHome = jdkHome(jdkForClassMajor(input.pack.checks.classMajor), env);
      // The Challenger step on the head commit runs in the pack's mode: `test-migration` for the
      // junit5 pack, the default Challenger otherwise.
      deps.challenge = gatekeeperChallenge({
        module,
        modulePath: input.modulePath,
        baseCommit: input.baseCommit,
        dir: input.dir,
        runDir,
        challengeMode: input.pack.challengeMode,
        before: () => snapshotOf(input, gatekeeperEmit),
        packageBefore: packageBeforeOf(input, gatekeeperEmit),
        javaHome: targetJavaHome,
        oldJavaHome: jdkHome(8, env),
        env,
        emit: gatekeeperEmit,
      });
      deps.releaseGate = workerReleaseGate({
        epoch,
        runDir,
        repo,
        module,
        env,
        dir: input.dir,
        modulePath: input.modulePath,
        baseCommit: input.baseCommit,
        javaHome: targetJavaHome,
        emit: gatekeeperEmit,
        failingBefore: () => readStoredManifest(runDir, module).manifest.failingBefore,
        ...(options.releaseGate === undefined ? {} : { gate: options.releaseGate }),
      });
    }
    return deps;
  };

  /** The Migrator's Challenger options: the check `package` for a pack in the default mode. */
  const migratorChallenge = (m: {
    repo: string;
    module: string;
  }): { challengeOptions?: { packageBefore: () => Promise<PackageBaseline> } } => {
    const known = modules.get(keyOf(m.repo, m.module));
    if (known === undefined || known.pack.challengeMode === "test-migration") return {};
    return {
      challengeOptions: {
        packageBefore: packageBeforeOf(known, (kind, data) => event("migrator", kind, data)),
      },
    };
  };

  const deps: NightDeps = {
    lessons,
    approvals,
    ...(chat === undefined ? {} : { accountNotice: chatAccountNotifier(env, chat, runDir) }),
    budget,
    clerk: async (night) => {
      const stores = openEffectStores(sunsetPath(["runs", night], env));
      try {
        const records = await listApprovals(approvalStorePath(env));
        const result = await impl.runClerk({
          epoch: night,
          runsRoot: dirname(runDir),
          budgetDir: budgetDir(env),
          eolFile: join(repoRoot, "config", "eol.json"),
          capUsd: config.budget.nightUsd,
          window: {
            start: config.nightly.start,
            end: config.nightly.end,
            timeZone: config.nightly.timezone,
          },
          roster: config.roster.repos.map((r) => ({ repo: r.repo, packs: r.packs })),
          dashboardUrl: dashboardUrlOf(env, config.nightly.dashboardPort ?? DEFAULT_DASHBOARD_PORT),
          approvals: records as never,
          env,
          ...(roleModel === undefined
            ? {}
            : {
                rephrase: (line: string) =>
                  roleModel.ask(
                    "clerk",
                    [
                      "Rewrite this one morning-report line in plain, calm English for the person who owns these repositories. Keep every number exactly. At most 30 words. Answer with the line only.",
                      "",
                      dataBlock("report line", line),
                    ].join("\n"),
                    CLERK_MODEL_TIMEOUT_MS,
                  ),
              }),
          ...(config.nightly.reportIssueRepo === undefined
            ? {}
            : {
                issue: {
                  repo: config.nightly.reportIssueRepo,
                  crew: { epoch: night, agent: "clerk", runDir, ...stores },
                  fetch: doFetch,
                },
              }),
          ...(crewEnv.smtp === undefined
            ? {}
            : {
                email: {
                  crew: { epoch: night, agent: "clerk", runDir, ...stores },
                },
              }),
        });
        // The report files are written; a failed post must not undo them or fail the night.
        if (chat !== undefined) {
          await postChatReport(
            { epoch: night, agent: "clerk", runDir, ...stores },
            result.chat,
            chat,
          );
        }
        return result;
      } finally {
        stores.close();
      }
    },
    // A local read of the request, then one GitHub read of the pull request it names.
    approvalPullRequest: async (repo, module, patchHash) => {
      const review = await approvalReview(
        approvalStorePath(env),
        approvalKey(repo, module, patchHash),
      );
      if (review === undefined) return undefined;
      const pr = await mergeRemote(repo).getPullRequest(review.prNumber);
      return pr.state === "open" ? undefined : pr.state;
    },
    // The same gateway status call the characterizer's `waitForMerge` makes (task 074).
    testPullRequestState: async (repo, pullRequest) => {
      const gateway = githubGateway({
        client: github(repo),
        git,
        base: packFor(repo)?.branch ?? DEFAULT_BASE,
        emit: (kind, data) => event("controller", kind, data),
      });
      return (await gateway.status(pullRequest)).state;
    },
    readOverrides: async (repo) => {
      const [owner, name] = repo.split("/");
      if (owner === undefined || name === undefined) throw new Error("repo must be owner/name");
      const base = packFor(repo)?.branch ?? DEFAULT_BASE;
      const clone = await impl.ensureClone(
        { name: `${owner}__${name}`, url: `https://github.com/${repo}.git`, refresh: true },
        {
          run: git,
          env,
          emit: (e: Omit<CrewEvent, "ts" | "epoch" | "agent">) =>
            event("controller", e.kind, e.data),
        },
      );
      // The base commit of the pull request, as for the module's worktree: never a crew branch.
      const baseCommit = await impl.resolveCommit(clone, `origin/${base}`, git);
      return readOverridesText(git, clone, baseCommit);
    },
    resetWorktree: (input, emitStep) =>
      resetWorktreeForStart(
        input.dir,
        input.baseCommit,
        { repo: input.repo, module: input.module },
        emitStep,
        env,
      ),
    moduleInput: async (m, start) => {
      const [owner, name] = m.repo.split("/");
      if (owner === undefined || name === undefined) throw new Error("repo must be owner/name");
      const entry = packFor(m.repo);
      const base = entry?.branch ?? DEFAULT_BASE;
      const wtOptions = {
        run: git,
        env,
        emit: (e: Omit<CrewEvent, "ts" | "epoch" | "agent">) => event("controller", e.kind, e.data),
      };
      const clone = await impl.ensureClone(
        { name: `${owner}__${name}`, url: `https://github.com/${m.repo}.git`, refresh: true },
        wtOptions,
      );
      const baseCommit = await impl.resolveCommit(clone, `origin/${base}`, git);
      const tree = await impl.prepareWorktree(
        clone,
        {
          repo: `${owner}__${name}`,
          module: m.module,
          attempt: 1,
          baseCommit,
          onDirty: "keep",
          // A new epoch starts the module from the first step at the branch's newest commit; only a
          // restart of this epoch or a carried approval goes on from the worktree as it is. A merged
          // test pull request starts it from the first step in this epoch, at the merge commit.
          epoch,
          ...(m.carried?.awaiting === "approval"
            ? { carriedOver: "its approval was awaited or decided" }
            : {}),
          ...(start?.fromStart === true ? { fromStart: true } : {}),
        },
        wtOptions,
      );
      const packName = m.packs[0] ?? entry?.packs[0];
      if (packName === undefined) throw new Error(`no pack for ${m.repo}`);
      const input: ModuleInput = {
        epoch,
        repo: m.repo,
        module: m.module,
        modulePath: m.path,
        repoPath: clone,
        baseCommit: tree.baseCommit,
        dir: tree.path,
        pack: await loadPack(packName),
        base,
        branch: `sunset/${moduleSlug(m.module)}`,
        moduleType: options.moduleTypes?.get(keyOf(m.repo, m.module)) ?? "jar",
        frozenTests: frozenTestFiles(tree.path, m.path),
        ...(m.carried === undefined ? {} : { carried: m.carried }),
      };
      modules.set(keyOf(m.repo, m.module), input);
      return input;
    },
    pipeline: (durable) => ({
      nightly: config.nightly,
      lessons,
      approvals,
      pullRequest: (repo, prNumber) => mergeRemote(repo).getPullRequest(prNumber),
      manifestStore: { memory: manifestMemory, runDir },
      contexts: {
        codemod: {
          env,
          migrationBefore: async (i) => {
            const known = modules.get(keyOf(i.repo, i.module));
            if (known === undefined) throw new Error(`module ${i.repo}/${i.module} has no input`);
            return snapshotOf(known, (kind, data) => event("codemod", kind, data));
          },
          packageBefore: async (i) => {
            const known = modules.get(keyOf(i.repo, i.module));
            if (known === undefined) throw new Error(`module ${i.repo}/${i.module} has no input`);
            return packageBeforeOf(known, (kind, data) => event("codemod", kind, data))();
          },
        },
        triage: {
          env,
          // Through Tirion a call needs more than the 30 s of the API: Triage waits at least that long.
          ...(usesTirionModel(env) ? { modelTimeoutMs: TIRION_TRIAGE_TIMEOUT_MS } : {}),
          ...(roleModel === undefined
            ? {}
            : {
                model: ({ prompt, actions, signal }) =>
                  roleModel.ask(
                    "triage",
                    `${prompt}\n\nAllowed actions: ${actions.join(", ")}`,
                    // One second inside Triage's own limit, so the call's failure event is written first.
                    (usesTirionModel(env) ? TIRION_TRIAGE_TIMEOUT_MS : MODEL_TIMEOUT_MS) - 1_000,
                    signal,
                  ),
              }),
        },
      },
      characterize: async (repo, module) => {
        const input = modules.get(keyOf(repo.name, module.id));
        const classMajor = input?.pack.checks.classMajor ?? JDK_CLASS_MAJOR[17];
        return impl.characterize(repo, module, {
          epoch,
          runDir,
          emit,
          memory: manifestMemory,
          // The reactor of the measured commit, not of the clone's working tree.
          openIssues: (_module, root) =>
            moduleOpenIssues({
              api: sonarApi,
              projectKey: sonarProjectKey(crewEnv.sonarOrg, repo.name),
              token: crewEnv.sonarToken,
              module,
              reactorPaths: async () => (await readReactor(root)).modules.map((m) => m.path),
              onUnfiltered: (reason) =>
                event("characterizer", "sonar_issues_unfiltered", { module: module.id, reason }),
            }),
          javaHome: jdkHome(8, env),
          targetClassVersion: classMajor,
          localRepo: sunsetPath(["m2"], env),
          // The test-keeper state and worktrees under the same SUNSET_HOME as the rest of the night.
          env,
          git,
          testKeeper: {
            clone: repo.path,
            git,
            gateway: githubGateway({
              client: github(repo.name),
              git,
              base: packFor(repo.name)?.branch ?? DEFAULT_BASE,
              emit: (kind, data) => event("characterizer", kind, data),
            }),
            // The same effect stores as the other agents: the push and the pull request are journaled.
            effects: {
              epoch,
              agent: "characterizer",
              runDir,
              ledger: durable.ledger,
              claims: durable.claims,
            },
            timeoutS: MIGRATOR_TIMEOUT_S,
            maxUsd,
            ...(env.TIRION_CONFIG_SET === undefined ? {} : { configSet: env.TIRION_CONFIG_SET }),
            // Tirion is admitted once per night, before its first run, as for the Migrator.
            run: async (task) => {
              await ensureAdmission();
              return impl.runTirion(worker, task);
            },
          },
          ...(config.nightly.minLineCoverage === undefined
            ? {}
            : { minLineCoverage: config.nightly.minLineCoverage }),
        });
      },
      migrate: async (input) => {
        const admitted = await ensureAdmission();
        return impl.migrate(input, {
          epoch,
          emit,
          worker,
          admission: admitted,
          lessons: lessons.lessonSource({
            epoch,
            repo: input.repo,
            module: input.module,
          }),
          maxAttemptsPerModule: config.nightly.maxAttemptsPerModule,
          maxEnvironmentRetries: config.nightly.maxEnvironmentRetries,
          timeoutS: MIGRATOR_TIMEOUT_S,
          // The fixed cap is the floor: each attempt's cap comes from the budget left when it starts
          // (task 093). The Test Keeper and the characterizer keep the fixed cap.
          maxUsd,
          shareBudget: true,
          env,
          // Tirion builds offline with the JDK of the target, against the crew's own repository.
          javaHome: jdkHome(
            jdkForClassMajor(
              modules.get(keyOf(input.repo, input.module))?.pack.checks.classMajor ??
                JDK_CLASS_MAJOR[17],
            ),
            env,
          ),
          localRepo: sunsetPath(["m2"], env),
          ...(env.TIRION_CONFIG_SET === undefined ? {} : { configSet: env.TIRION_CONFIG_SET }),
          ...migratorChallenge(input),
        });
      },
      gatekeep: (input) => impl.gatekeep(gatekeeperDeps(durable, input.repo, input.module), input),
      // Task 106: a Gitar finding Tirion answered is replied to once, through `effect()`.
      answerFinding: (input) =>
        findingAnswerer({
          ctx: {
            epoch,
            agent: "gatekeeper",
            runDir,
            ledger: durable.ledger,
            claims: durable.claims,
          },
          github: github(input.repo),
          gates,
          env,
        })(input),
      // A finding on removed lines the base commit never had: answered once, nothing resolved.
      answerRemoved: (input) =>
        removedAnswerer({
          ctx: {
            epoch,
            agent: "gatekeeper",
            runDir,
            ledger: durable.ledger,
            claims: durable.claims,
          },
          github: github(input.repo),
          gates,
        })(input),
    }),
  };
  return { deps, budget, runDir };
}
