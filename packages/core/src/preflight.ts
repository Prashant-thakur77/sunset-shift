import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { budgetDir, nightSpentUsd } from "./budget.js";
import {
  type BudgetConfig,
  CONFIG_FILES,
  parseBudget,
  parseNightly,
  parseRoster,
} from "./config.js";
import {
  awaitNetwork,
  NETWORK_LOOK_MS,
  NetworkOutage,
  type NetworkWatch,
  networkWatch,
} from "./network.js";
import { epochDate } from "./night.js";
import { type EnvSource, sunsetHome, sunsetPath } from "./paths.js";
import { redact } from "./redact.js";

export type CheckName =
  "toolchain" | "disk" | "tirion" | "sonarqube" | "gitar" | "journal" | "budget";

export const CHECK_NAMES: readonly CheckName[] = [
  "toolchain",
  "disk",
  "tirion",
  "sonarqube",
  "gitar",
  "journal",
  "budget",
];

/** `warn` and `skipped` do not fail the run. */
export type CheckStatus = "pass" | "fail" | "warn" | "skipped";

export interface CheckResult {
  name: CheckName;
  status: CheckStatus;
  /** What was found. For a failure, what is missing. */
  message: string;
  /** The command or page that fixes a failure. */
  fix?: string;
}

export interface CommandOptions {
  timeoutMs: number;
  /** Written to the child's standard input, which is then closed unless `until` is set. */
  input?: string;
  /**
   * Keeps standard input open. Once it returns true for the output so far, the child is stopped
   * and the result reports exit code 0.
   */
  until?: (stdout: string) => boolean;
  /** Added to the inherited environment, or the whole environment with `replaceEnv`. */
  env?: Readonly<Record<string, string>>;
  /** Use `env` alone, inheriting nothing from this process. */
  replaceEnv?: boolean;
  /** Working directory of the child. Default: this process's. */
  cwd?: string;
  /**
   * Per-stream limit in bytes. Past it the child is killed and the result reports exit code
   * `null` with `overflow: true`. Default: unlimited, for the short preflight probes.
   */
  maxOutputBytes?: number;
}

export interface CommandResult {
  /** `null` when the program could not start or was killed. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** True when an output stream passed `maxOutputBytes` and the child was stopped. */
  overflow?: boolean;
  /**
   * True only when the program could not be started at all (`ENOENT`, `EACCES` and the like, from
   * the child's `error` event before it had a process id). A child that started and was then
   * killed never has it.
   */
  spawnError?: boolean;
  /** The signal that ended the child, when something other than this runner killed it. */
  signal?: NodeJS.Signals;
}

export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: CommandOptions,
) => Promise<CommandResult>;

export interface HttpResponse {
  status: number;
  body: unknown;
  timedOut: boolean;
}

export type HttpRunner = (
  url: string,
  options: { headers: Readonly<Record<string, string>>; timeoutMs: number },
) => Promise<HttpResponse>;

export interface PreflightDeps {
  env: EnvSource;
  run: CommandRunner;
  http: HttpRunner;
  nodeVersion: string;
  home: string;
  configDir: string;
  /** Names in a directory; empty when it does not exist. */
  listDir: (path: string) => Promise<string[]>;
  readText: (path: string) => Promise<string>;
  /** Create the folder, create a probe file in it, open it, remove it. */
  probeDir: (path: string) => Promise<void>;
  mkdirp: (path: string) => Promise<void>;
  /** Dollars already spent tonight. */
  spentTonight: () => Promise<number>;
  timeoutMs: number;
  minRemainingUsd: number;
  /**
   * The network watch (task 096): with none of its services reachable, the checks wait for the
   * network first, so a short outage does not fail the GitHub and SonarQube checks.
   */
  network?: Pick<NetworkWatch, "look">;
  /** Real time between two looks while the network is gone; default 30 s. */
  networkLookMs?: number;
  /** Longest wait for the network before the checks run anyway; default 3 h. */
  networkWaitMs?: number;
}

