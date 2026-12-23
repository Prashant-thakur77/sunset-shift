/**
 * The file sandbox of every Maven build of a target repository (`runMaven`). The build, its plugins
 * and the JVMs Surefire forks run inside `bwrap` with the whole file system read-only and these
 * folders hidden behind an empty `tmpfs`: the user's real home folder (from `os.homedir()` and the
 * passwd entry, not the build's `HOME`), `/tmp`, `/root`, `SUNSET_HOME` wherever it is, and
 * `/run/user/<uid>` (the session bus and sockets). `/run` itself stays readable, as
 * `/etc/resolv.conf` may point below `/run/systemd/resolve` and an online run needs name
 * resolution.
 *
 * Writable: the root of the worktree that holds the working directory, the local repository and the
 * run's own directory (`withRunDir`). Readable again below a hidden folder: the JDK, the Maven
 * installation (and the interpreter its script names), a second local repository named in
 * `-Dmaven.repo.local.tail`, the clone's `.git` folder that a worktree's `.git` file names, so
 * that plugins which read the commit work, and the files or folders a caller names in `readable`
 * (the empty settings file, a recipe pack's folder), always read-only. A readable folder that
 * contains a hidden one is refused.
 *
 * The network is NOT cut here. Earlier recordings of the old test results were made with the network
 * open; a changed rule would make old and new results differ for reasons other than the patch.
 *
 * The process namespace (`--unshare-pid`) ends with bwrap's first process, and `--die-with-parent`
 * ends that one with bwrap, so the SIGKILL of the process group at the time limit ends everything
 * the build started.
 */
