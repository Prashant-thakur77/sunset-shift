#!/usr/bin/env node
/**
 * The `sunset` command: `night`, `resume` and `status`. There is no option that switches off a check,
 * a gate or the budget: `parseArgs` runs in strict mode, so an unknown flag is an error.
 *
 * Exit codes of `night` and `resume`: 0 when the night ended normally (any mix of end states), 3
 * when another process holds the lease, 1 on an error.
 */
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  buildSandbox,
  missingSandboxMessage,
  type SandboxStatus,
  sandboxRequired,
} from "@sunset-shift/challenger";
import {
  appendEvent,
  awaitNetwork,
  budgetDir,
  budgetFile,
  type CrewConfig,
  type CrewEvent,
  compareCodeUnits,
  type EnvSource,
  ensureStoreKey,
  GITHUB_API_URL,
  type JsonObject,
  loadConfig,
  NetworkOutage,
  type NetworkWatch,
  type NightlyConfig,
  networkWatch,
  nightEnd,
  nightSpentUsd,
  readEvents,
  readJsonLines,
  redact,
  SYSTEM_PROGRAM_PATH,
  sunsetHome,
  sunsetPath,
  systemProgram,
} from "@sunset-shift/core";
import { loadCarryOver } from "./agents/dispatcher.js";
import {
  type NightDeps,
  type NightOptions,
  type NightResult,
  nightStateDir,
  runNight,
} from "./night.js";
import type { ModuleOutcome } from "./pipeline.js";
import {
  RECHECK_USAGE_LINE,
  type RecheckInput,
  recheckUsageProblem,
  runRecheckCommand,
} from "./recheck-command.js";
import { runReportCommand } from "./report-command.js";
import type { Cloner } from "./scan-command.js";
import { runScanWired } from "./scan-wiring.js";
import {
  realNight,
  realReports,
  resolveNightGh,
  SONAR_MCP_URL,
  type WiringOptions,
} from "./wiring.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const EPOCH = /^\d{4}-\d{2}-\d{2}$/;
const SEED = /^\d{1,15}$/;

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_HELD = 3;
export const EXIT_USAGE = 2;

export type Command =
  | {
      name: "night" | "resume";
      epoch: string;
      repos?: string[];
      compressed: boolean;
      /** `--wait-approvals`: a compressed night waits for undecided approvals until its window ends. */
      waitApprovals?: true;
      chaos?: string;
      runsDir?: string;
    }
  | { name: "status"; epoch?: string; runsDir?: string }
  | { name: "report"; epoch: string; postIssue: boolean; runsDir?: string }
  | { name: "scan"; repository: string; json: boolean }
  | { name: "recheck"; repository: string; base: string; head: string; json: boolean };

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

const USAGE = [
  "usage: sunset night --epoch <YYYY-MM-DD> [--repos a,b] [--compressed] [--wait-approvals] [--chaos <seed>] [--runs-dir <dir>]",
  "       sunset resume --epoch <YYYY-MM-DD> [--repos a,b] [--compressed] [--wait-approvals] [--runs-dir <dir>]",
  "       sunset status [--epoch <YYYY-MM-DD>] [--runs-dir <dir>]",
  "       sunset report --epoch <YYYY-MM-DD> [--post-issue] [--runs-dir <dir>]",
  "       sunset scan <repository> [--json]",
  RECHECK_USAGE_LINE,
].join("\n");

function checkEpoch(value: string): string {
  if (!EPOCH.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new UsageError("--epoch must be a date, YYYY-MM-DD");
  }
  return value;
}