/** Longest wait of the pre-flight for the network; past it the checks run and say what fails. */
export const PREFLIGHT_NETWORK_WAIT_MS = 3 * 60 * 60 * 1000;

export const MIN_DISK_BYTES = 20 * 1024 ** 3;
export const MIN_REMAINING_USD = 1;
export const DEFAULT_TIMEOUT_MS = 20_000;
const MIN_NODE = [22, 18, 0] as const;

export { redact };

function pass(name: CheckName, message: string): CheckResult {
  return { name, status: "pass", message };
}

function fail(name: CheckName, message: string, fix: string): CheckResult {
  return { name, status: "fail", message, fix };
}

function describeFailure(r: CommandResult): string {
  if (r.timedOut) return "timed out";
  if (r.spawnError === true) return "could not be started";
  if (r.overflow === true) return "was stopped past the output limit";
  if (r.signal !== undefined) return `was killed by ${r.signal}`;
  if (r.exitCode === null) return "was killed";
  return `exited ${r.exitCode}`;
}

function ok(r: CommandResult): boolean {
  return !r.timedOut && r.exitCode === 0;
}

function atLeast(version: string, min: readonly number[]): boolean {
  const parts = version.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < min.length; i++) {
    const have = parts[i] ?? 0;
    const need = min[i] ?? 0;
    if (Number.isNaN(have)) return false;
    if (have !== need) return have > need;
  }
  return true;
}

// toolchain

interface ToolProbe {
  label: string;
  file: string;
  args: readonly string[];
  fix: string;
}

const TOOL_PROBES: readonly ToolProbe[] = [
  { label: "git", file: "git", args: ["--version"], fix: "install git" },
  {
    label: "gh",
    file: "gh",
    args: ["--version"],
    fix: "install the GitHub CLI: https://cli.github.com",
  },
  { label: "jq", file: "jq", args: ["--version"], fix: "install jq" },
  {
    label: "Docker daemon",
    file: "docker",
    args: ["info", "--format", "{{.ServerVersion}}"],
    fix: "start Docker: sudo systemctl start docker",
  },
  { label: "Maven", file: "mvn", args: ["-version"], fix: "install Maven, or sdk install maven" },
];

type JdkMajor = 8 | 17 | 21;

/** Pattern of the `java -version` line of each JDK. */
const JDK_VERSION: Readonly<Record<JdkMajor, RegExp>> = {
  8: /version "1\.8\./,
  17: /version "17[."]/,
  21: /version "21[."]/,
};

const JDK_INSTALL: Readonly<Record<JdkMajor, string>> = {
  8: "8.0.432-tem",
  17: "17.0.13-tem",
  21: "21.0.13-tem",
};

/** Whether the roster names a pack that needs JDK 21. An unreadable roster is the Gitar check's business. */
async function rosterNeedsJdk21(deps: PreflightDeps): Promise<boolean> {
  try {
    const roster = parseRoster(await deps.readText(join(deps.configDir, "roster.yml")));
    return roster.repos.some((r) => r.packs.includes("java21"));
  } catch {
    return false;
  }
}

async function findJdk(deps: PreflightDeps, major: JdkMajor): Promise<boolean> {
  const variable = `JAVA${major}_HOME`;
  const fromEnv = deps.env[variable]?.trim();
  if (fromEnv !== undefined && fromEnv !== "") {
    const r = await deps.run(join(fromEnv, "bin", "java"), ["-version"], {
      timeoutMs: deps.timeoutMs,
    });
    const text = `${r.stderr}\n${r.stdout}`;
    return ok(r) && JDK_VERSION[major].test(text);
  }
  const sdkman = deps.env.SDKMAN_DIR?.trim() || join(deps.home, ".sdkman");
  const names = await deps.listDir(join(sdkman, "candidates", "java"));
  const prefix = `${major}.`;
  return names.some((n) => n.startsWith(prefix));
}

