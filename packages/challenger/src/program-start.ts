/**
 * Starts a packaged program (`java -jar <archive>`) and says how far it came, so the old archive on
 * the old JDK and the new archive on the new JDK can be compared (`compareStarts`). Three parts:
 * {@link findPrograms} lists the archives a module's build left in `target/` that `java -jar` can
 * start; {@link startProgram} runs one in the file sandbox without network; {@link compareStarts}
 * judges two results. Nothing here calls the crew's event log: the caller turns the results into
 * `CrewEvent`s, as it does for the other checks.
 */
import { spawn } from "node:child_process";
import type { Dirent } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { constants as osConstants } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { inflateRawSync } from "node:zlib";
import { compareCodeUnits, redact } from "@sunset-shift/core";
import { oneLine } from "./failure-text.js";
import { toPosix } from "./inventory.js";
import { buildEnv, findTargetDirs, programNeverStarted, sandboxStartFault } from "./maven.js";
import { type CheckCause, withRunDir } from "./run-dir.js";
import { buildSandbox, isWithin, planSandbox, type SandboxStatus, sandboxArgs } from "./sandbox.js";

/** An archive that `java -jar` can start. */
export interface ProgramFile {
  /** Absolute path. */
  path: string;
  /** Path relative to the module's folder, with `/`. */
  relative: string;
  mainClass: string;
  /** `Main-Class` starts with `org.springframework.boot.loader`. */
  springBoot: boolean;
  /** `Start-Class` of the manifest (Spring Boot archives), when it has one. */
  startClass?: string;
}

const SPRING_LOADER = "org.springframework.boot.loader";
const MANIFEST_NAME = "META-INF/MANIFEST.MF";
/** The end-of-central-directory record lies within the last 64 KiB plus its own 22 bytes. */
const EOCD_SEARCH = 65_535 + 22;
/** A central directory or manifest larger than this is not read: 16 MiB / 1 MiB are ample. */
const MAX_DIRECTORY_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;

/** The main section of a manifest as a map; continuation lines (a leading space) are joined. */
export function parseManifest(text: string): Map<string, string> {
  const unfolded: string[] = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (line.startsWith(" ") && unfolded.length > 0) unfolded[unfolded.length - 1] += line.slice(1);
    else unfolded.push(line);
  }
  const out = new Map<string, string>();
  for (const line of unfolded) {
    if (line === "") break; // the main section ends at the first blank line
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    out.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return out;
}

/** The text of `META-INF/MANIFEST.MF` of the zip at `path` (stored or deflated), or undefined. */
export async function readManifest(path: string): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch {
    return undefined;
  }
  try {
    const size = (await handle.stat()).size;
    const tailLength = Math.min(size, EOCD_SEARCH);
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tailLength, size - tailLength);
    let end = -1;
    for (let i = tailLength - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        end = i;
        break;
      }
    }
    if (end < 0) return undefined;
    const directoryLength = tail.readUInt32LE(end + 12);
    const directoryAt = tail.readUInt32LE(end + 16);
    if (directoryLength > MAX_DIRECTORY_BYTES || directoryAt + directoryLength > size)
      return undefined;
    const directory = Buffer.alloc(directoryLength);
    await handle.read(directory, 0, directoryLength, directoryAt);
    let at = 0;
    while (at + 46 <= directory.length && directory.readUInt32LE(at) === 0x02014b50) {
      const method = directory.readUInt16LE(at + 10);
      const compressed = directory.readUInt32LE(at + 20);
      const plain = directory.readUInt32LE(at + 24);
      const nameLength = directory.readUInt16LE(at + 28);
      const extra = directory.readUInt16LE(at + 30);
      const comment = directory.readUInt16LE(at + 32);
      const localAt = directory.readUInt32LE(at + 42);
      const name = directory.subarray(at + 46, at + 46 + nameLength).toString("latin1");
      at += 46 + nameLength + extra + comment;
      if (name.toUpperCase() !== MANIFEST_NAME) continue;
      if (compressed > MAX_MANIFEST_BYTES || plain > MAX_MANIFEST_BYTES) return undefined;
      const local = Buffer.alloc(30);
      await handle.read(local, 0, 30, localAt);
      if (local.readUInt32LE(0) !== 0x04034b50) return undefined;
      const dataAt = localAt + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      const data = Buffer.alloc(compressed);
      await handle.read(data, 0, compressed, dataAt);
      if (method === 0) return data.toString("utf8");
      if (method === 8)
        return inflateRawSync(data, { maxOutputLength: MAX_MANIFEST_BYTES }).toString("utf8");
      return undefined;
    }
    return undefined;
  } catch {
    return undefined; // a cut-off or damaged archive is not a program
  } finally {
    await handle.close();
  }
}

