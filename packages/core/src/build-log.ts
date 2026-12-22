/**
 * The lines of a Maven build log that say what went wrong, shared by the scan gate of a pull request
 * and the Challenger's packaging check. Lines that name a violation of the project's own rules come
 * first (PMD, CPD, Checkstyle, SpotBugs, the enforcer, compiler errors with a position), then the
 * other error lines. Maven's help text is no finding. Pure.
 */
import type { EnvSource } from "./paths.js";
import { redact } from "./redact.js";

/** Violation lines kept at most, whatever the limit on other lines. */
export const BUILD_LOG_MAX_VIOLATIONS = 20;

export interface BuildLogOptions {
  /** Lines kept at most when there are no more violations than this. */
  maxLines: number;
  /** Characters kept of each line. */
  maxChars: number;
  /** Violations kept at most; default {@link BUILD_LOG_MAX_VIOLATIONS}. */
  maxViolations?: number;
  /** The module's folder: paths below it are shown relative to it. */
  root?: string;
  env?: EnvSource;
}

/** GitHub's timestamp at the start of a job log line. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z ?/;

/** The workspace folder of a GitHub-hosted runner, `/home/runner/work/<repo>/<repo>/`. */
const RUNNER_WORKSPACE = /\/home\/runner\/work\/[^/\s]+\/[^/\s]+\//g;

/** The start of Maven's help text, after the `[ERROR]` prefix. */
const HELP_TEXT = [
  "To see the full stack trace",
  "Re-run Maven using the -X switch",
  "For more information about the errors",
  "After correcting the problems, you can resume the build",
  "Process completed with exit code",
] as const;

/** `[Help 1]` alone or followed only by its address. */
const HELP_LINK = /^\[Help \d+\](?: \S+)?$/;

/** The level prefix of a line: Maven's `[ERROR]`, `[WARN]`, `[WARNING]` or GitHub's `##[error]`. */
const LEVEL = /^(?:##\[error\]|\[(?:ERROR|WARN|WARNING)\])\s*/;

/** A Checkstyle position: `Foo.java:12` or `Foo.java:[12,5]`. */
const JAVA_POSITION = /\.java:\[?\d/;

/** A Checkstyle rule: `[RuleName]` at the end, or `(group) RuleName:` as the Maven plugin prints it. */
const CHECKSTYLE_RULE = /(?:\[[A-Z]\w*\]\s*$|\(\w+\) [A-Z]\w*:)/;

/** SpotBugs' position after its class: `At Foo.java:[line 26]`. */
const SPOTBUGS_POSITION = /\.java:\[lines? \d/;

/** The enforcer's `Rule 0: org.apache...RequireJavaVersion failed with message:`. */
const ENFORCER_RULE = /Rule \d+: \S+ failed with message/;

/** A compiler error with a position: `[ERROR] /src/Foo.java:[12,5] cannot find symbol`. */
const COMPILER_POSITION = /\.java:\[\d+,\d+\]/;

/** The text of `line` without GitHub's timestamp, trimmed. */
export function stripLogTimestamp(line: string): string {
  return line.replace(TIMESTAMP, "").trim();
}

/** Whether `line` (timestamp removed) is Maven's or GitHub's help text, or an empty error line. */
export function isBuildHelpText(line: string): boolean {
  const body = line.replace(LEVEL, "").trim();
  if (body === "") return true;
  if (HELP_LINK.test(body)) return true;
  return HELP_TEXT.some((text) => body.startsWith(text));
}

/** Whether `line` (timestamp removed) names one violation of a rule, or a compiler error with a position. */
export function isBuildViolation(line: string): boolean {
  if (line.includes("PMD Failure:") || line.includes("CPD Failure:")) return true;
  if (ENFORCER_RULE.test(line)) return true;
  if (SPOTBUGS_POSITION.test(line)) return true;
  const level = LEVEL.exec(line)?.[0] ?? "";
  if (level === "" || level.startsWith("##")) return false;
  if (line.includes("[ERROR]") && COMPILER_POSITION.test(line)) return true;
  return JAVA_POSITION.test(line) && CHECKSTYLE_RULE.test(line);
}

function isErrorLine(line: string): boolean {
  return line.includes("[ERROR]") || line.includes("##[error]");
}

/** `line` with paths below `root` (and a runner's workspace) made relative. */
function relative(line: string, root: string | undefined): string {
  let out = line.replace(RUNNER_WORKSPACE, "");
  if (root !== undefined && root !== "") {
    const prefix = root.endsWith("/") ? root : `${root}/`;
    out = out.split(prefix).join("");
  }
  return out;
}

/**
 * The findings of a build log: up to `maxViolations` violation lines first, then other error lines
 * while fewer than `maxLines` lines are kept, each relative to `root`, redacted and cut to `maxChars`.
 * Repeated lines count once. One last line says how many were left out. A log whose only error is
 * a summary line keeps that line.
 */
export function buildLogFindings(log: string, options: BuildLogOptions): string[] {
  const maxViolations = options.maxViolations ?? BUILD_LOG_MAX_VIOLATIONS;
  const seen = new Set<string>();
  const violations: string[] = [];
  const others: string[] = [];
  for (const raw of log.split("\n")) {
    const line = stripLogTimestamp(raw);
    if (line === "" || seen.has(line)) continue;
    const violation = isBuildViolation(line);
    if (!violation && (!isErrorLine(line) || isBuildHelpText(line))) continue;
    seen.add(line);
    (violation ? violations : others).push(line);
  }
  const keptViolations = violations.slice(0, maxViolations);
  const keptOthers = others.slice(0, Math.max(0, options.maxLines - keptViolations.length));
  const shown = [...keptViolations, ...keptOthers].map((line) =>
    redact(relative(line, options.root), options.env).slice(0, options.maxChars),
  );
  const leftViolations = violations.length - keptViolations.length;
  const leftOthers = others.length - keptOthers.length;
  if (leftViolations + leftOthers > 0)
    shown.push(
      `${leftViolations} more violation${leftViolations === 1 ? "" : "s"} and ` +
        `${leftOthers} more error line${leftOthers === 1 ? "" : "s"} left out`,
    );
  return shown;
}