export async function checkToolchain(deps: PreflightDeps): Promise<CheckResult> {
  const missing: string[] = [];
  const fixes: string[] = [];
  if (atLeast(deps.nodeVersion, MIN_NODE)) {
    // fine
  } else {
    missing.push(`Node ${MIN_NODE.join(".")}+ (found ${deps.nodeVersion})`);
    fixes.push("install Node 22.18 or newer");
  }
  for (const probe of TOOL_PROBES) {
    const r = await deps.run(probe.file, probe.args, { timeoutMs: deps.timeoutMs });
    if (!ok(r)) {
      missing.push(`${probe.label} (${describeFailure(r)})`);
      fixes.push(probe.fix);
    }
  }
  const needs21 = await rosterNeedsJdk21(deps);
  const majors: readonly JdkMajor[] = needs21 ? [8, 17, 21] : [8, 17];
  for (const major of majors) {
    if (!(await findJdk(deps, major))) {
      missing.push(`JDK ${major}`);
      fixes.push(`sdk install java ${JDK_INSTALL[major]}, or set JAVA${major}_HOME`);
    }
  }
  if (missing.length > 0) {
    return fail("toolchain", `missing: ${missing.join(", ")}`, fixes.join("; "));
  }
  return pass(
    "toolchain",
    needs21
      ? "Node, git, gh, jq, Docker, Maven, JDK 8, JDK 17 and JDK 21 found"
      : "Node, git, gh, jq, Docker, Maven, JDK 8 and JDK 17 found",
  );
}

// disk

export async function checkDisk(deps: PreflightDeps): Promise<CheckResult> {
  const home = sunsetHome(deps.env, deps.home);
  const tmp = deps.env.TMPDIR?.trim() || "/tmp";
  const problems: string[] = [];
  const fixes: string[] = [];
  await deps.mkdirp(home).catch(() => undefined);

  const df = await deps.run("df", ["-Pk", home], { timeoutMs: deps.timeoutMs });
  const line = df.stdout.trim().split("\n").at(-1) ?? "";
  const availableKb = Number(line.trim().split(/\s+/)[3]);
  if (!ok(df) || !Number.isFinite(availableKb)) {
    problems.push(`free space under ${home} could not be read (df ${describeFailure(df)})`);
    fixes.push(`check that ${home} exists and df works`);
  } else if (availableKb * 1024 < MIN_DISK_BYTES) {
    const gb = (availableKb / 1024 ** 2).toFixed(1);
    problems.push(`only ${gb} GB free under ${home}, need 20 GB`);
    fixes.push("free disk space or point SUNSET_HOME at a larger disk");
  }

  const fsType = await deps.run("stat", ["-f", "-c", "%T", tmp], { timeoutMs: deps.timeoutMs });
  if (!ok(fsType)) {
    problems.push(`file system of TMPDIR (${tmp}) could not be read`);
    fixes.push("set TMPDIR to an existing folder on disk");
  } else if (fsType.stdout.trim() === "tmpfs") {
    problems.push(`TMPDIR (${tmp}) is on a tmpfs`);
    fixes.push(`export TMPDIR=${join(home, "tmp")}`);
  }

  if (problems.length > 0) return fail("disk", problems.join("; "), fixes.join("; "));
  return pass("disk", `at least 20 GB free under ${home}; TMPDIR is not on a tmpfs`);
}

// tirion

export const VORTEX_NOT_ENABLED = /Vortex is not enabled for organization/;

/**
 * Why `tirion vortex status` failed: `misconfigured` when it ran and answered about the settings (asking
 * again gives the same answer), `unreachable` when it could not be asked (a timeout, a network or DNS
 * error, an exit with a text nobody knows), which a later try may answer.
 */
export type TirionFailureCause = "misconfigured" | "unreachable";

export interface TirionCheckResult extends CheckResult {
  /** Set on a `fail`. */
  cause?: TirionFailureCause;
  /** The last line of the command's own output, redacted and cut; absent when it printed none. */
  reason?: string;
}

