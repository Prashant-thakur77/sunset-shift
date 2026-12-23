/**
 * Runs the check harness on a JDK with explicit limits: `-Xmx512m`, headless, UTC, en_US, UTF-8,
 * a limit per call inside the harness and one for the process, a fresh temporary directory as
 * working directory and HOME, and no network when `unshare --net` or `bwrap --unshare-net` works
 * on this machine.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { redact, sunsetPath, systemProgram } from "@sunset-shift/core";
import { HARNESS_CLASS, HARNESS_SOURCE } from "./harness-source.js";
import { sha256 } from "./inventory.js";
import { buildEnv } from "./maven.js";
import {
  confirmEnvironmentCause,
  EnvironmentError,
  environmentCause,
  type MachineProbe,
  withRunDir,
} from "./run-dir.js";
import type { Value } from "./values.js";

const run = promisify(execFile);

export const JVM_FLAGS = [
  "-Xmx512m",
  "-Djava.awt.headless=true",
  "-Duser.timezone=UTC",
  "-Duser.language=en",
  "-Duser.country=US",
  "-Dfile.encoding=UTF-8",
] as const;

/** Limit of one call inside the harness. */
export const CALL_LIMIT_MS = 5_000;
/** Restarts after timed-out calls before the run gives up; each restart costs a JVM start. */
export const MAX_RESTARTS = 20;
/**
 * Alone reruns per batch. One leftover thread that keeps being refused marks every later call of
 * the batch ambiguous, and each rerun starts a fresh JVM; past 5 the batch is cut short instead of
 * paying a JVM start for every remaining call.
 */
export const MAX_ALONE_RERUNS = 5;
/**
 * Harness output: one short JSON line per call, a few thousand calls per module. 64 MiB is far
 * above that and still bounds memory if target code prints without end.
 */
const HARNESS_MAX_BUFFER = 64 * 1024 * 1024;

export interface EntryPoint {
  id: string;
  params: string[];
}

export interface Call {
  key: string;
  id: string;
  args: Value[];
}

/** One call's outcome as printed by the harness. */
export interface Outcome {
  k: string;
  r?: string;
  x?: string;
  msg?: string | null;
  timeout?: boolean;
  missing?: boolean;
  error?: string;
  /** The permission the harness's security manager refused during the call. */
  refused?: string;
  /**
   * A thread outside the call's group was refused while the call ran. `jvmHarness` resolves it by
   * running the call again alone, so callers of `HarnessRunner.call` never see it.
   */
  refused_ambiguous?: string;
  /** Parts mode only: the public getters of a library object with the canonical text of each. */
  parts?: Record<string, string>;
  /** Parts mode only: SHA-256 of the file the object's class was loaded from; absent when unknown. */
  jar?: string;
  /** Parts mode only: the getter list stopped at its limit, so it is not the whole content. */
  cut?: boolean;
  /** Parts mode only: what a returned JDK object is, to tell a renamed internal class. */
  jdk?: { pub: boolean; sup: string; ifs: string[] };
}

/** Options of one harness call run. */
export interface CallOptions {
  /** Every result of a library object also carries its getters (`parts`). */
  parts?: boolean;
}

export interface JvmSide {
  javaHome: string;
  /** Class path entries: module classes first, then its dependencies. */
  classpath: string[];
}

export interface HarnessResult<T> {
  rows: T[];
  /** False when neither `unshare` nor `bwrap` could cut the network; true whichever did it. */
  isolated: boolean;
}

/** Runs the harness. Injected in tests, which need no JDK. */
export interface HarnessRunner {
  list(side: JvmSide, classes: readonly string[]): Promise<HarnessResult<EntryPoint>>;
  call(
    side: JvmSide,
    calls: readonly Call[],
    options?: CallOptions,
  ): Promise<HarnessResult<Outcome>>;
}

/** Canonical text of an outcome, the unit of comparison. */
export function outcomeText(o: Outcome | undefined): string {
  if (o === undefined) return "no result";
  if (o.missing) return "method missing";
  if (o.timeout) return "timeout";
  if (o.refused !== undefined) return `refused ${o.refused}`;
  if (o.refused_ambiguous !== undefined) return `refused ${o.refused_ambiguous}`;
  if (o.error !== undefined) return `bad input: ${o.error}`;
  if (o.x !== undefined)
    return o.msg === undefined ? `throws ${o.x}` : `throws ${o.x}: ${JSON.stringify(o.msg)}`;
  return `returns ${o.r ?? "?"}`;
}