import { execFile } from "node:child_process";
import { mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import {
  compareCodeUnits,
  type EnvSource,
  redact,
  sunsetHome,
  systemProgram,
} from "@sunset-shift/core";
import { isMissingProgram, MISSING_PROGRAM_TEXT } from "./run-dir.js";

const run = promisify(execFile);

/** What the build sandbox is on this machine. */
export type SandboxStatus = { active: true; command: string } | { active: false; reason: string };

/** Real, resolved paths of one sandboxed run. Built by `planSandbox`, turned into arguments here. */
export interface SandboxSpec {
  /** The `bwrap` executable. */
  bwrap: string;
  program: string;
  args: readonly string[];
  cwd: string;
  /** Hidden behind an empty tmpfs. */
  hidden: readonly string[];
  /** Mounted read-only; only needed below a hidden folder, as everything else is read-only anyway. */
  readable: readonly string[];
  /** Mounted read-write. */
  writable: readonly string[];
  /** A file descriptor bwrap writes its JSON status to (`child-pid` once the program started). */
  statusFd?: number;
}

/**
 * Whether a path from `path.relative` climbs out of its base: it is the parent segment `..` or
 * starts with it. A name that merely starts with two dots (`..cache`) stays inside.
 */
export function leavesBase(rel: string): boolean {
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/** Whether `child` is `parent` or below it. Both absolute and normalized. */
export function isWithin(parent: string, child: string): boolean {
  return !leavesBase(relative(parent, child));
}

const isStrictlyWithin = (parent: string, child: string): boolean =>
  parent !== child && isWithin(parent, child);

/** Drops duplicates and paths below another path of the same list. */
function outermost(paths: readonly string[]): string[] {
  const sorted = [...new Set(paths)].sort(compareCodeUnits);
  return sorted.filter((p) => !sorted.some((q) => isStrictlyWithin(q, p)));
}

/** Code-unit order puts a parent before its child (a prefix sorts first). */
const byPath = (a: { path: string }, b: { path: string }): number =>
  compareCodeUnits(a.path, b.path);

/**
 * The `bwrap` arguments that run `spec.program` (after `--`). Pure. Throws when a path is not
 * absolute, or when a readable or writable path is a hidden folder or contains one (that would show
 * the home folder or `SUNSET_HOME` again).
 */
export function sandboxArgs(spec: SandboxSpec): string[] {
  for (const path of [spec.cwd, ...spec.hidden, ...spec.readable, ...spec.writable]) {
    if (!isAbsolute(path)) throw new Error(`build sandbox: path is not absolute: ${path}`);
  }
  const allHidden = spec.hidden.map((p) => resolve(p));
  const hidden = outermost(allHidden);
  for (const path of [...spec.readable, ...spec.writable].map((p) => resolve(p))) {
    const exposed = allHidden.find((h) => isWithin(path, h));
    if (exposed !== undefined)
      throw new Error(
        `build sandbox: refusing to mount ${path}: it contains the hidden ${exposed}`,
      );
  }
  const writable = outermost(spec.writable.map((p) => resolve(p)));
  // A readable path matters only below a hidden folder and not inside a writable one.
  const readable = outermost(spec.readable.map((p) => resolve(p))).filter(
    (p) => hidden.some((h) => isWithin(h, p)) && !writable.some((w) => isWithin(w, p)),
  );
  const mounts = [
    ...hidden.map((path) => ({ path, flag: "--tmpfs", rank: 0 })),
    ...readable.map((path) => ({ path, flag: "--ro-bind", rank: 1 })),
    ...writable.map((path) => ({ path, flag: "--bind", rank: 1 })),
  ].sort((a, b) => byPath(a, b) || a.rank - b.rank);
  const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
  for (const m of mounts) {
    if (m.flag === "--tmpfs") args.push("--tmpfs", m.path);
    else args.push(m.flag, m.path, m.path);
  }
  args.push("--unshare-pid", "--unshare-ipc", "--die-with-parent", "--new-session");
  if (spec.statusFd !== undefined) args.push("--json-status-fd", String(spec.statusFd));
  args.push("--chdir", resolve(spec.cwd), "--", spec.program, ...spec.args);
  return args;
}

/** The real path, or undefined when it does not exist. */
async function real(path: string): Promise<string | undefined> {
  return realpath(path).catch(() => undefined);
}

/** The user's real home folders: `os.homedir()` and the passwd entry, which may differ. */
export function userHomes(): string[] {
  const homes = [homedir()];
  try {
    homes.push(userInfo().homedir);
  } catch {
    // No passwd entry (a container with a bare uid): `homedir()` alone.
  }
  return homes;
}

/** The root of the worktree that holds `cwd`: the nearest folder with `.git` up to `stop`, or `cwd`. */
export async function worktreeRoot(cwd: string, stop: readonly string[]): Promise<string> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (
      await stat(join(dir, ".git")).then(
        () => true,
        () => false,
      )
    )
      return dir;
    if (stop.includes(dir) || dirname(dir) === dir) return cwd;
  }
}

/**
 * The git data a worktree needs read-only: for a `.git` file (`gitdir: <path>`), the clone's `.git`
 * folder (the `commondir` of the named folder, or the named folder itself). A `.git` folder is part
 * of the worktree already.
 */
export async function worktreeGitData(root: string): Promise<string[]> {
  const text = await readFile(join(root, ".git"), "utf8").catch(() => undefined);
  if (text === undefined || !text.startsWith("gitdir:")) return [];
  const named = resolve(root, (text.slice("gitdir:".length).split("\n", 1)[0] ?? "").trim());
  const gitDir = await real(named);
  if (gitDir === undefined) return [];
  const common = (await readFile(join(gitDir, "commondir"), "utf8").catch(() => "")).trim();
  const commonDir = common === "" ? gitDir : await real(resolve(gitDir, common));
  return [commonDir ?? gitDir];
}

/** The installation folder of a program: the parent of its `bin` folder, else its folder. */
export function installationOf(program: string): string {
  const dir = dirname(program);
  return basename(dir) === "bin" ? dirname(dir) : dir;
}

/** `command`, a path, or a name looked up on `path`; resolved through symbolic links. */
export async function resolveProgram(
  command: string,
  cwd: string,
  path: string,
): Promise<string | undefined> {
  if (command.includes("/")) return real(resolve(cwd, command));
  for (const dir of path.split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    const found = await real(join(dir, command));
    if (found !== undefined && (await stat(found)).isFile()) return found;
  }
  return undefined;
}

