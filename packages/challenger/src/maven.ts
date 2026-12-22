/**
 * Runs Maven with an argument array (no shell), a chosen JAVA_HOME, a time limit and a local
 * repository under SUNSET_HOME. Test counts come only from Surefire XML written by this run; old
 * reports are deleted first and reports older than the start are ignored.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { delimiter, join, relative } from "node:path";
import { compareCodeUnits, sunsetPath } from "@sunset-shift/core";
import { readFailureCauses } from "./failure-text.js";
import { toPosix } from "./inventory.js";
import {
  confirmEnvironmentCause,
  ENVIRONMENT_TEXTS,
  environmentCause,
  javaToolOptions,
  type MachineProbe,
  withRunDir,
} from "./run-dir.js";
import { readSurefireReports, type TestResults } from "./surefire.js";

export interface MavenOptions {
  cwd: string;
  /** Goals and properties, for example `["test"]`. */
  args: readonly string[];
  javaHome: string;
  timeoutMs: number;
  /** Default `SUNSET_HOME/m2`. */
  localRepo?: string;
  offline?: boolean;
  /** Maven executable, default `mvn` on PATH. */
  command?: string;
  /** Characters of console output kept in `outputTail`, default 8000. */
  tailChars?: number;
  /** Confirms a machine failure the console names; default the real disk and memory. */
  probe?: MachineProbe;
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

const TAIL = 8000;
const MAX_PHRASE = Math.max(...ENVIRONMENT_TEXTS.map((t) => t.length));
const SKIP = new Set([".git", "node_modules", "src"]);

async function findReportDirs(root: string, out: string[] = [], dir = root): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.name === "surefire-reports" && dir.endsWith("target")) out.push(full);
    else await findReportDirs(root, out, full);
  }
  return out;
}

/** Surefire XML written at or after `since` (ms) below `root`. */
export async function collectReports(
  root: string,
  since = 0,
): Promise<{ files: string[]; xml: string[] }> {
  const files: string[] = [];
  const xml: string[] = [];
  for (const dir of (await findReportDirs(root)).sort(compareCodeUnits)) {
    for (const name of (await readdir(dir)).sort(compareCodeUnits)) {
      if (!/^TEST-.*\.xml$/.test(name)) continue;
      const full = join(dir, name);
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

export const runMaven: MavenRunner = async (options) => {
  // Stale reports or class files from an earlier build, in any module, must never count. This
  // removes local build output only, not a write to a remote, so it does not go through effect().
  for (const dir of await findTargetDirs(options.cwd))
    await rm(dir, { recursive: true, force: true });
  const localRepo = options.localRepo ?? sunsetPath(["m2"]);
  const args = [
    "-B",
    "--no-transfer-progress",
    ...(options.offline ? ["-o"] : []),
    `-Dmaven.repo.local=${localRepo}`,
    ...options.args,
  ];
  // The run directory goes away after the run, also after a failure or a timeout.
  return withRunDir("maven-runs", async (runDir) => {
    const env = await buildEnv(runDir, options.javaHome);
    // Maven, the JVMs Surefire forks and everything else Maven starts inherit this variable. The
    // JVM prints a `Picked up` line on stderr; only the console tail sees it, no parser does.
    return spawnMaven(options, args, {
      ...env,
      JAVA_TOOL_OPTIONS: javaToolOptions(env.TMPDIR ?? runDir),
    });
  });
};

/**
 * The whole environment of a build of untrusted code: an allow list, never `process.env`, so no
 * token of the crew reaches it. HOME and TMPDIR are fresh empty directories of this run, so the
 * user's `~/.m2/settings.xml` is out of reach too.
 */
export async function buildEnv(runDir: string, javaHome: string): Promise<Record<string, string>> {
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
  args: string[],
  env: Record<string, string>,
): Promise<MavenResult> {
  const started = Date.now();
  let tail = "";
  let timedOut = false;
  let machine: (typeof ENVIRONMENT_TEXTS)[number] | undefined;
  let scan = "";
  const keepChars = options.tailChars ?? TAIL;
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(options.command ?? "mvn", args, {
      cwd: options.cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const keep = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      tail = (tail + text).slice(-keepChars);
      // The detection has its own window, independent of `tailChars`: the end of the previous
      // text, one character short of the longest phrase, plus the new text. Any phrase lies whole
      // inside such a string, so none is missed, however small `tailChars` is.
      const seen = scan + text;
      machine ??= environmentCause(seen);
      scan = seen.slice(-(MAX_PHRASE - 1));
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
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
  // The phrase may be a test's own output: only the machine itself can confirm it.
  const confirmed =
    machine !== undefined && exitCode !== 0
      ? await confirmEnvironmentCause(machine, env.TMPDIR ?? options.cwd, options.probe)
      : undefined;
  return {
    exitCode,
    timedOut,
    durationMs: Date.now() - started,
    reportFiles: reports.files,
    results: readSurefireReports(reports.xml),
    failureCauses: readFailureCauses(reports.xml),
    outputTail: tail,
    ...(confirmed === undefined ? {} : { environmentCause: confirmed }),
  };
}