const EXCLUDED = /(?:-sources|-javadoc|-tests)\.(?:jar|war)$/;

/** Whether a file name in `target/` may be a program: `*.jar` or `*.war`, no helper archive. */
export function isProgramName(name: string): boolean {
  if (!(name.endsWith(".jar") || name.endsWith(".war"))) return false;
  return !EXCLUDED.test(name) && !name.startsWith("original-");
}

/**
 * Archives directly in `target/` of the module and its submodules that `java -jar` can start, at
 * most `limit`: Spring Boot archives first, then by relative path.
 */
export async function findPrograms(moduleDir: string, limit = 2): Promise<ProgramFile[]> {
  const found: ProgramFile[] = [];
  for (const target of await findTargetDirs(moduleDir)) {
    let entries: Dirent[];
    try {
      entries = await readdir(target, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !isProgramName(entry.name)) continue;
      const path = join(target, entry.name);
      const manifest = parseManifest((await readManifest(path)) ?? "");
      const mainClass = manifest.get("main-class");
      if (mainClass === undefined || mainClass === "") continue;
      const startClass = manifest.get("start-class");
      found.push({
        path,
        relative: toPosix(relative(moduleDir, path)),
        mainClass,
        springBoot: mainClass.startsWith(SPRING_LOADER),
        ...(startClass === undefined || startClass === "" ? {} : { startClass }),
      });
    }
  }
  found.sort(
    (a, b) =>
      Number(b.springBoot) - Number(a.springBoot) || compareCodeUnits(a.relative, b.relative),
  );
  return found.slice(0, Math.max(0, limit));
}

/** How far a program came. */
export type ProgramStart =
  | { status: "started" }
  | { status: "running" }
  | { status: "exited"; exitCode: number; cause?: string; lines: string[] }
  | { status: "not_run"; reason: string; cause?: CheckCause };

/** Output kept of a run: the last 200 KB. */
export const OUTPUT_KEEP_CHARS = 200_000;
/** Lines of evidence of an exit, and the characters of each. */
export const START_LINES = 5;
export const START_LINE_CHARS = 300;
/** Default time a program is watched. */
export const START_LIMIT_MS = 45_000;
/** Time between TERM and KILL. */
export const KILL_AFTER_MS = 5_000;
/** A module folder larger than this is not copied: the program gets an empty folder. */
export const MAX_COPY_BYTES = 100 * 1024 * 1024;

const STARTED = /Started \S+ in \d+(?:\.\d+)? seconds/;
const COPY_SKIP = new Set(["target", ".git", "node_modules"]);
/** bwrap writes `{"child-pid": n}` to this descriptor once the program started. */
const STATUS_FD = 3;

const TYPE_NAME = "[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*";
const CAUSED_BY = new RegExp(`^\\s*Caused by: (${TYPE_NAME})`);
const TRACE_HEAD = new RegExp(`^(?:Exception in thread "[^"]*" )?(${TYPE_NAME})(?::|$)`);
const THREAD_HEAD = new RegExp(`^Exception in thread "[^"]*" (${TYPE_NAME})`);

const isThrowable = (name: string): boolean => /(?:Exception|Error|Throwable)$/.test(name);