/** The interpreter of a `#!` script, or undefined for a binary. */
export async function interpreterOf(program: string): Promise<string | undefined> {
  const handle = await open(program, "r").catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const buffer = Buffer.alloc(256);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, bytesRead).toString("utf8");
    if (!head.startsWith("#!")) return undefined;
    const first = head.slice(2).split("\n", 1)[0]?.trim().split(" ", 1)[0] ?? "";
    return isAbsolute(first) ? real(first) : undefined;
  } finally {
    await handle.close();
  }
}

/** The folders of `-Dmaven.repo.local.tail=a,b`. */
export function tailRepositories(args: readonly string[]): string[] {
  const flag = "-Dmaven.repo.local.tail=";
  return args
    .filter((a) => a.startsWith(flag))
    .flatMap((a) => a.slice(flag.length).split(","))
    .map((p) => p.trim())
    .filter((p) => p !== "");
}

/**
 * `args` with every folder of `-Dmaven.repo.local.tail=a,b` replaced by its real path. A folder
 * reached through a symbolic link below a hidden folder (the home folder) is not visible inside the
 * sandbox by that path, only by the real one that is mounted. A folder that does not exist stays.
 */
export async function realTailArgs(args: readonly string[]): Promise<string[]> {
  const flag = "-Dmaven.repo.local.tail=";
  return Promise.all(
    args.map(async (arg) => {
      if (!arg.startsWith(flag)) return arg;
      const folders = await Promise.all(
        tailRepositories([arg]).map(async (p) => (await real(p)) ?? p),
      );
      return `${flag}${folders.join(",")}`;
    }),
  );
}

export interface SandboxPlanInput {
  bwrap: string;
  /** As given: a path, or a name looked up on `path`. */
  program: string;
  args: readonly string[];
  cwd: string;
  javaHome: string;
  localRepo: string;
  runDir: string;
  /** The `PATH` a program name is looked up on. */
  path: string;
  env?: EnvSource;
  /** Folders besides `SUNSET_HOME` a worktree may be in: a caller's temporary test folder. */
  allowedRoots?: readonly string[];
  /** Further files or folders mounted read-only, such as the empty Maven settings file. */
  readable?: readonly string[];
  /** Default the real user's home folders. */
  homes?: readonly string[];
  /** Default the process's uid. */
  uid?: number;
}

/** Thrown when the build cannot be sandboxed; no build ran. */
export class SandboxRefusal extends Error {}

export { isMissingProgram, MISSING_PROGRAM_TEXT };

/**
 * Resolves every path of a sandboxed Maven run and returns its spec. Symbolic links are resolved
 * first. Refuses a worktree that resolves outside `SUNSET_HOME` and `allowedRoots`, and a program
 * that does not exist (with `code: "ENOENT"`, as a failed spawn would).
 */
