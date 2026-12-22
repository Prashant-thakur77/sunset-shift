/**
 * The `package` check: the migrated module must still package (`mvn package -DskipTests`, offline,
 * on the new JDK). It counts only when the old code packaged on the old JDK, measured once per
 * module and base commit by the caller and passed in as a {@link PackageBaseline}.
 */
import { type Check, type Refusal, redact } from "@sunset-shift/core";
import type { MavenOptions, MavenResult, MavenRunner } from "./maven.js";
import { buildErrorText, runMaven } from "./maven.js";
import { readReactor } from "./reactor.js";
import { type CheckCause, errorEnvironmentCause } from "./run-dir.js";

export const PACKAGE_CHECK = "package";

/** The goals of the check: package without running the tests again. */
export const PACKAGE_ARGS: readonly string[] = ["package", "-DskipTests"];

/** Error lines kept as evidence, and the characters kept of each. */
export const PACKAGE_EVIDENCE_LINES = 10;
export const PACKAGE_EVIDENCE_CHARS = 300;

/** The Challenger's own limit for a Maven run, the default limit of a packaging build. */
export const PACKAGE_TIMEOUT_MS = 30 * 60_000;

/**
 * A time-out refuses only when the old build finished in less than this share of the limit: a
 * build that fast before and hanging now was made to hang by the patch.
 */
export const PACKAGE_HANG_SHARE = 0.1;

/** What {@link packageOutcome} needs to judge a build that hit its time limit. */
export interface PackageContext {
  /** The build's time limit; default {@link PACKAGE_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** The old build of the same module, when it was measured. */
  before?: PackageBaseline;
}

/** What one packaging build of a module showed. */
export type PackageOutcome =
  /** `durationMs`: how long the build took; absent in files stored before it was kept. */
  | { status: "passed"; durationMs?: number }
  | { status: "failed"; evidence: string }
  | { status: "not_run"; reason: string; cause?: CheckCause };

/** The old JDK's packaging of the base commit, as stored beside the manifest. */
export type PackageBaseline = PackageOutcome;

export interface PackageOptions {
  javaHome: string;
  runner?: MavenRunner;
  localRepo?: string;
  /** Time limit of the build; default 30 minutes, the Challenger's own limit for a Maven run. */
  timeoutMs?: number;
  env?: Readonly<Record<string, string | undefined>>;
  /** The old build of the same module, which decides what a time-out means. */
  before?: PackageBaseline;
}

