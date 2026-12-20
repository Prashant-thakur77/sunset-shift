/**
 * The real dependencies of a night: every agent's context built from `packages/core` config and the
 * environment. Nothing connects while the dependencies are built; a client opens its connection at
 * its first call. A required variable that is missing is an error that names the variable and never
 * shows a value (`readEnv`, `jdkHome`). See `docs/deviations.md`, 016, for what is not wired.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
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
  type EnvSource,
  type GatesConfig,
  listApprovals,
  moduleSlug,
  openBudget,
  openEffectStores,
  parseGates,
  readEnv,
  runCommand,
  sunsetPath,
  systemProgram,
} from "@sunset-shift/core";
import { runMergeSaga } from "@sunset-shift/saga";
import {
  type Admission,
  collectTemplates,
  createGitRunner,
  dataBlock,
  ensureClone,
  GithubClient,
  GithubMergeRemote,
  type GitRunner,
  prepareWorktree,
  pushTemplates,
  requireAdmitted,
  resolveCommit,
  runAdmitTrial,
  runTirion,
  SonarApi,
  SonarGate,
  smokeCaps,
  vortexGate,
} from "@sunset-shift/tools";
import { characterize } from "./agents/characterizer.js";
import { runClerk } from "./agents/clerk.js";
import { type GatekeeperDeps, gatekeep, gitarGateFn, sonarGateFn } from "./agents/gatekeeper.js";
import { migrate } from "./agents/migrator.js";
import { type ScoutReport, scout } from "./agents/scout.js";
import { MODEL_TIMEOUT_MS } from "./agents/triage.js";
import { chatApprovalNotifier, chatOptionsFor, postChatReport } from "./chat-wiring.js";
import { LessonMemory } from "./learning/memory.js";
import type { NightDeps } from "./night.js";
import { readOverridesText } from "./overrides.js";
import { type ModuleInput, storeApprovals } from "./pipeline.js";
import { JDK_CLASS_MAJOR, jdkForClassMajor, jdkHome, loadPack } from "./recipes/pack.js";
import { CLERK_MODEL_TIMEOUT_MS, createRoleModel } from "./role-model.js";
import {
  baseSnapshot,
  type Emit,
  gatekeeperChallenge,
  githubGateway,
  workerReleaseGate,
} from "./wiring-gates.js";

/** Where the repository root is: three levels above `packages/crew/src`. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Tirion's own `--timeout` for one Migrator attempt, in seconds. */
export const MIGRATOR_TIMEOUT_S = 1800;
/** `gh api` answers in seconds; 60 s covers a slow merge call, and its JSON is far below 8 MiB. */
const GH_TIMEOUT_MS = 60_000;
const GH_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** The main branch the pull requests go to when the roster names none. */
const DEFAULT_BASE = "main";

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
  /** The `gh` executable; default the one `systemProgram` finds. */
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