/** What an exit shows: the cause class and up to five lines. Pure; `output` is raw program text. */
export function readExit(
  output: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { cause?: string; lines: string[] } {
  const all = output.split(/\r\n|\n|\r/);
  const show = (picked: readonly string[]): string[] =>
    picked.map((l) => oneLine(redact(l, env), START_LINE_CHARS));
  let head = -1;
  for (let i = 0; i < all.length; i++) {
    const line = all[i] ?? "";
    if (CAUSED_BY.test(line)) continue;
    const name = TRACE_HEAD.exec(line)?.[1];
    if (name !== undefined && isThrowable(name)) head = i;
  }
  if (head >= 0) {
    const trace = all.slice(head + 1);
    const caused = trace.filter((l) => CAUSED_BY.test(l));
    const last = caused.at(-1);
    const lastName = last === undefined ? undefined : CAUSED_BY.exec(last)?.[1];
    if (last !== undefined && lastName !== undefined)
      return { cause: lastName, lines: show(caused.slice(-START_LINES)) };
    const first = all[head] ?? "";
    const name = THREAD_HEAD.exec(first)?.[1] ?? TRACE_HEAD.exec(first)?.[1];
    if (name !== undefined) return { cause: name, lines: show([first]) };
  }
  const failed = all.findIndex((l) => l.includes("APPLICATION FAILED TO START"));
  if (failed >= 0) {
    const described = all.findIndex((l, i) => i > failed && l.trim() === "Description:");
    if (described >= 0) {
      const body: string[] = [];
      for (const line of all.slice(described + 1)) {
        if (line.trim() === "") {
          if (body.length > 0) break;
          continue;
        }
        body.push(line.trim());
      }
      if (body.length > 0) return { cause: body[0] ?? "", lines: show(body.slice(0, START_LINES)) };
    }
  }
  return { lines: show(all.filter((l) => l.trim() !== "").slice(-START_LINES)) };
}

export interface StartOptions {
  /** The JDK the program runs on. */
  javaHome: string;
  /** The archive to run. */
  archive: string;
  /** The folder of the module the archive belongs to; its copy is the working folder. */
  moduleDir: string;
  /** Time the program is watched; default {@link START_LIMIT_MS}. */
  limitMs?: number;
  /** Time between TERM and KILL; default {@link KILL_AFTER_MS}. */
  killAfterMs?: number;
  /** A module folder larger than this is not copied; default {@link MAX_COPY_BYTES}. */
  maxCopyBytes?: number;
  /** The build sandbox; default the one `buildSandbox` finds. */
  sandbox?: SandboxStatus;
  /** Folders besides `SUNSET_HOME` a worktree may be in (a caller's temporary test folder). */
  sandboxRoots?: readonly string[];
  /** The environment secrets are redacted against; default `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

/** Copies the module folder without `target`, `.git`, `node_modules`; false when too large or a link leaves it. */
async function copyModule(
  moduleDir: string,
  to: string,
  maxBytes: number = MAX_COPY_BYTES,
): Promise<boolean> {
  const root = await realpath(moduleDir);
  const files: { from: string; rel: string }[] = [];
  const dirs: string[] = [];
  const links: { rel: string; target: string }[] = [];
  let bytes = 0;
  const walk = async (dir: string): Promise<boolean> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (COPY_SKIP.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = relative(root, full);
      if (entry.isSymbolicLink()) {
        const real = await realpath(full).catch(() => undefined);
        if (real === undefined || !isWithin(root, real)) return false;
        links.push({ rel, target: await readlink(full) });
      } else if (entry.isDirectory()) {
        dirs.push(rel);
        if (!(await walk(full))) return false;
      } else if (entry.isFile()) {
        bytes += (await lstat(full)).size;
        if (bytes > maxBytes) return false;
        files.push({ from: full, rel });
      }
    }
    return true;
  };
  if (!(await walk(root))) return false;
  for (const d of dirs) await mkdir(join(to, d), { recursive: true });
  for (const f of files) await copyFile(f.from, join(to, f.rel));
  for (const l of links)
    await symlink(
      isAbsolute(l.target) ? join(to, relative(root, l.target)) : l.target,
      join(to, l.rel),
    );
  return true;
}

/** The exit code of a finished child: its own, or 128 plus the signal number. */
function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  const number = signal === null ? undefined : osConstants.signals[signal];
  return 128 + (number ?? 0);
}

const environmentFault = (reason: string): ProgramStart => ({
  status: "not_run",
  reason,
  cause: "environment",
});

/**
 * Runs `java -jar <archive>` in the file sandbox without network, watches its output and ends the
 * whole process group. Never throws. Without an active build sandbox nothing is started.
 */