export async function planSandbox(input: SandboxPlanInput): Promise<SandboxSpec> {
  const env = input.env ?? process.env;
  const home = sunsetHome(env);
  await mkdir(home, { recursive: true });
  const sunset = (await real(home)) ?? home;
  const uid = input.uid ?? process.getuid?.();
  const hiddenCandidates = [
    ...(input.homes ?? userHomes()),
    "/tmp",
    "/root",
    sunset,
    ...(uid === undefined ? [] : [`/run/user/${uid}`]),
  ];
  const hidden = (await Promise.all(hiddenCandidates.map(real))).filter(
    (p): p is string => p !== undefined,
  );
  const cwd = await real(input.cwd);
  if (cwd === undefined)
    throw new SandboxRefusal(`build sandbox: no working directory ${input.cwd}`);
  const allowed = [
    sunset,
    ...(await Promise.all((input.allowedRoots ?? []).map(real))).filter(
      (p): p is string => p !== undefined,
    ),
  ];
  const root = await worktreeRoot(cwd, allowed);
  if (!allowed.some((a) => isStrictlyWithin(a, root)))
    throw new SandboxRefusal(
      `build sandbox: refusing worktree ${root}: it is not below SUNSET_HOME or an allowed folder`,
    );
  const program = await resolveProgram(input.program, cwd, input.path);
  if (program === undefined) {
    const error = new SandboxRefusal(`${MISSING_PROGRAM_TEXT}: ${input.program}`);
    Object.assign(error, { code: "ENOENT" });
    throw error;
  }
  const interpreter = await interpreterOf(program);
  // A writable folder that cannot be created is left out; the build fails on it as it would outside.
  await mkdir(input.localRepo, { recursive: true }).catch(() => undefined);
  const writable = (await Promise.all([root, input.localRepo, input.runDir].map(real))).filter(
    (p): p is string => p !== undefined,
  );
  const readable = (
    await Promise.all(
      [
        input.javaHome,
        installationOf(program),
        ...(interpreter === undefined ? [] : [installationOf(interpreter)]),
        ...tailRepositories(input.args),
        ...(input.readable ?? []),
      ].map(real),
    )
  )
    // A folder that holds a hidden one (an interpreter in `/bin`, say) is readable already.
    .filter((p): p is string => p !== undefined && !hidden.some((h) => isWithin(p, h)));
  readable.push(...(await worktreeGitData(root)));
  return {
    bwrap: input.bwrap,
    // Always the real path: a bare name would be looked up on `PATH` inside, whose entry may go
    // through a link below a hidden folder (`~/.sdkman/candidates/maven/current/bin`).
    program,
    args: await realTailArgs(input.args),
    cwd,
    hidden,
    readable,
    writable,
  };
}

/** Whether `command args` starts and ends with status 0, and its stderr. */
export type SandboxProbe = (
  command: string,
  args: readonly string[],
) => Promise<{ ok: boolean; stderr: string }>;

const startsAndEnds: SandboxProbe = (command, args) =>
  run(command, [...args], {
    // A probe that starts and ends at once; 10 s and 64 KiB of messages are generous.
    timeout: 10_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024,
  }).then(
    () => ({ ok: true, stderr: "" }),
    (error: unknown) => ({
      ok: false,
      stderr: String((error as { stderr?: unknown }).stderr ?? (error as Error).message ?? ""),
    }),
  );

/** The mounts and namespaces of a real run, around `true`. */
export const PROBE_ARGS: readonly string[] = [
  "--ro-bind",
  "/",
  "/",
  "--dev",
  "/dev",
  "--proc",
  "/proc",
  "--tmpfs",
  "/tmp",
  "--unshare-pid",
  "--unshare-ipc",
  "--die-with-parent",
  "--new-session",
  "--",
];

/** Whether bwrap is installed and can start a program here. `probe` and `locate` for tests. */
export async function findBuildSandbox(
  probe: SandboxProbe = startsAndEnds,
  locate: (name: string) => string = systemProgram,
): Promise<SandboxStatus> {
  let command: string;
  let target: string;
  try {
    command = locate("bwrap");
    target = locate("true");
  } catch (error) {
    return {
      active: false,
      reason: redact(error instanceof Error ? error.message : String(error)),
    };
  }
  const result = await probe(command, [...PROBE_ARGS, target]);
  if (result.ok) return { active: true, command };
  const detail = redact(result.stderr.trim().split("\n", 1)[0] ?? "");
  return {
    active: false,
    reason: `bwrap cannot start a program${detail === "" ? "" : `: ${detail}`}`,
  };
}

let found: Promise<SandboxStatus> | undefined;

/** The build sandbox of this process, probed once. */
export function buildSandbox(): Promise<SandboxStatus> {
  found ??= findBuildSandbox();
  return found;
}

/** Whether `SUNSET_REQUIRE_SANDBOX=1` makes a missing sandbox an error. */
export const sandboxRequired = (env: EnvSource): boolean =>
  env.SUNSET_REQUIRE_SANDBOX?.trim() === "1";

/** The message of a night that cannot start because the required sandbox is missing. */
export const missingSandboxMessage = (reason: string): string =>
  `SUNSET_REQUIRE_SANDBOX is 1 but the build sandbox is not available: ${reason}`;