/** A tool that runs a command without network: `<command> ...args <program> ...programArgs`. */
export interface NetworkCutter {
  name: "unshare" | "bwrap";
  command: string;
  args: string[];
}

/** Whether `command args` starts and ends with status 0. */
export type CutterProbe = (command: string, args: readonly string[]) => Promise<boolean>;

/**
 * The cutters in the order they are tried. `bwrap` has its own AppArmor profile on Ubuntu. Its
 * process namespace (`--unshare-pid`, with a matching `/proc`) is what ends the JVM: the namespace
 * ends with bwrap's first process, so the SIGKILL at the limit takes everything below it.
 * `--die-with-parent` alone does not; under a systemd user unit the program outlived bwrap.
 */
const CUTTERS: readonly { name: NetworkCutter["name"]; args: readonly string[] }[] = [
  { name: "unshare", args: ["--net", "--map-root-user"] },
  {
    name: "bwrap",
    args: [
      "--dev-bind",
      "/",
      "/",
      "--unshare-net",
      "--unshare-pid",
      "--proc",
      "/proc",
      "--die-with-parent",
    ],
  },
];

const startsAndEnds: CutterProbe = (command, args) =>
  run(command, [...args], {
    // A probe that starts and ends at once; 10 s and 64 KiB are generous.
    timeout: 10_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024,
  }).then(
    () => true,
    () => false,
  );

/**
 * The first cutter that works here, `unshare` then `bwrap`, or undefined. A tool that is not
 * installed is skipped. `probe` and `locate` are injected in tests.
 */
export async function findNetworkCutter(
  probe: CutterProbe = startsAndEnds,
  locate: (name: string) => string = systemProgram,
): Promise<NetworkCutter | undefined> {
  for (const { name, args } of CUTTERS) {
    let command: string;
    let target: string;
    try {
      command = locate(name);
      target = locate("true");
    } catch {
      continue;
    }
    if (await probe(command, [...args, target])) return { name, command, args: [...args] };
  }
  return undefined;
}

let cutter: Promise<NetworkCutter | undefined> | undefined;

/** The tool that cuts the network for the harness, found once per process. */
export function networkCutter(): Promise<NetworkCutter | undefined> {
  cutter ??= findNetworkCutter();
  return cutter;
}

/** The command and arguments that run `program args`, inside `cut` when there is one. */
export function cutCommand(
  cut: NetworkCutter | undefined,
  program: string,
  args: readonly string[],
): [string, string[]] {
  return cut === undefined ? [program, [...args]] : [cut.command, [...cut.args, program, ...args]];
}

/** Compiles the harness once on the old JDK, below `SUNSET_HOME/harness/<source hash>`. */
export async function compileHarness(javaHome: string): Promise<string> {
  const dir = sunsetPath(["harness", sha256(HARNESS_SOURCE).slice(0, 16)]);
  const done = join(dir, `${HARNESS_CLASS}.class`);
  // An empty class file is the leftover of an interrupted compile: it is compiled again.
  if (
    await stat(done).then(
      (s) => s.size > 0,
      () => false,
    )
  )
    return dir;
  await rm(dir, { recursive: true, force: true });
  // Compile in a private directory and rename it into place, so that a parallel process never
  // sees a half-written class file at the final path.
  await mkdir(dirname(dir), { recursive: true });
  const work = await mkdtemp(`${dir}.tmp-`);
  try {
    const source = join(work, `${HARNESS_CLASS}.java`);
    await writeFile(source, HARNESS_SOURCE);
    // One small file: 2 minutes and 4 MiB of compiler messages are ample.
    // javac is a JVM too: its temporary files go to a run directory, not to /tmp.
    await withRunDir("harness-runs", (tmp) =>
      run(
        join(javaHome, "bin", "javac"),
        [
          `-J-Djava.io.tmpdir=${tmp}`,
          "-source",
          "8",
          "-target",
          "8",
          "-nowarn",
          "-encoding",
          "UTF-8",
          "-d",
          work,
          source,
        ],
        {
          timeout: 120_000,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, TMPDIR: tmp },
        },
      ),
    );
    // Another process may have won the race; its directory is identical.
    await rename(work, dir).catch(() => undefined);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return dir;
}