/** The longest reason kept from the command's output. */
export const TIRION_REASON_MAX = 200;

/** Answers about the settings, in lower case: the command ran and the settings are wrong. */
const TIRION_SETTINGS_ANSWERS: readonly string[] = [
  "vortex is off in the settings",
  "no sonarqube connection",
  "no sonarqube project",
];
const TOKEN_REFUSALS: readonly string[] = ["refused", "rejected", "revoked", "invalid", "expired"];

/** Whether the output of `tirion vortex status` is an answer about its settings. */
export function isTirionSettingsAnswer(output: string): boolean {
  return output
    .toLowerCase()
    .split("\n")
    .some(
      (line) =>
        TIRION_SETTINGS_ANSWERS.some((answer) => line.includes(answer)) ||
        (line.includes("token") && TOKEN_REFUSALS.some((word) => line.includes(word))),
    );
}

/**
 * The last non-empty line of the output that is not a `next:` hint, redacted and cut to
 * {@link TIRION_REASON_MAX} characters; `undefined` when there is none.
 */
export function tirionReason(output: string, env: EnvSource): string | undefined {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.toLowerCase().startsWith("next:"));
  const last = lines.at(-1);
  if (last === undefined) return undefined;
  return redact(last, env).slice(0, TIRION_REASON_MAX);
}

/**
 * The Tirion program the crew runs: `TIRION_BIN` when it is set and not empty, else `tirion` from
 * `PATH`. The pre-flight, the worker's Vortex gate and the crew's wiring all use this one rule.
 */
export function tirionProgram(env: EnvSource): string {
  return env.TIRION_BIN?.trim() || "tirion";
}

export async function checkTirion(deps: PreflightDeps): Promise<TirionCheckResult> {
  const program = tirionProgram(deps.env);
  const r = await deps.run(program, ["vortex", "status"], { timeoutMs: deps.timeoutMs });
  if (ok(r)) return pass("tirion", "tirion vortex status is ready");
  const output = `${r.stdout}\n${r.stderr}`;
  if (!r.timedOut && VORTEX_NOT_ENABLED.test(output)) {
    return {
      name: "tirion",
      status: "warn",
      message: "Vortex is not enabled for the organization; the crew runs without Vortex",
    };
  }
  if (r.spawnError === true) {
    // The program could not be started: a setting of this machine, which asking again does not change.
    // A child killed by a signal (the kernel out of memory, say) also has no exit code, but that is a
    // fault of the moment: it stays `unreachable` below and is asked again.
    return {
      ...fail(
        "tirion",
        `tirion vortex status could not be started: ${program} was tried (from TIRION_BIN when set, else PATH)`,
        "set TIRION_BIN to the Tirion program, or put tirion on PATH",
      ),
      cause: "misconfigured",
    };
  }
  const reason = tirionReason(output, deps.env);
  const answered = !r.timedOut && r.exitCode !== null && isTirionSettingsAnswer(output);
  const cause: TirionFailureCause = answered ? "misconfigured" : "unreachable";
  const what = `tirion vortex status ${describeFailure(r)}`;
  return {
    ...fail(
      "tirion",
      reason === undefined ? what : `${what}: ${reason}`,
      answered
        ? "run `tirion vortex status` and fix what it reports"
        : "tirion vortex status could not be asked; check the network and run it again",
    ),
    cause,
    ...(reason === undefined ? {} : { reason }),
  };
}

// sonarqube

export const SONAR_MCP_IMAGE = "mcp/sonarqube";

function mcpMessages(): string {
  const msgs = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "sunset-shift-preflight", version: "0.0.0" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "search_my_sonarqube_projects", arguments: {} },
    },
  ];
  return `${msgs.map((m) => JSON.stringify(m)).join("\n")}\n`;
}

/** The JSON-RPC message with id 2 in the server's output, once a whole line of it has arrived. */
function answerMessage(stdout: string): unknown {
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const msg = JSON.parse(trimmed) as unknown;
      if (field(msg, "id") === 2) return msg;
    } catch {
      // a partial or foreign line
    }
  }
  return undefined;
}