/** Parses the command line; unknown flags and missing values are a {@link UsageError}. */
export function parseCommand(argv: readonly string[]): Command {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(
      error instanceof Error ? (error.message.split("\n", 1)[0] ?? "") : "bad arguments",
    );
  }
  const { values, positionals } = parsed;
  const [name, ...rest] = positionals;
  if (name === "scan") {
    if (Object.keys(values).some((key) => key !== "json")) {
      throw new UsageError("scan takes only a repository and --json");
    }
    if (rest.length !== 1) throw new UsageError("scan takes exactly one repository");
    return { name, repository: rest[0] ?? "", json: values.json === true };
  }
  if (name === "recheck") {
    if (Object.keys(values).some((key) => key !== "json" && key !== "base" && key !== "head")) {
      throw new UsageError("recheck takes only a repository, --base, --head and --json");
    }
    if (rest.length !== 1) throw new UsageError("recheck takes exactly one repository");
    const problem = recheckUsageProblem(rest[0], values.base, values.head);
    if (problem !== undefined) throw new UsageError(problem);
    return {
      name,
      repository: rest[0] ?? "",
      base: values.base ?? "",
      head: values.head ?? "",
      json: values.json === true,
    };
  }
  if (values.base !== undefined || values.head !== undefined)
    throw new UsageError("--base and --head belong to recheck");
  if (values.json === true) throw new UsageError("--json belongs to scan or recheck");
  if (rest.length > 0) throw new UsageError(`unexpected argument: ${rest[0] ?? ""}`);
  const runsDir = values["runs-dir"];
  const epoch = values.epoch;
  if (values["post-issue"] === true && name !== "report") {
    throw new UsageError("--post-issue belongs to report");
  }
  if (values["wait-approvals"] === true && name !== "night" && name !== "resume") {
    throw new UsageError("--wait-approvals belongs to night and resume");
  }
  if (name === "report") {
    if (values.compressed === true || values.chaos !== undefined || values.repos !== undefined) {
      throw new UsageError("report takes only --epoch, --post-issue and --runs-dir");
    }
    if (epoch === undefined) throw new UsageError("report needs --epoch");
    return {
      name,
      epoch: checkEpoch(epoch),
      postIssue: values["post-issue"] === true,
      ...(runsDir === undefined ? {} : { runsDir }),
    };
  }
  if (name === "status") {
    if (values.compressed === true || values.chaos !== undefined || values.repos !== undefined) {
      throw new UsageError("status takes only --epoch and --runs-dir");
    }
    return {
      name,
      ...(epoch === undefined ? {} : { epoch: checkEpoch(epoch) }),
      ...(runsDir === undefined ? {} : { runsDir }),
    };
  }
  if (name === "night" || name === "resume") {
    if (epoch === undefined) throw new UsageError(`${name} needs --epoch`);
    if (name === "resume" && values.chaos !== undefined) {
      throw new UsageError("resume takes no --chaos");
    }
    if (values.chaos !== undefined && !SEED.test(values.chaos)) {
      throw new UsageError("--chaos needs a non-negative integer seed");
    }
    const repos = values.repos
      ?.split(",")
      .map((r) => r.trim())
      .filter((r) => r !== "");
    return {
      name,
      epoch: checkEpoch(epoch),
      compressed: values.compressed === true,
      ...(values["wait-approvals"] === true ? { waitApprovals: true as const } : {}),
      ...(repos === undefined || repos.length === 0 ? {} : { repos }),
      ...(values.chaos === undefined ? {} : { chaos: values.chaos }),
      ...(runsDir === undefined ? {} : { runsDir }),
    };
  }
  throw new UsageError(name === undefined ? "no command" : `unknown command: ${name}`);
}

const OPTIONS = {
  epoch: { type: "string" },
  repos: { type: "string" },
  compressed: { type: "boolean" },
  "wait-approvals": { type: "boolean" },
  chaos: { type: "string" },
  "runs-dir": { type: "string" },
  "post-issue": { type: "boolean" },
  json: { type: "boolean" },
  base: { type: "string" },
  head: { type: "string" },
} as const;

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** Replaceable parts, for tests: everything that would reach the network or start work. */
export interface CliHooks {
  env?: EnvSource;
  repoRoot?: string;
  io?: CliIo;
  loadConfig?: (dir: string, env: EnvSource) => Promise<CrewConfig>;
  start?: (
    command: Extract<Command, { name: "night" | "resume" }>,
    config: CrewConfig,
    runsRoot: string,
  ) => Promise<NightResult>;
  /** Starts the chaos monkey for `--chaos`; default: a detached `monkey.ts` child. */
  chaos?: (start: ChaosStart) => void;
  /** The HTTP client of `report --post-issue`; default the global `fetch`. */
  fetch?: typeof fetch;
  /** Sets the Omega store key in `process.env` once; default `ensureStoreKey`. */
  storeKey?: () => ReturnType<typeof ensureStoreKey>;
  /** The cloner of `scan` for a GitHub name; default a shallow `git clone`. */
  scanClone?: Cloner;
  /** Replaces the golden check of `recheck`, for tests. */
  recheck?: RecheckInput["check"];
  /** The git runner of `recheck`, for tests. */
  recheckGit?: RecheckInput["git"];
}

