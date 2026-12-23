/**
 * Runs Maven with an argument array (no shell), a chosen JAVA_HOME, a time limit and a local
 * repository under SUNSET_HOME. Test counts come only from Surefire XML written by this run; old
 * reports are deleted first and reports older than the start are ignored. Every run goes through the
 * file sandbox of `sandbox.ts` when this machine has one.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, relative } from "node:path";
import { compareCodeUnits, type EnvSource, redact, sunsetPath } from "@sunset-shift/core";
import {
  isReadableReport,
  type ReportFile,
  readFailureCauses,
  readReportFailures,
  reportClass,
  type SurefireFailure,
  unreadableSummary,
} from "./failure-text.js";
import { toPosix } from "./inventory.js";
import {
  confirmEnvironmentCause,
  ENVIRONMENT_TEXTS,
  environmentCause,
  javaToolOptions,
  type MachineProbe,
  withRunDir,
} from "./run-dir.js";
import { buildSandbox, planSandbox, type SandboxStatus, sandboxArgs } from "./sandbox.js";
import { readSurefireReports, type TestResults } from "./surefire.js";

export { errorEnvironmentCause } from "./run-dir.js";

export interface MavenOptions {
  cwd: string;
  /** Goals and properties, for example `["test"]`. */
  args: readonly string[];
  javaHome: string;
  timeoutMs: number;
  /** Default `SUNSET_HOME/m2`. */
  localRepo?: string;
  offline?: boolean;
  /**
   * Run with `-s` and `-gs` on an empty settings file (`emptySettingsFile`), so no `<server>`
   * credentials of any `settings.xml` reach a repository the build's own pom declares. Set for every
   * online build of untrusted code.
   */
  noCredentials?: boolean;
  /** Maven executable, default `mvn` on PATH. */
  command?: string;
  /** Characters of console output kept in `outputTail`, default 8000. */
  tailChars?: number;
  /** Confirms a machine failure the console names; default the real disk and memory. */
  probe?: MachineProbe;
  /** The build sandbox; default the one `buildSandbox` finds once per process. */
  sandbox?: SandboxStatus;
  /** Folders besides `SUNSET_HOME` the worktree may be in (a caller's temporary test folder). */
  sandboxRoots?: readonly string[];
  /**
   * JVM options added to `JAVA_TOOL_OPTIONS` after the `java.io.tmpdir` one, for Maven and every JVM
   * it forks (a coverage agent for a project that sets its own `argLine`). Already quoted for the JVM.
   */
  extraJvmOptions?: string;
  /**
   * Further files or folders mounted read-only in the build sandbox, for input that lies below a
   * hidden folder (a recipe pack in the repository below the home folder). Refused, as for any
   * mount, when one contains a hidden folder or does not exist.
   */
  readable?: readonly string[];
}

export interface MavenResult {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  reportFiles: string[];
  results: TestResults;
  /**
   * Root cause of each failed test of `results`, by the same key (`failure-text.ts`). Repository
   * text: redact and fence it before a model sees it.
   */
  failureCauses?: Record<string, string>;
  /** Last part of the console output, kept as evidence only. */
  outputTail: string;
  /**
   * Set when the build failed, the console names a machine failure (`Disk quota exceeded` and the
   * like) and a probe of the machine confirmed it. A phrase alone is a normal build failure.
   */
  environmentCause?: string;
}

export type MavenRunner = (options: MavenOptions) => Promise<MavenResult>;

/**
 * Maven ran, but a Surefire report cannot be parsed (cut off or empty). It is never read as a pass:
 * the run is an error, as before. It keeps what the run did and every failure that can be read,
 * one entry per unreadable report included, so the failure can be explained.
 */
export class UnreadableReportError extends Error {
  override readonly name = "UnreadableReportError";
  constructor(
    readonly build: Omit<MavenResult, "results" | "failureCauses">,
    readonly failures: SurefireFailure[],
  ) {
    super(
      unreadableSummary(build.exitCode, failures, build.timedOut) ??
        "Maven ran, but a test report cannot be read",
    );
  }
}

