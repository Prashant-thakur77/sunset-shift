/**
 * Per-run scratch directories below `SUNSET_HOME`, and the machine-trouble classification of
 * failures. A JVM ignores `TMPDIR` and writes to `java.io.tmpdir`, which is `/tmp` unless told
 * otherwise, so every JVM of this package gets `-Djava.io.tmpdir=<dir of this run>`.
 *
 * A run directory is named `run-<pid>-<random>`. It is removed when the run ends, also after a
 * failure or a timeout. One left behind by a killed run is found by the next run, which removes
 * every directory of the same area whose process no longer exists.
 */
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { freemem } from "node:os";
import { join } from "node:path";
import { sunsetPath } from "@sunset-shift/core";

/** Areas below `SUNSET_HOME` that hold run directories. */
export type RunArea = "maven-runs" | "harness-runs" | "pit-runs";

/** A directory with no live owner and no pid in its name is removed after this age. */
const LEGACY_MAX_AGE_MS = 24 * 3_600_000;

/** Whether a process with this id exists (EPERM means it exists but belongs to someone else). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
}

const OWNED = /^run-(\d{1,10})-/;

/** Removes run directories of `area` left by processes that are gone. Returns their names. */
export async function sweepStaleRunDirs(
  area: RunArea,
  alive: (pid: number) => boolean = pidAlive,
  now: number = Date.now(),
): Promise<string[]> {
  const base = sunsetPath([area]);
  const names = await readdir(base).catch(() => [] as string[]);
  const removed: string[] = [];
  for (const name of names) {
    if (!name.startsWith("run-")) continue;
    const full = join(base, name);
    const owner = OWNED.exec(name);
    if (owner !== null) {
      if (alive(Number(owner[1]))) continue;
    } else {
      const info = await stat(full).catch(() => undefined);
      if (info === undefined || now - info.mtimeMs < LEGACY_MAX_AGE_MS) continue;
    }
    await rm(full, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

/**
 * Runs `body` with a fresh directory below `SUNSET_HOME/<area>` and removes it afterwards, on
 * success, failure and timeout alike. Leftovers of dead processes are swept first.
 */
export async function withRunDir<T>(area: RunArea, body: (dir: string) => Promise<T>): Promise<T> {
  await sweepStaleRunDirs(area);
  const base = sunsetPath([area]);
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, `run-${process.pid}-`));
  try {
    return await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * `JAVA_TOOL_OPTIONS` value that sets `java.io.tmpdir` for every JVM of a child tree. The path is
 * quoted, as the JVM splits the variable at spaces and honours double quotes.
 */
export const javaToolOptions = (tmp: string): string => `-Djava.io.tmpdir="${tmp}"`;

/** Texts with which the machine, not the module, says it cannot run a check. */
export const ENVIRONMENT_TEXTS = [
  "Disk quota exceeded",
  "No space left on device",
  "Cannot allocate memory",
] as const;

/** The marker the crew reads to retry later instead of rejecting a module. */
export type CheckCause = "environment";

const ERRNO_TEXTS: Record<string, (typeof ENVIRONMENT_TEXTS)[number]> = {
  EDQUOT: "Disk quota exceeded",
  ENOSPC: "No space left on device",
  ENOMEM: "Cannot allocate memory",
};

/** The machine trouble named in `text`, or undefined. Case does not matter. */
export function environmentCause(text: string): (typeof ENVIRONMENT_TEXTS)[number] | undefined {
  const lower = text.toLowerCase();
  return ENVIRONMENT_TEXTS.find((t) => lower.includes(t.toLowerCase()));
}

/** Size of the probe file that checks whether the disk still takes writes: 1 MiB. */
export const PROBE_FILE_BYTES = 1024 * 1024;

/**
 * Free memory below which a memory phrase in the output is believed. A Maven JVM with Surefire's
 * forked test JVM needs about 512 MiB to start; with less free than this, the machine, not the
 * module, could not give the build its memory. With more, the phrase is the module's own output.
 */
export const MIN_FREE_MEMORY_BYTES = 512 * 1024 * 1024;

/** Asks the machine itself whether a phrase in a build's output is true. Injectable for tests. */
export interface MachineProbe {
  /** Writes a file of `bytes` at `path` and removes it; rejects with the error of the write. */
  writeProbe(path: string, bytes: number): Promise<void>;
  /** Free memory in bytes, as `os.freemem()`. */
  freeMemory(): number;
}

export const machineProbe: MachineProbe = {
  async writeProbe(path, bytes) {
    try {
      await writeFile(path, Buffer.alloc(bytes));
    } finally {
      await rm(path, { force: true });
    }
  },
  freeMemory: freemem,
};

/**
 * Confirms on the machine the trouble a build's output names. Text alone proves nothing: a
 * module's test can print the same words. A space phrase is confirmed only when writing a 1 MiB
 * probe file into `dir` (the run's temporary directory) fails with `EDQUOT` or `ENOSPC`; a memory
 * phrase only when free memory is below `MIN_FREE_MEMORY_BYTES`. Returns the confirmed cause, or
 * undefined when the machine is fine.
 */
export async function confirmEnvironmentCause(
  phrase: (typeof ENVIRONMENT_TEXTS)[number],
  dir: string,
  probe: MachineProbe = machineProbe,
): Promise<(typeof ENVIRONMENT_TEXTS)[number] | undefined> {
  if (phrase === "Cannot allocate memory")
    return probe.freeMemory() < MIN_FREE_MEMORY_BYTES ? phrase : undefined;
  try {
    await probe.writeProbe(join(dir, `sunset-space-probe-${process.pid}`), PROBE_FILE_BYTES);
    return undefined;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return code === "EDQUOT" || code === "ENOSPC" ? ERRNO_TEXTS[code] : undefined;
  }
}

/** An error that says the machine, not the module, failed. */
export class EnvironmentError extends Error {
  readonly cause_: (typeof ENVIRONMENT_TEXTS)[number];
  constructor(cause: (typeof ENVIRONMENT_TEXTS)[number], message: string) {
    super(message);
    this.name = "EnvironmentError";
    this.cause_ = cause;
  }
}

/** Start of the message of the sandbox's refusal of a program it cannot find (`SandboxRefusal`). */
export const MISSING_PROGRAM_TEXT = "build sandbox: program not found";

/**
 * Whether `error` says the build's program (Maven) is not on this machine: the sandbox's refusal,
 * or a spawn that failed with `ENOENT`. A fault of the machine, never of the module.
 */
export function isMissingProgram(error: unknown): boolean {
  const fields = error as { code?: unknown; syscall?: unknown } | null;
  if (fields?.code !== "ENOENT") return false;
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith(MISSING_PROGRAM_TEXT)) return true;
  return typeof fields.syscall === "string" && fields.syscall.startsWith("spawn");
}

/**
 * The machine cause of an `UnreadableReportError` (`maven.ts`) whose build the machine cut off: a
 * full disk or a killed process leaves a cut-off report, and `runMaven` confirmed the cause on the
 * machine. Matched by name and shape, as `maven.ts` imports this module.
 */
function cutReportCause(error: unknown): string | undefined {
  if (!(error instanceof Error) || error.name !== "UnreadableReportError") return undefined;
  const cause = (error as { build?: { environmentCause?: unknown } }).build?.environmentCause;
  return typeof cause === "string" ? cause : undefined;
}

/**
 * The machine trouble behind an error: its own marker, the confirmed cause of a build whose report
 * the machine cut off, an errno code, or its message.
 */
export function errorEnvironmentCause(error: unknown): string | undefined {
  if (error instanceof EnvironmentError) return error.cause_;
  const cut = cutReportCause(error);
  if (cut !== undefined) return cut;
  if (isMissingProgram(error)) return error instanceof Error ? error.message : MISSING_PROGRAM_TEXT;
  const code = (error as { code?: unknown } | null)?.code;
  const byCode = typeof code === "string" ? ERRNO_TEXTS[code] : undefined;
  if (byCode !== undefined) return byCode;
  return environmentCause(error instanceof Error ? error.message : String(error));
}