/** The SonarQube project of a repository: `<organization>_<owner>_<name>`. */
export function sonarProjectKey(organization: string, repo: string): string {
  return `${organization}_${repo.replace("/", "_")}`;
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
  const reports: Record<string, ScoutReport> = {};
  for (const entry of config.roster.repos) {
    if (only !== undefined && !only.includes(entry.repo)) continue;
    const [owner, name] = entry.repo.split("/");
    try {
      const clone = await impl.ensureClone(
        { name: `${owner}__${name}`, url: `https://github.com/${entry.repo}.git`, refresh: true },
        {
          run: git,
          env,
          emit: (e) =>
            emit({
              ts: new Date().toISOString(),
              epoch: options.epoch,
              agent: "scout",
              ...e,
            }),
        },
      );
      reports[entry.repo] = await impl.scout(
        {
          name: entry.repo,
          path: clone,
          sonar: { projectKey: sonarProjectKey(crewEnv.sonarOrg, entry.repo) },
        },
        { epoch: options.epoch, emit, api },
      );
    } catch (error) {
      emit({
        ts: new Date().toISOString(),
        epoch: options.epoch,
        agent: "scout",
        kind: "scout.failed",
        repo: entry.repo,
        data: { message: describe(error) },
      });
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
  const tirionCommand = env.TIRION_BIN?.trim() || "tirion";
  const git = options.git ?? createGitRunner({ env, tokenVariable: "GITHUB_TOKEN" });
  // Reading a commit's files into a folder is a checkout of the whole repository: it gets its own
  // limit (5 minutes), not the 60 s of an ordinary git call. Its output is a few bytes.
  const snapshotGit =
    options.git ??
    createGitRunner({ env, tokenVariable: "GITHUB_TOKEN", timeoutMs: SNAPSHOT_TIMEOUT_MS });
  const impl = { ...REAL_IMPL, ...options.impl };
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
    })();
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
  const maxUsd = config.budget.repoUsd / (config.nightly.maxAttemptsPerModule * 2);

  /** The module's `test-migration` snapshot: its base commit's, read through git. */
  const snapshotOf = (input: ModuleInput, emit: Emit) =>
    baseSnapshot({
      runDir,
      module: input.module,
      git: snapshotGit,
      repoPath: input.repoPath,
      baseCommit: input.baseCommit,
      env,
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
    });
    const deps: GatekeeperDeps = {
      ctx,
      github: client,
      gates,
      sonar: sonarGateFn(sonar, gates),
      gitar: gitarGateFn(client, gates),
      reattempt: async (name, evidence) => {
        event("gatekeeper", "reattempt_recorded", { module: name, refusals: evidence.length });
      },
      merge: async (m) => {
        const remote = new GithubMergeRemote({
          repo,
          run: async (args) => {
            const result = await run(options.gh ?? systemProgram("gh"), args, {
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
      const gatekeeperEmit: Emit = (kind, data) => event("gatekeeper", kind, data);
      const targetJavaHome = jdkHome(jdkForClassMajor(input.pack.checks.classMajor), env);
      // The Challenger step on the head commit runs in the pack's mode: `test-migration` for the
      // junit5 pack, the default Challenger otherwise.
      deps.challenge = gatekeeperChallenge({
        module,
        dir: input.dir,
        runDir,
        challengeMode: input.pack.challengeMode,
        before: () => snapshotOf(input, gatekeeperEmit),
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
        baseCommit: input.baseCommit,
        javaHome: targetJavaHome,
        emit: gatekeeperEmit,
        ...(options.releaseGate === undefined ? {} : { gate: options.releaseGate }),
      });
    }
    return deps;
  };

  const deps: NightDeps = {
    lessons,
    approvals,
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
    moduleInput: async (m) => {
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
        { repo: `${owner}__${name}`, module: m.module, attempt: 1, baseCommit, onDirty: "keep" },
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
      contexts: {
        codemod: {
          env,
          migrationBefore: async (i) => {
            const known = modules.get(keyOf(i.repo, i.module));
            if (known === undefined) throw new Error(`module ${i.repo}/${i.module} has no input`);
            return snapshotOf(known, (kind, data) => event("codemod", kind, data));
          },
        },
        triage: {
          env,
          ...(roleModel === undefined
            ? {}
            : {
                model: ({ prompt, actions, signal }) =>
                  roleModel.ask(
                    "triage",
                    `${prompt}\n\nAllowed actions: ${actions.join(", ")}`,
                    // One second inside Triage's own limit, so the call's failure event is written first.
                    MODEL_TIMEOUT_MS - 1_000,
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
          memory: createManifestMemory(sunsetPath(["memory", "manifests.json"], env)),
          javaHome: jdkHome(8, env),
          targetClassVersion: classMajor,
          localRepo: sunsetPath(["m2"], env),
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
          maxUsd,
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
        });
      },
      gatekeep: (input) => impl.gatekeep(gatekeeperDeps(durable, input.repo, input.module), input),
    }),
  };
  return { deps, budget, runDir };
}