/** `<prefix>: <message>` for a build that did not run; an unreadable report's own text, as it ran. */
export function buildErrorText(error: Error, prefix = "Maven could not run"): string {
  return error instanceof UnreadableReportError ? error.message : `${prefix}: ${error.message}`;
}

/**
 * The collected reports with their file names, and for each unreadable one the `<class>.txt`
 * report beside it when it exists.
 */
export async function loadReportFiles(
  root: string,
  reports: { files: readonly string[]; xml: readonly string[] },
): Promise<ReportFile[]> {
  const out: ReportFile[] = [];
  for (const [i, xml] of reports.xml.entries()) {
    const file = reports.files[i] ?? "";
    if (isReadableReport(xml) || file === "") {
      out.push({ file, xml });
      continue;
    }
    const txtPath = join(root, dirname(file), `${reportClass(file)}.txt`);
    const txt = await readFile(txtPath, "utf8").catch(() => undefined);
    out.push(txt === undefined ? { file, xml } : { file, xml, txt });
  }
  return out;
}

const TAIL = 8000;
const MAX_PHRASE = Math.max(...ENVIRONMENT_TEXTS.map((t) => t.length));
const SKIP = new Set([".git", "node_modules", "src"]);
/** Folders directly below `target` that hold copies of test data or sources, never reports. */
const isDataDir = (name: string): boolean =>
  name === "classes" || name === "test-classes" || name.startsWith("generated-");

/**
 * Every `TEST-*.xml` anywhere below `dir` (a `target` folder): the POM may set `reportsDirectory`
 * to a folder of its own. Directory names are read in code-unit order.
 */
async function findReportFiles(dir: string, out: string[] = [], top = true): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => compareCodeUnits(a.name, b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!(top && isDataDir(entry.name))) await findReportFiles(full, out, false);
    } else if (entry.isFile() && /^TEST-.*\.xml$/.test(entry.name)) out.push(full);
  }
  return out;
}

/**
 * Surefire XML written at or after `since` (ms) anywhere below a `target` folder under `root`.
 * Reports of the same class in two folders all count.
 */
export async function collectReports(
  root: string,
  since = 0,
): Promise<{ files: string[]; xml: string[] }> {
  const files: string[] = [];
  const xml: string[] = [];
  for (const target of (await findTargetDirs(root)).sort(compareCodeUnits)) {
    for (const full of await findReportFiles(target)) {
      if ((await stat(full)).mtimeMs + 2000 < since) continue;
      files.push(toPosix(relative(root, full)));
      xml.push(await readFile(full, "utf8"));
    }
  }
  return { files, xml };
}

/** Every `target` directory below `root` (root and sub-modules), not descending into one. */
export async function findTargetDirs(
  root: string,
  out: string[] = [],
  dir = root,
): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.name === "target") out.push(full);
    else await findTargetDirs(root, out, full);
  }
  return out;
}

/** The whole text of the empty settings file: no servers, mirrors, proxies or profiles. */
export const EMPTY_SETTINGS =
  '<?xml version="1.0" encoding="UTF-8"?>\n<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0"/>\n';

/**
 * Writes `SUNSET_HOME/maven/empty-settings.xml` unless it already holds exactly
 * {@link EMPTY_SETTINGS}, through a temporary file and a rename, and returns its real path (the
 * path the sandbox mounts). Repeatable: a crash leaves the old file or the new one, never half.
 */
export async function emptySettingsFile(env: EnvSource = process.env): Promise<string> {
  const path = sunsetPath(["maven", "empty-settings.xml"], env);
  const current = await readFile(path, "utf8").catch(() => undefined);
  if (current !== EMPTY_SETTINGS) {
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, EMPTY_SETTINGS, { mode: 0o644 });
    await rename(temporary, path);
  }
  return realpath(path);
}

