/**
 * Per-run scratch directories below `SUNSET_HOME`, and the machine-trouble classification of
 * failures. A JVM ignores `TMPDIR` and writes to `java.io.tmpdir`, which is `/tmp` unless told
 * otherwise, so every JVM of this package gets `-Djava.io.tmpdir=<dir of this run>`.
 *
 * A run directory is named `run-<pid>-<random>`. It is removed when the run ends, also after a
 * failure or a timeout. One left behind by a killed run is found by the next run, which removes
 * every directory of the same area whose process no longer exists.
 */
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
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

/** An error that says the machine, not the module, failed. */
export class EnvironmentError extends Error {
  readonly cause_: (typeof ENVIRONMENT_TEXTS)[number];
  constructor(cause: (typeof ENVIRONMENT_TEXTS)[number], message: string) {
    super(message);
    this.name = "EnvironmentError";
    this.cause_ = cause;
  }
}

/** The machine trouble behind an error: its own marker, an errno code, or its message. */
export function errorEnvironmentCause(error: unknown): string | undefined {
  if (error instanceof EnvironmentError) return error.cause_;
  const code = (error as { code?: unknown } | null)?.code;
  const byCode = typeof code === "string" ? ERRNO_TEXTS[code] : undefined;
  if (byCode !== undefined) return byCode;
  return environmentCause(error instanceof Error ? error.message : String(error));
}
