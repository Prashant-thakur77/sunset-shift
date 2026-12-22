/**
 * The `package` check: the migrated module must still package (`mvn package -DskipTests`, offline,
 * on the new JDK). It counts only when the old code packaged on the old JDK, measured once per
 * module and base commit by the caller and passed in as a {@link PackageBaseline}.
 */
import { type Check, type Refusal, redact } from "@sunset-shift/core";
import type { MavenOptions, MavenResult, MavenRunner } from "./maven.js";
import { runMaven } from "./maven.js";
import { readReactor } from "./reactor.js";
import { type CheckCause, errorEnvironmentCause } from "./run-dir.js";

export const PACKAGE_CHECK = "package";

/** The goals of the check: package without running the tests again. */
export const PACKAGE_ARGS: readonly string[] = ["package", "-DskipTests"];

/** Error lines kept as evidence, and the characters kept of each. */
export const PACKAGE_EVIDENCE_LINES = 10;
export const PACKAGE_EVIDENCE_CHARS = 300;

/** What one packaging build of a module showed. */
export type PackageOutcome =
  | { status: "passed" }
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
): PackageOutcome {
  if (result.environmentCause !== undefined)
    return {
      status: "not_run",
      reason: `the build could not run on this machine: ${result.environmentCause}`,
      cause: "environment",
    };
  if (result.exitCode === 0 && !result.timedOut) return { status: "passed" };
  if (result.timedOut)
    return { status: "failed", evidence: `Maven timed out after ${result.durationMs} ms` };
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
    timeoutMs: options.timeoutMs ?? 30 * 60_000,
    offline: true,
    ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
  };
  try {
    return packageOutcome(await (options.runner ?? runMaven)(maven), options.env);
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error), options.env);
    return {
      status: "not_run",
      reason: `Maven could not run: ${reason}`,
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