export interface ChaosStart {
  seed: number;
  epoch: string;
  runDir: string;
  repoRoot: string;
  env: EnvSource;
}

/** Whether `pid` is a live chaos monkey: alive, and (where `/proc` exists) running `monkey.ts`. */
export function monkeyAlive(
  pid: number,
  probes: {
    alive?: (pid: number) => void;
    proc?: (pid: number) => string;
    ps?: (pid: number) => string;
  } = {},
): boolean {
  try {
    (probes.alive ?? ((p) => process.kill(p, 0)))(pid);
  } catch {
    return false;
  }
  try {
    const read = probes.proc ?? ((p) => readFileSync(`/proc/${p}/cmdline`, "utf8"));
    return read(pid).includes("monkey.ts");
  } catch {
    // No /proc (macOS): ask `ps` for the command line, by absolute path and with the fixed PATH.
  }
  try {
    return (probes.ps ?? psArgs)(pid).includes("monkey.ts");
  } catch {
    return false;
  }
}

/** `ps` prints one short line for one pid: 5 s and 1 MB are far above that. */
const PS_TIMEOUT_MS = 5_000;
const PS_MAX_BUFFER = 1_000_000;

function psArgs(pid: number): string {
  return execFileSync(systemProgram("ps"), ["-o", "args=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: PS_TIMEOUT_MS,
    maxBuffer: PS_MAX_BUFFER,
    env: { PATH: SYSTEM_PROGRAM_PATH },
  });
}

/**
 * Starts the chaos monkey as a detached child with its own log (`chaos.log`), once per night: a
 * restarted crew finds the pid file of the one still running and starts no second. The monkey stops
 * when the night ends or when the supervisor named by `SUNSET_SUPERVISOR_PID` is gone.
 */
export function startMonkey(start: ChaosStart): void {
  const script = join(start.repoRoot, "packages", "crew", "src", "chaos", "monkey.ts");
  if (!existsSync(script)) throw new Error("the chaos monkey is not installed (monkey.ts)");
  mkdirSync(start.runDir, { recursive: true });
  const pidFile = join(start.runDir, "chaos.pid");
  if (existsSync(pidFile)) {
    const known = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(known) && known > 0 && monkeyAlive(known)) return;
  }
  const supervisor = Number(start.env.SUNSET_SUPERVISOR_PID ?? "");
  const log = openSync(join(start.runDir, "chaos.log"), "a");
  try {
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(start.env))
      if (value !== undefined) env[name] = value;
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        script,
        JSON.stringify({
          seed: start.seed,
          epoch: start.epoch,
          runDir: start.runDir,
          ...(Number.isInteger(supervisor) && supervisor > 0 ? { parentPid: supervisor } : {}),
        }),
      ],
      { cwd: start.repoRoot, env, detached: true, stdio: ["ignore", log, log] },
    );
    child.unref();
    if (child.pid === undefined) throw new Error("the chaos monkey did not start");
    writeFileSync(pidFile, `${child.pid}\n`);
  } finally {
    closeSync(log);
  }
}

const stdio: CliIo = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