const hasAnswer = (stdout: string): boolean => answerMessage(stdout) !== undefined;

export async function checkSonarqube(deps: PreflightDeps): Promise<CheckResult> {
  const token = deps.env.SONAR_TOKEN?.trim();
  const org = deps.env.SONAR_ORG?.trim();
  const unset = [token ? "" : "SONAR_TOKEN", org ? "" : "SONAR_ORG"].filter((n) => n !== "");
  if (token === undefined || org === undefined || unset.length > 0) {
    return fail("sonarqube", `${unset.join(" and ")} not set`, "set it in .env");
  }
  // The docker client is killed on a timeout but the container is not, so it gets a name
  // and is removed after every run.
  const container = `sunset-preflight-sonar-${randomUUID()}`;
  let r: CommandResult;
  try {
    r = await deps.run(
      "docker",
      [
        "run",
        "--rm",
        "-i",
        "--name",
        container,
        "-e",
        "SONARQUBE_TOKEN",
        "-e",
        "SONARQUBE_ORG",
        SONAR_MCP_IMAGE,
      ],
      {
        timeoutMs: deps.timeoutMs,
        input: mcpMessages(),
        until: hasAnswer,
        env: { SONARQUBE_TOKEN: token, SONARQUBE_ORG: org },
      },
    );
  } finally {
    await deps
      .run("docker", ["rm", "-f", container], { timeoutMs: deps.timeoutMs })
      .catch(() => undefined);
  }
  const fix = `check SONAR_TOKEN and SONAR_ORG, and that docker can run ${SONAR_MCP_IMAGE}`;
  if (r.timedOut) return fail("sonarqube", "the MCP server did not answer in time", fix);
  const answer = answerMessage(r.stdout);
  if (answer === undefined) {
    return fail(
      "sonarqube",
      `the MCP server gave no search_my_sonarqube_projects answer (${describeFailure(r)})`,
      fix,
    );
  }
  const result = field(answer, "result");
  if (field(answer, "error") !== undefined || field(result, "isError") === true) {
    return fail("sonarqube", "search_my_sonarqube_projects returned an error", fix);
  }
  const projects = field(field(result, "structuredContent"), "projects");
  if (!Array.isArray(projects) || projects.length === 0) {
    return fail(
      "sonarqube",
      "search_my_sonarqube_projects lists no project for SONAR_ORG",
      "create or import a project in the SonarQube organization, or use a token that can see one",
    );
  }
  return pass("sonarqube", `MCP server lists ${projects.length} project(s) for SONAR_ORG`);
}

// gitar

const GITAR = /gitar/i;
const API = "https://api.github.com";

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

type GitarFinding = "found" | "none" | "error" | "timeout";

async function repoHasGitar(
  deps: PreflightDeps,
  repo: string,
  headers: Record<string, string>,
): Promise<GitarFinding> {
  const get = (path: string) => deps.http(`${API}${path}`, { headers, timeoutMs: deps.timeoutMs });
  const pulls = await get(`/repos/${repo}/pulls?state=all&per_page=5`);
  if (pulls.timedOut) return "timeout";
  if (pulls.status < 200 || pulls.status >= 300) return "error";
  for (const pull of asArray(pulls.body)) {
    const number = field(pull, "number");
    const sha = str(field(field(pull, "head"), "sha"));
    if (typeof number !== "number") continue;
    const requests = [
      sha === "" ? undefined : get(`/repos/${repo}/commits/${sha}/check-runs`),
      get(`/repos/${repo}/issues/${number}/comments`),
      get(`/repos/${repo}/pulls/${number}/reviews`),
    ];
    const [checks, comments, reviews] = await Promise.all(requests);
    if (checks?.timedOut || comments?.timedOut || reviews?.timedOut) return "timeout";
    for (const run of asArray(field(checks?.body, "check_runs"))) {
      const app = field(run, "app");
      if (GITAR.test(str(field(app, "slug"))) || GITAR.test(str(field(app, "name"))))
        return "found";
    }
    for (const item of [...asArray(comments?.body), ...asArray(reviews?.body)]) {
      if (GITAR.test(str(field(field(item, "user"), "login")))) return "found";
    }
  }
  return "none";
}