/** Major version of the JDK at `javaHome` from its `release` file, or undefined. */
export async function jdkMajor(javaHome: string): Promise<number | undefined> {
  const text = await readFile(join(javaHome, "release"), "utf8").catch(() => "");
  const line = text.split("\n").find((l) => l.startsWith("JAVA_VERSION="));
  if (line === undefined) return undefined;
  const version = line.slice("JAVA_VERSION=".length).replaceAll('"', "").trim();
  const parts = version.split(".");
  const major = Number(parts[0] === "1" ? parts[1] : parts[0]);
  return Number.isInteger(major) && major > 0 ? major : undefined;
}

/**
 * Flags that let the harness install its security manager: none on JDK 8, where it is installed
 * directly; `-Djava.security.manager=allow` from JDK 9 on, which JDK 18 and later need. A JDK of
 * unknown version gets none; if it refuses the manager, the harness exits before any call.
 */
export async function securityManagerFlags(javaHome: string): Promise<string[]> {
  const major = await jdkMajor(javaHome);
  return major !== undefined && major >= 9 ? ["-Djava.security.manager=allow"] : [];
}

/** Status with which the harness exits when it cannot install its security manager. */
export const GUARD_EXIT = 4;

/** What one harness run reads: a mode, its input text, and the arguments after the input file. */
interface HarnessInput {
  mode: "list" | "call";
  text: string;
  rest?: string[];
}

async function runJava(
  side: JvmSide,
  harnessDir: string,
  input: HarnessInput,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; code: number; isolated: boolean }> {
  // The run directory (and so java.io.tmpdir) goes away after the run, also after a failure. The
  // input file lives there too: the harness directory is shared and holds only the compiled class.
  return withRunDir("harness-runs", async (runDir) => {
    const inputFile = join(runDir, "input.txt");
    await writeFile(inputFile, `${input.text}\n`);
    const args = [input.mode, inputFile, ...(input.rest ?? [])];
    const env = await buildEnv(runDir, side.javaHome);
    const java = join(side.javaHome, "bin", "java");
    const jvmArgs = [
      ...JVM_FLAGS,
      ...(await securityManagerFlags(side.javaHome)),
      `-Djava.io.tmpdir=${env.TMPDIR}`,
      "-cp",
      [harnessDir, ...side.classpath].join(delimiter),
      HARNESS_CLASS,
      ...args,
    ];
    const cut = await networkCutter();
    const isolated = cut !== undefined;
    // Under bwrap the JVM runs in its own process namespace, which ends with bwrap's first process
    // when the SIGKILL at the limit ends it.
    const [command, commandArgs] = cutCommand(cut, java, jvmArgs);
    try {
      const { stdout, stderr } = await run(command, commandArgs, {
        cwd: env.TMPDIR,
        env,
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: HARNESS_MAX_BUFFER,
      });
      return { stdout, stderr, code: 0, isolated };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string; code?: unknown; killed?: boolean };
      if (e.killed) throw new Error(`harness ran past its process limit of ${timeoutMs} ms`);
      if (typeof e.code !== "number" || typeof e.stdout !== "string") throw error;
      return { stdout: e.stdout, stderr: e.stderr ?? "", code: e.code, isolated };
    }
  });
}

/**
 * Throws an `EnvironmentError` when the harness's stderr names a machine failure and a probe of the
 * machine confirms it. The target's code can print the same words, so text alone proves nothing.
 */
async function throwIfEnvironment(
  what: string,
  stderr: string,
  probe: MachineProbe | undefined,
): Promise<void> {
  const phrase = environmentCause(stderr);
  if (phrase === undefined) return;
  const cause = await withRunDir("harness-runs", (dir) =>
    confirmEnvironmentCause(phrase, dir, probe),
  );
  if (cause !== undefined) throw new EnvironmentError(cause, `${what}: ${cause}`);
}