/** A duration in words: seconds below a minute, else minutes with one decimal. */
export function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 100) / 10} s`;
  return `${Math.round(ms / 6_000) / 10} minutes`;
}

/**
 * What a build that hit its time limit means. A slow build says nothing about the patch, so it is
 * `not_run`, unless the old build of the module packaged in less than a tenth of the limit: then the
 * patch made it hang, and it is a refusal that names both times. An old build without a measured
 * time counts as unknown.
 */
function timedOutOutcome(result: MavenResult, context: PackageContext): PackageOutcome {
  const limitMs = context.timeoutMs ?? PACKAGE_TIMEOUT_MS;
  const limit = `${Math.round(limitMs / 6_000) / 10} minutes`;
  const before = context.before;
  if (
    before?.status === "passed" &&
    before.durationMs !== undefined &&
    before.durationMs < limitMs * PACKAGE_HANG_SHARE
  )
    return {
      status: "failed",
      evidence:
        `the package build hit its time limit of ${limit} after ${formatDuration(result.durationMs)}, ` +
        `while the old build of the same module packaged in ${formatDuration(before.durationMs)}, ` +
        "less than a tenth of the limit",
    };
  return {
    status: "not_run",
    reason:
      `the package step was not checked: the build hit its time limit of ${limit}, ` +
      "and a build that is too slow says nothing about the patch",
  };
}

/**
 * Texts Maven prints when the offline local repository lacks an artifact. The machine did not have
 * what the build needed: an environment failure, not a finding about the module.
 */
const OFFLINE_MISSING = ["in offline mode", "has not been downloaded from it before"] as const;

/** The first `[ERROR]` lines of Maven's console tail, each cut and redacted. */
export function errorLines(
  tail: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  const out: string[] = [];
  for (const raw of tail.split("\n")) {
    if (out.length >= PACKAGE_EVIDENCE_LINES) break;
    if (!raw.includes("[ERROR]")) continue;
    const line = raw.trim();
    if (line === "[ERROR]") continue;
    out.push(redact(line, env).slice(0, PACKAGE_EVIDENCE_CHARS));
  }
  return out;
}

/** What a finished packaging build means. Pure. */
export function packageOutcome(
  result: MavenResult,
  env: Readonly<Record<string, string | undefined>> = process.env,
  context: PackageContext = {},
): PackageOutcome {
  if (result.environmentCause !== undefined)
    return {
      status: "not_run",
      reason: `the build could not run on this machine: ${result.environmentCause}`,
      cause: "environment",
    };
  if (result.exitCode === 0 && !result.timedOut)
    return { status: "passed", durationMs: result.durationMs };
  if (result.timedOut) return timedOutOutcome(result, context);
  if (OFFLINE_MISSING.some((text) => result.outputTail.includes(text)))
    return {
      status: "not_run",
      reason: "an artifact the build needs is missing from the offline local repository",
      cause: "environment",
    };
  const lines = errorLines(result.outputTail, env);
  return {
    status: "failed",
    evidence:
      lines.length > 0
        ? lines.join("\n")
        : `Maven exited ${result.exitCode}: ${redact(result.outputTail.slice(-PACKAGE_EVIDENCE_CHARS), env)}`,
  };
}

/** Runs `mvn package -DskipTests` offline in `dir`; never throws. */
export async function runPackage(dir: string, options: PackageOptions): Promise<PackageOutcome> {
  const maven: MavenOptions = {
    cwd: dir,
    args: PACKAGE_ARGS,
    javaHome: options.javaHome,
    // A packaging build compiles and builds the archive only; the Challenger's own 30 minutes for
    // a Maven run leave room for a first run with a large module.
    timeoutMs: options.timeoutMs ?? PACKAGE_TIMEOUT_MS,
    offline: true,
    ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
  };
  try {
    return packageOutcome(await (options.runner ?? runMaven)(maven), options.env, {
      timeoutMs: maven.timeoutMs,
      ...(options.before === undefined ? {} : { before: options.before }),
    });
  } catch (error) {
    const reason = redact(
      error instanceof Error ? buildErrorText(error) : `Maven could not run: ${String(error)}`,
      options.env,
    );
    return {
      status: "not_run",
      reason,
      ...(errorEnvironmentCause(error) === undefined ? {} : { cause: "environment" as const }),
    };
  }
}

/**
 * Whether the build at `dir` packages nothing: every module of its reactor has packaging `pom`.
 * A POM that cannot be read gives `false`, so the check runs and Maven itself says what is wrong.
 */
export async function onlyPomPackaging(dir: string): Promise<boolean> {
  try {
    const { modules } = await readReactor(dir);
    return modules.length > 0 && modules.every((m) => m.packaging === "pom");
  } catch {
    return false;
  }
}

/** The check and its refusals from the old and the new outcome. Pure. */
export function evaluatePackage(
  before: PackageBaseline,
  now: PackageOutcome | undefined,
): { check: Check; refusals: Refusal[] } {
  if (before.status !== "passed") {
    const why = before.status === "failed" ? before.evidence : before.reason;
    return {
      check: {
        name: PACKAGE_CHECK,
        status: "not_run",
        detail: `the old code does not package on the old JDK: ${why}`,
        ...(before.status === "not_run" && before.cause !== undefined
          ? { cause: before.cause }
          : {}),
      },
      refusals: [],
    };
  }
  if (now === undefined)
    return {
      check: { name: PACKAGE_CHECK, status: "not_run", detail: "the package build was not run" },
      refusals: [],
    };
  if (now.status === "passed")
    return {
      check: { name: PACKAGE_CHECK, status: "passed", detail: "the module still packages" },
      refusals: [],
    };
  if (now.status === "not_run")
    return {
      check: {
        name: PACKAGE_CHECK,
        status: "not_run",
        detail: now.reason,
        ...(now.cause === undefined ? {} : { cause: now.cause }),
      },
      refusals: [],
    };
  return {
    check: {
      name: PACKAGE_CHECK,
      status: "failed",
      detail: "the module can no longer be packaged",
    },
    refusals: [{ reason: "package_failed", evidence: now.evidence }],
  };
}