/**
 * GitHub has no API a user token can call to list the installations of an app on a repository
 * (that needs the app's own JWT). So the check looks for evidence: a Gitar check run, comment or
 * review on one of the last five pull requests.
 */
export async function checkGitar(deps: PreflightDeps): Promise<CheckResult> {
  const token = deps.env.GITHUB_TOKEN?.trim();
  if (token === undefined || token === "") {
    return fail("gitar", "GITHUB_TOKEN is not set", "set GITHUB_TOKEN in .env");
  }
  let repos: string[];
  try {
    const roster = parseRoster(await deps.readText(join(deps.configDir, "roster.yml")));
    repos = roster.repos.map((r) => r.repo);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unreadable";
    return fail("gitar", `roster not usable: ${reason}`, "fix config/roster.yml");
  }
  if (repos.length === 0) {
    return fail("gitar", "the roster has no repositories", "add repositories to config/roster.yml");
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const unconfirmed: string[] = [];
  const problems: string[] = [];
  for (const repo of repos) {
    const finding = await repoHasGitar(deps, repo, headers);
    if (finding === "none") unconfirmed.push(repo);
    else if (finding === "error") problems.push(`${repo}: GitHub API refused the request`);
    else if (finding === "timeout") problems.push(`${repo}: GitHub API timed out`);
  }
  if (problems.length > 0) {
    return fail(
      "gitar",
      problems.join("; "),
      "check GITHUB_TOKEN can read the repositories, then retry",
    );
  }
  if (unconfirmed.length > 0) {
    return fail(
      "gitar",
      `not confirmed: no Gitar check run, comment or review on recent pull requests of ${unconfirmed.join(", ")}`,
      `check by hand: open https://github.com/<owner>/<repo>/settings/installations for each of ${unconfirmed.join(", ")} and confirm the Gitar app is listed; then open a pull request and wait for a Gitar review`,
    );
  }
  return pass("gitar", `Gitar activity found on every roster repository (${repos.length})`);
}

// journal

export async function checkJournal(deps: PreflightDeps): Promise<CheckResult> {
  const configured = deps.env.OMEGA_TOOL_JOURNAL_DIR?.trim();
  const dir =
    configured !== undefined && configured !== ""
      ? resolve(configured)
      : sunsetPath(["journal"], deps.env);
  try {
    await deps.probeDir(dir);
  } catch {
    return fail(
      "journal",
      `journal directory ${dir} is not writable or cannot be opened`,
      `mkdir -p ${dir} && chmod u+rwx ${dir}, or set OMEGA_TOOL_JOURNAL_DIR`,
    );
  }
  return pass("journal", `journal directory ${dir} is writable`);
}

// budget

export async function checkBudget(deps: PreflightDeps): Promise<CheckResult> {
  const file = join(deps.configDir, "budget.json");
  let budget: BudgetConfig;
  try {
    budget = parseBudget(await deps.readText(file), file, deps.env);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unreadable";
    return fail(
      "budget",
      reason,
      "set nightUsd and repoUsd in config/budget.json, or NIGHT_BUDGET_USD and REPO_BUDGET_USD",
    );
  }
  let spent: number;
  try {
    spent = await deps.spentTonight();
  } catch {
    return fail(
      "budget",
      "tonight's spending could not be read",
      "check config/nightly.json and the budget ledger under SUNSET_HOME/budget",
    );
  }
  const remaining = budget.nightUsd - spent;
  if (remaining <= deps.minRemainingUsd) {
    return fail(
      "budget",
      `$${remaining.toFixed(2)} left tonight, need more than $${deps.minRemainingUsd.toFixed(2)}`,
      "raise NIGHT_BUDGET_USD or nightUsd in config/budget.json",
    );
  }
  return pass("budget", `$${remaining.toFixed(2)} left tonight of $${budget.nightUsd.toFixed(2)}`);
}

// run

const CHECKS: Record<CheckName, (deps: PreflightDeps) => Promise<CheckResult>> = {
  toolchain: checkToolchain,
  disk: checkDisk,
  tirion: checkTirion,
  sonarqube: checkSonarqube,
  gitar: checkGitar,
  journal: checkJournal,
  budget: checkBudget,
};

export interface PreflightOptions {
  skip?: readonly CheckName[];
}

export async function runPreflight(
  deps: PreflightDeps,
  options: PreflightOptions = {},
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const name of CHECK_NAMES) {
    if (options.skip?.includes(name)) {
      results.push({ name, status: "skipped", message: "skipped on request" });
      continue;
    }
    try {
      results.push(await CHECKS[name](deps));
    } catch {
      results.push(fail(name, "the check crashed", "run it again and report the problem"));
    }
  }
  return results;
}