export const runMaven: MavenRunner = async (options) => {
  // Stale reports or class files from an earlier build, in any module, must never count. This
  // removes local build output only, not a write to a remote, so it does not go through effect().
  for (const dir of await findTargetDirs(options.cwd))
    await rm(dir, { recursive: true, force: true });
  const localRepo = options.localRepo ?? sunsetPath(["m2"]);
  const settings = options.noCredentials === true ? await emptySettingsFile() : undefined;
  const args = [
    "-B",
    "--no-transfer-progress",
    ...(options.offline ? ["-o"] : []),
    ...(settings === undefined ? [] : ["-s", settings, "-gs", settings]),
    `-Dmaven.repo.local=${localRepo}`,
    // A file the crew's setup put into the repository is not a fault of the module: no licence check.
    "-Drat.skip=true",
    ...options.args,
  ];
  // The run directory goes away after the run, also after a failure or a timeout.
  const sandbox = options.sandbox ?? (await buildSandbox());
  const readable = [...(settings === undefined ? [] : [settings]), ...(options.readable ?? [])];
  return withRunDir("maven-runs", async (runDir) => {
    const env = await buildEnv(runDir, options.javaHome, { realJdk: sandbox.active });
    const program = options.command ?? "mvn";
    // Every run, online and offline, goes through the file sandbox when this machine has one;
    // without it the build runs as before and the night says so once (`build_sandbox`).
    const launch: Launch = sandbox.active
      ? {
          command: sandbox.command,
          args: sandboxArgs({
            ...(await planSandbox({
              bwrap: sandbox.command,
              program,
              args,
              cwd: options.cwd,
              javaHome: env.JAVA_HOME ?? options.javaHome,
              localRepo,
              runDir,
              path: env.PATH ?? "",
              // The empty settings file lies below the hidden SUNSET_HOME: mounted read-only.
              ...(readable.length === 0 ? {} : { readable }),
              ...(options.sandboxRoots === undefined ? {} : { allowedRoots: options.sandboxRoots }),
            })),
            statusFd: STATUS_FD,
          }),
          sandboxed: true,
        }
      : { command: program, args, sandboxed: false };
    // Maven, the JVMs Surefire forks and everything else Maven starts inherit this variable. The
    // JVM prints a `Picked up` line on stderr; only the console tail sees it, no parser does.
    return spawnMaven(options, launch, {
      ...env,
      JAVA_TOOL_OPTIONS: [javaToolOptions(env.TMPDIR ?? runDir), options.extraJvmOptions]
        .filter((o): o is string => o !== undefined && o !== "")
        .join(" "),
    });
  });
};

/** What is started: Maven itself, or `bwrap` around it. */
interface Launch {
  command: string;
  args: string[];
  sandboxed: boolean;
}

/** The descriptor bwrap writes `{"child-pid": n}` to once the build started inside it. */
const STATUS_FD = 3;

/**
 * The machine fault of a sandboxed run whose program never started: bwrap failed to set up its
 * mounts or namespaces. Never a finding about the module.
 */
export function sandboxStartFault(output: string): string {
  const line = output.split("\n").find((l) => l.startsWith("bwrap: "));
  return `the build sandbox could not start${line === undefined ? "" : `: ${redact(line.trim())}`}`;
}

/**
 * Whether the whole output of a sandboxed run, apart from blank lines, is bwrap's one line
 * `bwrap: execvp <program>: <reason>`: the program never started, although bwrap had already
 * written its `child-pid`. The same line among other output is the build's own text.
 */
export function programNeverStarted(output: string): boolean {
  const lines = output.split("\n").filter((l) => l.trim() !== "");
  const only = lines.length === 1 ? (lines[0]?.trim() ?? "") : "";
  const prefix = "bwrap: execvp ";
  return only.startsWith(prefix) && only.indexOf(": ", prefix.length) > prefix.length;
}

/**
 * The whole environment of a build of untrusted code: an allow list, never `process.env`, so no
 * token of the crew reaches it. HOME and TMPDIR are fresh empty directories of this run, so the
 * user's `~/.m2/settings.xml` is out of reach too.
 * In the sandbox, `bwrap --chdir` adds PWD (the working folder, nothing secret); it cannot be off.
 */