export async function startProgram(options: StartOptions): Promise<ProgramStart> {
  const sandbox = options.sandbox ?? (await buildSandbox());
  if (!sandbox.active)
    return {
      status: "not_run",
      reason: `the program was not started: no file sandbox on this machine (${sandbox.reason})`,
    };
  const env = options.env ?? process.env;
  try {
    if (!(await stat(options.archive)).isFile())
      return {
        status: "not_run",
        reason: `the program was not started: ${basename(options.archive)} is not a file`,
      };
  } catch {
    return {
      status: "not_run",
      reason: `the program was not started: ${basename(options.archive)} does not exist`,
    };
  }
  try {
    return await withRunDir("harness-runs", async (runDir) => {
      const runEnv = await buildEnv(runDir, options.javaHome, { realJdk: true });
      const work = join(runDir, "work");
      await mkdir(work, { recursive: true });
      if (!(await copyModule(options.moduleDir, work, options.maxCopyBytes).catch(() => false))) {
        // Too large, or a link that leaves the folder: an empty folder (remove partial copies).
        await rm(work, { recursive: true, force: true });
        await mkdir(work, { recursive: true });
      }
      const archive = await realpath(options.archive);
      const javaHome = runEnv.JAVA_HOME ?? options.javaHome;
      const spec = await planSandbox({
        bwrap: sandbox.command,
        program: join(javaHome, "bin", "java"),
        args: ["-Xmx400m", `-Djava.io.tmpdir=${runEnv.TMPDIR ?? runDir}`, "-jar", archive],
        cwd: work,
        javaHome,
        // Unused by the program; inside the run directory, so it is not a mount of its own and
        // the shared local repository is not writable.
        localRepo: join(runDir, "unused-m2"),
        runDir,
        path: runEnv.PATH ?? "",
        readable: [archive],
        ...(options.sandboxRoots === undefined ? {} : { allowedRoots: options.sandboxRoots }),
      });
      const args = sandboxArgs({ ...spec, statusFd: STATUS_FD });
      // The loopback interface is up in a new network namespace of bwrap; nothing else is reachable.
      args.splice(args.indexOf("--chdir"), 0, "--unshare-net");
      return watch(sandbox.command, args, runEnv, work, options, env);
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return environmentFault(
      `the program could not be started on this machine: ${redact(message, env)}`,
    );
  }
}

/** Spawns, watches and ends the process group of one run. */
async function watch(
  command: string,
  args: string[],
  runEnv: Record<string, string>,
  cwd: string,
  options: StartOptions,
  env: Readonly<Record<string, string | undefined>>,
): Promise<ProgramStart> {
  const limitMs = options.limitMs ?? START_LIMIT_MS;
  const killAfterMs = options.killAfterMs ?? KILL_AFTER_MS;
  let output = "";
  let window = "";
  let status = "";
  let startLines = "";
  let outputChars = 0;
  const child = spawn(command, args, {
    cwd,
    env: runEnv,
    detached: true,
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    child.on("close", (code, signal) => done({ code, signal }));
    child.on("error", () => done({ code: null, signal: null }));
  });
  let spawnError: Error | undefined;
  child.on("error", (error) => {
    spawnError = error;
  });
  let decide: (value: "started" | "limit") => void = () => undefined;
  const decided = new Promise<"started" | "limit">((done) => {
    decide = done;
  });
  child.stdio[STATUS_FD]?.on("data", (chunk: Buffer) => {
    status = (status + chunk.toString("utf8")).slice(0, 4096);
  });
  const keep = (text: string): void => {
    if (startLines.length < 4096) startLines = (startLines + text).slice(0, 4096);
    outputChars += text.length;
    output = (output + text).slice(-OUTPUT_KEEP_CHARS);
    window = (window + text).slice(-2_000);
    if (STARTED.test(window)) decide("started");
  };
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8");
    stream?.on("data", keep);
  }
  const timer = setTimeout(() => decide("limit"), limitMs);
  const first = await Promise.race([decided, closed]);
  clearTimeout(timer);
  const ended = typeof first === "object" ? first : undefined;
  // Whatever happened, the whole group ends and is waited for: TERM, then KILL.
  const signalGroup = (signal: NodeJS.Signals): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, signal);
    } catch {
      // the group is gone already
    }
  };
  if (ended === undefined) {
    signalGroup("SIGTERM");
    const grace = new Promise<"late">((done) =>
      setTimeout(() => done("late"), killAfterMs).unref(),
    );
    if ((await Promise.race([closed, grace])) === "late") signalGroup("SIGKILL");
    await Promise.race([closed, new Promise((done) => setTimeout(done, killAfterMs).unref())]);
  } else {
    signalGroup("SIGKILL"); // leftovers of a program that ended by itself
  }
  if (spawnError !== undefined)
    return environmentFault(
      `the program could not be started on this machine: ${redact(spawnError.message, env)}`,
    );
  if (ended === undefined) return { status: first === "started" ? "started" : "running" };
  const exitCode = exitCodeOf(ended.code, ended.signal);
  const neverStarted =
    !status.includes('"child-pid"') ||
    (outputChars === startLines.length && programNeverStarted(startLines));
  if (exitCode !== 0 && neverStarted) return environmentFault(sandboxStartFault(startLines));
  return { status: "exited", exitCode, ...readExit(output, env) };
}

/** What {@link compareStarts} says. */
export interface StartComparison {
  verdict: "same" | "worse" | "not_judged";
  detail: string;
}

/** The Java versions the two runs were on, for the detail text. */
export interface StartVersions {
  before: number;
  after: number;
}