export function exitCodeFor(results: readonly CheckResult[]): 0 | 1 {
  return results.some((r) => r.status === "fail") ? 1 : 0;
}

export function formatText(results: readonly CheckResult[]): string {
  const lines = results.map((r) => {
    const tag = r.status.toUpperCase().padEnd(7);
    const head = `${tag} ${r.name}: ${r.message}`;
    return r.fix === undefined ? head : `${head}\n        fix: ${r.fix}`;
  });
  const failed = results.filter((r) => r.status === "fail").length;
  lines.push(failed === 0 ? "Pre-flight passed." : `Pre-flight failed: ${failed} check(s).`);
  return `${lines.join("\n")}\n`;
}

export interface Parsed {
  json: boolean;
  skip: CheckName[];
  error?: string;
}

export function parseArgs(argv: readonly string[]): Parsed {
  const parsed: Parsed = { json: false, skip: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--skip") {
      const value = argv[++i];
      if (value === undefined || !(CHECK_NAMES as readonly string[]).includes(value)) {
        return { ...parsed, error: `--skip needs one of: ${CHECK_NAMES.join(", ")}` };
      }
      parsed.skip.push(value as CheckName);
    } else {
      return { ...parsed, error: `unknown argument: ${String(arg)}` };
    }
  }
  return parsed;
}

export interface Output {
  out: (text: string) => void;
  err: (text: string) => void;
}

export async function main(
  argv: readonly string[],
  deps: PreflightDeps,
  io: Output,
): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.error !== undefined) {
    io.err(`${parsed.error}\n`);
    return 1;
  }
  if (parsed.skip.length > 0 && deps.env.CI_NIGHT === "1") {
    io.err("--skip is refused when CI_NIGHT=1\n");
    return 1;
  }
  for (const name of parsed.skip) {
    io.err(`warning: skipping the ${name} check\n`);
  }
  if (deps.network !== undefined) {
    const end = Date.now() + (deps.networkWaitMs ?? PREFLIGHT_NETWORK_WAIT_MS);
    const outage = new NetworkOutage(
      [],
      (kind, data) => {
        const services = Array.isArray(data.services) ? data.services.join(" and ") : "";
        io.err(
          kind.endsWith("lost")
            ? `the network is gone (${services} cannot be reached); waiting for it\n`
            : "the network is back\n",
        );
      },
      () => new Date(),
    );
    await awaitNetwork({
      watch: deps.network,
      outage,
      lookMs: deps.networkLookMs ?? NETWORK_LOOK_MS,
      pollMs: Math.min(1_000, deps.networkLookMs ?? NETWORK_LOOK_MS),
      open: () => Date.now() < end,
      onFailed: () => io.err("the network watch failed; the checks run now\n"),
    });
  }
  const results = await runPreflight(deps, { skip: parsed.skip });
  const text = parsed.json
    ? `${JSON.stringify({ ok: exitCodeFor(results) === 0, checks: results }, null, 2)}\n`
    : formatText(results);
  io.out(redact(text, deps.env));
  return exitCodeFor(results);
}