/** Whether `target` is `root` or below it, by `path.relative`. */
function isInside(root: string, target: string): boolean {
  // A folder whose own name starts with two dots (`..x`) is refused too, on purpose.
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * The runs folder: `--runs-dir` resolved, accepted only inside the repository root or `SUNSET_HOME`;
 * every path below it is built from this value and a checked epoch.
 */
function runsRootOf(
  command: { runsDir?: string },
  repoRoot: string,
  env: EnvSource = process.env,
): string {
  if (command.runsDir === undefined) return resolve(join(repoRoot, "runs"));
  const dir = resolve(command.runsDir);
  if (!isInside(resolve(repoRoot), dir) && !isInside(resolve(sunsetHome(env)), dir)) {
    throw new UsageError("--runs-dir must be inside the repository root or SUNSET_HOME");
  }
  return dir;
}

/**
 * With `SUNSET_REQUIRE_SANDBOX=1`, a missing build sandbox stops the night before the Scout or any
 * other work: the events say so, then the error ends the command.
 */
export async function requireSandbox(
  epoch: string,
  runDir: string,
  env: EnvSource,
  find: () => Promise<SandboxStatus> = buildSandbox,
): Promise<void> {
  if (!sandboxRequired(env)) return;
  const sandbox = await find();
  if (sandbox.active) return;
  const message = missingSandboxMessage(sandbox.reason);
  for (const [kind, data] of [
    ["build_sandbox", { active: false, reason: sandbox.reason }],
    ["controller.failed", { step: "sandbox", message }],
  ] as const) {
    appendEvent(
      runDir,
      { ts: new Date().toISOString(), epoch, agent: "controller", kind, data: { ...data } },
      env,
    );
  }
  throw new Error(message);
}

/** The services the night cannot do without, at the base addresses the crew's clients use. */
export function crewNetworkWatch(): NetworkWatch {
  return networkWatch({
    services: [
      { name: "GitHub", url: GITHUB_API_URL },
      { name: "SonarQube Cloud", url: SONAR_MCP_URL },
    ],
  });
}

/**
 * Waits for the network before the Scout (task 096): without it the Scout's clones and the pull
 * request checks fail and park repositories. The events go to the controller's log and the runs
 * folder; an outage still open from a killed process goes on without a second event. The wait ends
 * at the window's end too; the night then ends as any night after its window.
 */
export async function waitForNetworkBeforeScout(
  epoch: string,
  runDir: string,
  env: EnvSource,
  nightly: NightlyConfig,
  watch: Pick<NetworkWatch, "look">,
  timing: { lookMs?: number; pollMs?: number } = {},
): Promise<boolean> {
  const stateDir = nightStateDir(epoch, env);
  const write = (kind: string, data: JsonObject): void => {
    const event: CrewEvent = {
      ts: new Date().toISOString(),
      epoch,
      agent: "controller",
      kind,
      data,
    };
    for (const dir of [stateDir, runDir]) appendEvent(dir, event, env);
  };
  const outage = new NetworkOutage(readEvents(stateDir), write, () => new Date());
  const end = nightEnd(epoch, nightly).getTime();
  return awaitNetwork({
    watch,
    outage,
    ...(timing.lookMs === undefined ? {} : { lookMs: timing.lookMs }),
    ...(timing.pollMs === undefined ? {} : { pollMs: timing.pollMs }),
    open: () => Date.now() < end,
    onFailed: (error) =>
      write("controller.failed", {
        step: "network_look",
        message: error instanceof Error ? error.message : "unknown error",
      }),
  });
}

async function startReal(
  command: Extract<Command, { name: "night" | "resume" }>,
  config: CrewConfig,
  runsRoot: string,
  env: EnvSource,
  repoRoot: string,
): Promise<NightResult> {
  const runDir = join(runsRoot, command.epoch);
  await requireSandbox(command.epoch, runDir, env);
  // No network: wait for it before the Scout and the pull request checks, which need it.
  const network = crewNetworkWatch();
  await waitForNetworkBeforeScout(command.epoch, runDir, env, config.nightly, network);
  // Before any work: a night that cannot merge would park every approved module at its last step.
  const gh = resolveNightGh(env, (kind, data) =>
    appendEvent(
      runDir,
      { ts: new Date().toISOString(), epoch: command.epoch, agent: "controller", kind, data },
      env,
    ),
  );
  const wiring: WiringOptions = { epoch: command.epoch, runsDir: runsRoot, repoRoot, gh };
  const reports = await realReports(env, config, wiring, command.repos);
  // The Scout's packaging of each module, so a `pom` parent is known to the pipeline.
  const moduleTypes = new Map<string, string>();
  for (const [repo, report] of Object.entries(reports)) {
    for (const m of report.modules) moduleTypes.set(`${repo}/${m.id}`, m.packaging);
  }
  const real = realNight(env, config, { ...wiring, moduleTypes });
  try {
    const deps: NightDeps = {
      ...real.deps,
      sandbox: buildSandbox,
      network,
      // The controller's own log stays under SUNSET_HOME; this copy is the one in the runs folder.
      onEvent: (event: CrewEvent) => appendEvent(runDir, event, env),
    };
    const options: NightOptions = {
      epoch: command.epoch,
      roster: config.roster,
      nightly: config.nightly,
      budget: config.budget,
      reports,
      compressed: command.compressed,
      ...(command.waitApprovals === true ? { waitApprovals: true } : {}),
      env,
      ...(command.repos === undefined ? {} : { repos: command.repos }),
    };
    return await runNight(options, deps);
  } finally {
    real.budget.close();
  }
}

function summary(result: NightResult): string {
  if (result.status === "held") {
    return `night ${result.epoch}: lease held by pid ${result.holder.pid} on ${result.holder.host}`;
  }
  if (result.status === "restart") {
    const f = result.fault;
    return `night ${result.epoch}: fault stop ${f.stop} after ${f.count} machine faults in a row (${f.message}); restarting`;
  }
  const c = result.counts;
  return (
    `night ${result.epoch}: ${result.reason}; merged ${c.merged}, refused ${c.refused}, ` +
    `parked ${c.parked}, skipped ${c.skipped}, stopped ${c.stopped}, not started ${c.notStarted}`
  );
}

/**
 * Sets `OMEGA_STORE_KEY` in `process.env`, where Omega reads it, before any Omega store is opened:
 * every store of the process is then written and read with one key. A store opened first with Omega's
 * own key file could not be read once the key changed.
 */
function setStoreKey(epoch: string, runDir: string, hooks: CliHooks, env: EnvSource): void {
  const event = (kind: string, data: JsonObject) =>
    appendEvent(
      runDir,
      { ts: new Date().toISOString(), epoch, agent: "controller", kind, data },
      env,
    );
  try {
    const source = (hooks.storeKey ?? ensureStoreKey)();
    event("controller.store_key", { source });
  } catch (error) {
    event("controller.store_key_failed", {
      message: redact(error instanceof Error ? error.message : String(error), env),
    });
    throw error;
  }
}

async function night(
  command: Extract<Command, { name: "night" | "resume" }>,
  hooks: CliHooks,
  env: EnvSource,
  repoRoot: string,
  io: CliIo,
): Promise<number> {
  const config = await (hooks.loadConfig ?? loadConfig)(join(repoRoot, "config"), env);
  const runsRoot = runsRootOf(command, repoRoot, env);
  if (command.chaos !== undefined) {
    // Recorded first; then the chaos monkey (a separate process) starts its seeded kill schedule.
    const runDir = join(runsRoot, command.epoch);
    appendEvent(
      runDir,
      {
        ts: new Date().toISOString(),
        epoch: command.epoch,
        agent: "controller",
        kind: "controller.chaos_seed",
        data: {
          seed: command.chaos,
          faults: "seeded SIGKILLs by the chaos monkey, see chaos.jsonl",
        },
      },
      env,
    );
    try {
      (hooks.chaos ?? startMonkey)({
        seed: Number(command.chaos),
        epoch: command.epoch,
        runDir,
        repoRoot,
        env,
      });
    } catch (error) {
      appendEvent(
        runDir,
        {
          ts: new Date().toISOString(),
          epoch: command.epoch,
          agent: "controller",
          kind: "chaos.monkey_failed",
          data: { message: error instanceof Error ? error.message : "failed" },
        },
        env,
      );
      throw error;
    }
  }
  // Before the night, the chaos stand-in's included, opens any Omega store.
  setStoreKey(command.epoch, join(runsRoot, command.epoch), hooks, env);
  const result = await (hooks.start ?? ((c, cfg, root) => startReal(c, cfg, root, env, repoRoot)))(
    command,
    config,
    runsRoot,
  );
  io.out(`${summary(result)}\n`);
  if (result.status === "held") return EXIT_HELD;
  // 75: `scripts/supervise.sh` starts the night again with the same epoch.
  if (result.status === "restart") return result.exitCode;
  return result.reason === "error" ? EXIT_ERROR : EXIT_OK;
}

function latestEpoch(runsRoot: string): string | undefined {
  if (!existsSync(runsRoot)) return undefined;
  const names = readdirSync(runsRoot).filter((name) => EPOCH.test(name));
  const latest = names.toSorted(compareCodeUnits).at(-1);
  return latest === undefined ? undefined : checkEpoch(latest);
}

function readOutcomes(epoch: string, env: EnvSource): ModuleOutcome[] {
  const dir = sunsetPath(["runs", checkEpoch(epoch), "outcomes"], env);
  if (!existsSync(dir)) return [];
  const out: ModuleOutcome[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    try {
      out.push(JSON.parse(readFileSync(join(dir, name), "utf8")) as ModuleOutcome);
    } catch {
      // an unreadable file is not an end state
    }
  }
  return out.sort(
    (a, b) => compareCodeUnits(a.repo, b.repo) || compareCodeUnits(a.module, b.module),
  );
}

interface Heartbeat {
  inProgress: { module: string; step: string }[];
  spentUsd: number | undefined;
  ts: string;
  /** Since when the night waits for the network (task 096); undefined when it does not. */
  networkLostSince: string | undefined;
  /** Since when the night holds for the model account (task 104); undefined when it does not. */
  accountHeldSince: string | undefined;
}

function lastHeartbeat(runDir: string): Heartbeat | undefined {
  const events = readJsonLines<CrewEvent>(join(runDir, "events.jsonl"));
  const beat = events.findLast((e) => e.kind === "controller.heartbeat");
  if (beat === undefined) return undefined;
  const data = beat.data ?? {};
  const list = Array.isArray(data.inProgress) ? data.inProgress : [];
  const inProgress = list.flatMap((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return [];
    const { module, step } = item as Record<string, unknown>;
    return typeof module === "string" ? [{ module, step: String(step ?? "") }] : [];
  });
  return {
    inProgress,
    spentUsd: typeof data.spentUsd === "number" ? data.spentUsd : undefined,
    ts: beat.ts,
    networkLostSince:
      data.waitingFor === "network" && typeof data.networkLostSince === "string"
        ? data.networkLostSince
        : undefined,
    accountHeldSince:
      data.waitingFor === "model account" && typeof data.accountHeldSince === "string"
        ? data.accountHeldSince
        : undefined,
  };
}

/** Prints the state of an epoch from stored files only; it starts nothing. */
function status(
  command: Extract<Command, { name: "status" }>,
  env: EnvSource,
  repoRoot: string,
  io: CliIo,
): number {
  const runsRoot = runsRootOf(command, repoRoot, env);
  const found = command.epoch ?? latestEpoch(runsRoot);
  if (found === undefined) {
    io.err("no epoch found: there is no run yet\n");
    return EXIT_ERROR;
  }
  const epoch = checkEpoch(found);
  const outcomes = readOutcomes(epoch, env);
  const beat = lastHeartbeat(join(runsRoot, epoch));
  const done = new Set(outcomes.map((o) => `${o.repo}/${o.module}`));
  const lines = [`epoch ${epoch}`, "modules:"];
  if (outcomes.length === 0) lines.push("  none ended");
  for (const o of outcomes) lines.push(`  ${o.repo}/${o.module}: ${o.state} (${o.reason})`);
  lines.push("in progress (last heartbeat):");
  const running = (beat?.inProgress ?? []).filter((p) => !done.has(p.module));
  if (running.length === 0) lines.push("  none");
  for (const p of running) lines.push(`  ${p.module}: ${p.step}`);
  if (beat?.networkLostSince !== undefined) {
    lines.push(`waiting for the network since ${beat.networkLostSince} (heartbeat ${beat.ts})`);
  }
  if (beat?.accountHeldSince !== undefined) {
    lines.push(
      `waiting for the model account since ${beat.accountHeldSince} (heartbeat ${beat.ts})`,
    );
  }
  let spent = beat?.spentUsd;
  try {
    if (existsSync(budgetFile(budgetDir(env), epoch))) spent = nightSpentUsd(budgetDir(env), epoch);
  } catch {
    // The ledger cannot be read: the heartbeat's figure, if any, is the one left.
  }
  lines.push(`budget spent: ${spent === undefined ? "unknown" : `$${spent.toFixed(2)}`}`);
  lines.push("carry-over:");
  const carried = loadCarryOver(epoch, env);
  if (carried.length === 0) lines.push("  none");
  for (const o of carried) {
    lines.push(
      `  ${o.repo}/${o.module}: ${o.retired === true ? "retired" : o.state} (${o.reason})`,
    );
  }
  io.out(`${lines.join("\n")}\n`);
  return EXIT_OK;
}

/**
 * The command name of a command line that failed to parse: the first positional when parsing gets that
 * far, else the first argument that is `scan` or `report` before any other word.
 */
function commandWord(argv: readonly string[]): string | undefined {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true })
      .positionals[0];
  } catch {
    for (const arg of argv) {
      if (arg.startsWith("-")) continue;
      return arg === "scan" || arg === "report" || arg === "recheck" ? arg : undefined;
    }
    return undefined;
  }
}