/** Texts that, in a cause or its lines, belong to Java 9 to 17 itself. */
const JAVA_TEXTS = [
  "Unsupported class file major version",
  "UnsupportedClassVersionError",
  "InaccessibleObjectException",
  'does not "opens',
  'does not "exports',
] as const;
const REMOVED_PACKAGES = [
  "javax.xml.bind.",
  "javax.activation.",
  "javax.annotation.",
  "javax.jws.",
  "javax.xml.ws.",
  "sun.misc.",
  "sun.reflect.",
  "com.sun.",
] as const;
const APP_LOADER = "jdk.internal.loader.ClassLoaders$AppClassLoader";

/** Whether the cause or lines of an exit belong to Java 9 to 17 itself. Pure. */
export function belongsToNewJava(exit: { cause?: string; lines: readonly string[] }): boolean {
  const text = [exit.cause ?? "", ...exit.lines].join("\n");
  if (JAVA_TEXTS.some((t) => text.includes(t))) return true;
  if (text.includes("IllegalAccessError") && text.includes("module java.base")) return true;
  const dotted = text.replaceAll("/", ".");
  if (
    (text.includes("NoClassDefFoundError") || text.includes("ClassNotFoundException")) &&
    REMOVED_PACKAGES.some((p) => dotted.includes(p))
  )
    return true;
  return text.includes("ClassCastException") && text.includes(APP_LOADER);
}

/** The line of an exit that names its cause with the message, else the cause, else empty. */
function causeText(exit: { cause?: string; lines: readonly string[] }): string {
  const lines = exit.lines.map((l) => l.replace(/^Caused by: /, ""));
  if (exit.cause !== undefined) {
    const named = lines.findLast((l) => l.startsWith(exit.cause ?? ""));
    return named ?? exit.cause;
  }
  return lines.at(-1) ?? "";
}

function describeStart(start: ProgramStart, label: string, java: number): string {
  switch (start.status) {
    case "started":
      return `the ${label} program started on Java ${java}`;
    case "running":
      return `the ${label} program was still running on Java ${java} at the end of the watch`;
    case "exited": {
      const why = causeText(start);
      return `the ${label} program ended with exit code ${start.exitCode} on Java ${java}${why === "" ? "" : `: ${why}`}`;
    }
    case "not_run":
      return `the ${label} program was not run on Java ${java}: ${start.reason}`;
  }
}

/** Whether two exits stop at the same place. */
function samePlace(
  a: Extract<ProgramStart, { status: "exited" }>,
  b: Extract<ProgramStart, { status: "exited" }>,
): boolean {
  if (a.cause !== undefined || b.cause !== undefined) return a.cause === b.cause;
  return a.exitCode === b.exitCode;
}

/** The Java versions {@link compareStarts} names when the caller gives none. */
const DEFAULT_START_VERSIONS: StartVersions = { before: 8, after: 17 };

/** Judges two starts of the same program on the old and the new JDK. Pure. */
export function compareStarts(
  before: ProgramStart,
  after: ProgramStart,
  versions: StartVersions = DEFAULT_START_VERSIONS,
): StartComparison {
  const was = describeStart(before, "old", versions.before);
  const now = describeStart(after, "new", versions.after);
  const both = `${was}; ${now}`;
  if (before.status === "not_run") return { verdict: "not_judged", detail: `not judged: ${was}` };
  if (after.status === "not_run") return { verdict: "not_judged", detail: `not judged: ${now}` };
  const up = (s: ProgramStart): boolean =>
    s.status === "started" || s.status === "running" || (s.status === "exited" && s.exitCode === 0);
  if (up(before)) {
    if (after.status === "exited" && (after.exitCode !== 0 || before.status !== "exited"))
      return {
        verdict: "worse",
        detail:
          after.exitCode === 0 ? `${both}: a server that ends at once is not running.` : `${both}.`,
      };
    return { verdict: "same", detail: `${both}.` };
  }
  // The old program ended with a non-zero code: it needs a database, an argument or a file.
  if (before.status !== "exited") return { verdict: "same", detail: `${both}.` };
  if (after.status !== "exited" || after.exitCode === 0)
    return { verdict: "same", detail: `${both}: the new program got further.` };
  if (samePlace(before, after)) {
    const place = causeText(after);
    return {
      verdict: "not_judged",
      detail: `${both}. Both stop at the same place: ${place === "" ? `exit code ${after.exitCode}` : place}. Whether the new program starts beyond it was not seen.`,
    };
  }
  if (belongsToNewJava(after))
    return {
      verdict: "worse",
      detail: `${both}. The new stop belongs to Java 9 to 17 itself.`,
    };
  return {
    verdict: "not_judged",
    detail: `${both}. The two stop at different places, and the new one is not known to come from the newer Java.`,
  };
}