// real dependencies

export const runCommand: CommandRunner = (file, args, options) =>
  new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    // A decoder keeps a multibyte character that is split over two chunks whole.
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    let timedOut = false;
    let overflow = false;
    let settled = false;
    const finish = (
      exitCode: number | null,
      ended: { spawnError?: true; signal?: NodeJS.Signals } = {},
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdout += outDecoder.end();
      stderr += errDecoder.end();
      resolvePromise({
        exitCode,
        stdout,
        stderr,
        timedOut,
        ...(overflow ? { overflow } : {}),
        ...ended,
      });
    };
    const limit = options.maxOutputBytes ?? Number.POSITIVE_INFINITY;
    const child = spawn(file, [...args], {
      env: options.replaceEnv === true ? { ...options.env } : { ...process.env, ...options.env },
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      stdio: ["pipe", "pipe", "pipe"],
      // Its own process group, so the whole tree can be stopped.
      detached: true,
    });
    const killGroup = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
      finish(null);
    }, options.timeoutMs);
    const overflowed = () => {
      overflow = true;
      killGroup();
      finish(null);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      stdout += outDecoder.write(chunk);
      if (stdoutBytes > limit) {
        overflowed();
        return;
      }
      if (options.until?.(stdout) === true) {
        killGroup();
        finish(0);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      stderr += errDecoder.write(chunk);
      if (stderrBytes > limit) overflowed();
    });
    // Without a process id the program never started (ENOENT, EACCES, ...); an `error` after the
    // start (a failed kill, say) is not a failed start.
    child.on("error", () => finish(null, child.pid === undefined ? { spawnError: true } : {}));
    child.on("close", (code, signal) =>
      finish(code, code === null && signal !== null ? { signal } : {}),
    );
    child.stdin.on("error", () => undefined);
    if (options.until === undefined) child.stdin.end(options.input ?? "");
    else child.stdin.write(options.input ?? "");
  });

export const fetchJson: HttpRunner = async (url, options) => {
  try {
    const res = await fetch(url, {
      headers: options.headers,
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    const body: unknown = await res.json().catch(() => null);
    return { status: res.status, body, timedOut: false };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { status: 0, body: null, timedOut };
  }
};

export function defaultDeps(
  env: EnvSource = process.env,
  root: string = resolve(fileURLToPath(new URL("../../..", import.meta.url))),
): PreflightDeps {
  return {
    env,
    run: runCommand,
    http: fetchJson,
    nodeVersion: process.version,
    home: homedir(),
    configDir: join(root, "config"),
    listDir: (path) => readdir(path).catch(() => []),
    readText: (path) => readFile(path, "utf8"),
    mkdirp: async (path) => {
      await mkdir(path, { recursive: true });
    },
    probeDir: async (path) => {
      await mkdir(path, { recursive: true });
      const probe = join(path, `.preflight-${process.pid}`);
      const handle = await open(probe, "a+");
      await handle.close();
      await rm(probe, { force: true });
    },
    spentTonight: async () => {
      // The same ledger `openBudget` writes: spent plus open reservations of tonight's epoch.
      const nightlyFile = join(root, "config", CONFIG_FILES.nightly);
      const night = parseNightly(await readFile(nightlyFile, "utf8"), nightlyFile);
      return nightSpentUsd(budgetDir(env), epochDate(new Date(), night));
    },
    timeoutMs: DEFAULT_TIMEOUT_MS,
    minRemainingUsd: MIN_REMAINING_USD,
    network: networkWatch(),
  };
}

/* v8 ignore start */
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), defaultDeps(), {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.stderr.write("pre-flight crashed\n");
      process.exitCode = 1;
    },
  );
}
/* v8 ignore stop */