/** Runs the command line and returns the exit code. Output and errors are redacted. */
export async function main(argv: readonly string[], hooks: CliHooks = {}): Promise<number> {
  const env = hooks.env ?? process.env;
  const raw = hooks.io ?? stdio;
  const io: CliIo = {
    out: (text) => raw.out(redact(text, env)),
    err: (text) => raw.err(redact(text, env)),
  };
  const repoRoot = hooks.repoRoot ?? REPO_ROOT;
  let command: Command;
  try {
    command = parseCommand(argv);
    if (command.name !== "scan" && command.name !== "recheck") runsRootOf(command, repoRoot, env);
  } catch (error) {
    io.err(`${error instanceof Error ? error.message : "bad arguments"}\n${USAGE}\n`);
    // `report` answers a usage error with 2; the other commands keep 1.
    const word = commandWord(argv);
    return word === "report" || word === "scan" || word === "recheck" ? EXIT_USAGE : EXIT_ERROR;
  }
  try {
    // `scan` needs no key, config file, budget, lease or store: it is handled before any is loaded.
    if (command.name === "scan") {
      return await runScanWired({
        repository: command.repository,
        json: command.json,
        env,
        out: raw.out,
        err: raw.err,
        ...(hooks.scanClone === undefined ? {} : { clone: hooks.scanClone }),
      });
    }
    // `recheck` writes only below SUNSET_HOME and needs no key, config, budget or lease.
    if (command.name === "recheck") {
      return await runRecheckCommand({
        repository: command.repository,
        base: command.base,
        head: command.head,
        json: command.json,
        env,
        out: io.out,
        err: io.err,
        ...(hooks.recheck === undefined ? {} : { check: hooks.recheck }),
        ...(hooks.recheckGit === undefined ? {} : { git: hooks.recheckGit }),
      });
    }
    if (command.name === "report") {
      return await runReportCommand({
        epoch: command.epoch,
        postIssue: command.postIssue,
        runsRoot: runsRootOf(command, repoRoot, env),
        repoRoot,
        env,
        ...(hooks.fetch === undefined ? {} : { fetch: hooks.fetch }),
        out: io.out,
        err: io.err,
      });
    }
    return command.name === "status"
      ? status(command, env, repoRoot, io)
      : await night(command, hooks, env, repoRoot, io);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(`sunset ${command.name}: ${message.split("\n", 1)[0] ?? ""}\n`);
    return EXIT_ERROR;
  }
}

/** Longest wait for stdout and stderr to drain before the process exits anyway. */
const FLUSH_LIMIT_MS = 2_000;

interface Flushable {
  write: (chunk: string, callback: () => void) => unknown;
}

/** Resolves once everything written so far has reached the stream, or after {@link FLUSH_LIMIT_MS}. */
async function flushed(streams: readonly Flushable[]): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolveLimit) => {
    timer = setTimeout(resolveLimit, FLUSH_LIMIT_MS);
  });
  const drained = Promise.all(
    streams.map((s) => new Promise<void>((done) => s.write("", () => done()))),
  );
  await Promise.race([drained, limit]);
  clearTimeout(timer);
}

/**
 * Runs the command line, then exits with its code once stdout and stderr are flushed. The night closes
 * what it opened; this is the last guard against a handle that something left open.
 */
export async function runCli(
  argv: readonly string[],
  hooks: CliHooks = {},
  exit: (code: number) => void = (code) => process.exit(code),
  streams: readonly Flushable[] = [process.stdout, process.stderr],
): Promise<void> {
  const code = await main(argv, hooks);
  await flushed(streams);
  exit(code);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli(process.argv.slice(2));
}