/** The last 800 characters of the harness's stderr, redacted. */
export const stderrTail = (stderr: string): string => redact(stderr.trim().slice(-800));

const parseLines = <T>(stdout: string): T[] =>
  stdout
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as T);

/** The message for a harness that could not install its security manager. */
export function guardFailure(stdout: string, stderr: string): string {
  const line = parseLines<{ guard?: string }>(stdout).find((l) => l.guard !== undefined);
  return `the harness could not install its security manager: ${redact(line?.guard ?? stderrTail(stderr))}`;
}

/** The real runner: compiles the harness on `harnessJavaHome` (the old JDK) and runs it. */
export function jvmHarness(
  harnessJavaHome: string,
  callLimitMs = CALL_LIMIT_MS,
  probe?: MachineProbe,
): HarnessRunner {
  return {
    async list(side, classes) {
      const dir = await compileHarness(harnessJavaHome);
      const out = await runJava(side, dir, { mode: "list", text: classes.join("\n") }, 120_000);
      if (out.code !== 0)
        await throwIfEnvironment(`harness list exited ${out.code}`, out.stderr, probe);
      if (out.code !== 0)
        throw new Error(`harness list exited ${out.code}: ${stderrTail(out.stderr)}`);
      return { rows: parseLines<EntryPoint>(out.stdout), isolated: out.isolated };
    },
    async call(side, calls, options) {
      const first = await runCalls(side, calls, options?.parts === true);
      const rows: Outcome[] = [];
      let isolated = first.isolated;
      let reruns = 0;
      for (const row of first.rows) {
        const call = calls.find((c) => c.key === row.k);
        if (row.refused_ambiguous === undefined || call === undefined) {
          rows.push(row);
          continue;
        }
        // Decided alone, in a fresh harness JVM: refused there means the call's own work (handed
        // to a pool of an earlier call) was refused; not refused means a leftover thread of another
        // call was, and the call keeps its first result.
        if (reruns >= MAX_ALONE_RERUNS)
          throw new Error(
            `more than ${MAX_ALONE_RERUNS} calls had to run again alone: calls kept seeing refusals of other threads`,
          );
        reruns++;
        const alone = await runCalls(side, [call], options?.parts === true);
        isolated &&= alone.isolated;
        const decided = alone.rows[0];
        const refusal = decided?.refused ?? decided?.refused_ambiguous;
        const { refused_ambiguous: _, ...kept } = row;
        rows.push(refusal === undefined ? kept : { k: row.k, refused: refusal });
      }
      return { rows, isolated };
    },
  };

  async function runCalls(
    side: JvmSide,
    calls: readonly Call[],
    parts: boolean,
  ): Promise<HarnessResult<Outcome>> {
    const dir = await compileHarness(harnessJavaHome);
    const text = calls.map((c) => `${c.key}\t${c.id}\t${JSON.stringify(c.args)}`).join("\n");
    const rows: Outcome[] = [];
    let isolated = true;
    for (let restarts = 0; rows.length < calls.length; restarts++) {
      if (restarts > MAX_RESTARTS)
        throw new Error(`more than ${MAX_RESTARTS} calls ran past ${callLimitMs} ms`);
      const left = calls.length - rows.length;
      const out = await runJava(
        side,
        dir,
        // Each run, a restart included, writes the input again into its own run directory.
        {
          mode: "call",
          text,
          rest: [String(rows.length), String(callLimitMs), ...(parts ? ["parts"] : [])],
        },
        60_000 + left * 200 + callLimitMs * 2,
      );
      isolated &&= out.isolated;
      if (out.code !== 0) await throwIfEnvironment(`harness exited ${out.code}`, out.stderr, probe);
      if (out.code === GUARD_EXIT) throw new Error(guardFailure(out.stdout, out.stderr));
      const got = parseLines<Outcome>(out.stdout);
      rows.push(...got);
      if (out.code === 0) break;
      if (out.code !== 3 || got.at(-1)?.timeout !== true)
        throw new Error(`harness exited ${out.code}: ${stderrTail(out.stderr)}`);
    }
    return { rows, isolated };
  }
}