export async function buildEnv(
  runDir: string,
  givenJavaHome: string,
  options: { realJdk?: boolean } = {},
): Promise<Record<string, string>> {
  // In the sandbox the JDK is mounted by its real path; a path through a link below a hidden folder
  // (`~/.sdkman/candidates/java/current`) does not exist there. A JDK that does not exist stays.
  const javaHome = options.realJdk
    ? await realpath(givenJavaHome).catch(() => givenJavaHome)
    : givenJavaHome;
  const home = join(runDir, "home");
  const tmp = join(runDir, "tmp");
  await mkdir(home, { recursive: true });
  await mkdir(tmp, { recursive: true });
  return {
    PATH: `${join(javaHome, "bin")}${delimiter}${process.env.PATH ?? ""}`,
    HOME: home,
    JAVA_HOME: javaHome,
    LANG: process.env.LANG || "C.UTF-8",
    LC_ALL: "C.UTF-8",
    TZ: "UTC",
    TMPDIR: tmp,
  };
}

async function spawnMaven(
  options: MavenOptions,
  launch: Launch,
  env: Record<string, string>,
): Promise<MavenResult> {
  const started = Date.now();
  let tail = "";
  let timedOut = false;
  let machine: (typeof ENVIRONMENT_TEXTS)[number] | undefined;
  let scan = "";
  let status = "";
  let startLines = "";
  let outputChars = 0;
  const keepChars = options.tailChars ?? TAIL;
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      cwd: options.cwd,
      env,
      detached: true,
      stdio: launch.sandboxed ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
    });
    // bwrap's status lines are a few hundred bytes; only the first 4 KiB are kept.
    child.stdio[STATUS_FD]?.on("data", (chunk: Buffer) => {
      status = (status + chunk.toString("utf8")).slice(0, 4096);
    });
    const keep = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      // bwrap's own start failure is its first lines; 4 KiB hold them.
      if (startLines.length < 4096) startLines = (startLines + text).slice(0, 4096);
      outputChars += text.length;
      tail = (tail + text).slice(-keepChars);
      // The detection has its own window, independent of `tailChars`: the end of the previous
      // text, one character short of the longest phrase, plus the new text. Any phrase lies whole
      // inside such a string, so none is missed, however small `tailChars` is.
      const seen = scan + text;
      machine ??= environmentCause(seen);
      scan = seen.slice(-(MAX_PHRASE - 1));
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  const reports = await collectReports(options.cwd, started);
  // Without `child-pid` bwrap never started the build: a machine fault, whatever the output says.
  // With it, an `execvp` failure as the whole output means the program itself never started.
  const neverStarted =
    !status.includes('"child-pid"') ||
    (outputChars === startLines.length && programNeverStarted(startLines));
  const sandboxFault =
    launch.sandboxed && exitCode !== 0 && !timedOut && neverStarted
      ? sandboxStartFault(startLines)
      : undefined;
  // The phrase may be a test's own output: only the machine itself can confirm it.
  const confirmed =
    sandboxFault ??
    (machine !== undefined && exitCode !== 0
      ? await confirmEnvironmentCause(machine, env.TMPDIR ?? options.cwd, options.probe)
      : undefined);
  const ran = {
    exitCode,
    timedOut,
    durationMs: Date.now() - started,
    reportFiles: reports.files,
    outputTail: tail,
    ...(confirmed === undefined ? {} : { environmentCause: confirmed }),
  };
  const failures = readReportFailures(await loadReportFiles(options.cwd, reports));
  // A cut-off report is never a pass: the run stays an error, one that says what failed.
  if (failures.some((f) => f.unreadable === true)) throw new UnreadableReportError(ran, failures);
  return {
    ...ran,
    results: readSurefireReports(reports.xml),
    failureCauses: readFailureCauses(reports.xml),
  };
}
