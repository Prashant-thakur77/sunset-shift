/**
 * Whether a failed scan job failed on a download or on the service, not on the patch (task 107).
 * Read line by line with plain string searches: no regular expression over the whole log. Pure.
 */
import { isBuildViolation, stripLogTimestamp } from "@sunset-shift/core";

/** A download or service fault of a scan job: the host that failed it and how. */
export interface ScanDownloadFault {
  /** The host named by the log, `github-runner` for the runner's own loss, else `unknown`. */
  host: string;
  /** The HTTP status (`429`, `503`) or a word for the fault (`connection_reset`, `runner_lost`). */
  status: string;
}

/** Plain markers of a download or service fault, with the status they stand for. */
const NETWORK_MARKERS: readonly (readonly [string, string])[] = [
  ["Too Many Requests", "429"],
  ["Connection reset", "connection_reset"],
  ["connection reset", "connection_reset"],
  ["Connection refused", "connection_refused"],
  ["connection refused", "connection_refused"],
  ["Connect timed out", "connect_timed_out"],
  ["connect timed out", "connect_timed_out"],
  ["Read timed out", "read_timed_out"],
  ["read timed out", "read_timed_out"],
  ["Connection timed out", "connection_timed_out"],
  ["connection timed out", "connection_timed_out"],
  ["UnknownHostException", "unknown_host"],
  ["Unknown host", "unknown_host"],
  ["unknown host", "unknown_host"],
];

/** Words that show a download: a network marker counts only on such a line or a scanner line. */
const DOWNLOAD_CONTEXT: readonly string[] = [
  "Could not transfer artifact",
  "Could not transfer metadata",
  "Failed to download",
  "could not be resolved",
];

/** Words that show the SonarScanner: its `HTTP code` answers and network markers count there. */
const SCANNER_CONTEXT: readonly string[] = [
  "Error during SonarScanner",
  "org.sonar.",
  "sonarcloud.io",
];

/** The host of the scanner's service when its line names none. */
const SCANNER_HOST = "sonarcloud.io";

/** The runner's own loss: the job died with the machine, whatever the patch is. */
const RUNNER_MARKERS: readonly string[] = [
  "The runner has received a shutdown signal",
  "lost communication with the server",
];

/**
 * Lines that say the build ended on the patch: compiler errors, rule violations, an artifact that
 * does not exist. Test failures are not among them: the scan runs Maven with
 * `-Dmaven.test.failure.ignore=true`, so a failed test never ends the scan job.
 */
const PATCH_MARKERS: readonly string[] = [
  "Could not find artifact",
  "COMPILATION ERROR",
  "Compilation failure",
  "PMD violation",
  "CPD violation",
  "Checkstyle violation",
  "BugInstance size is",
  "Rule violated",
  "Some Enforcer rules have failed",
];

/** The digits right after `prefix` (`status code: `, `HTTP code `), or `undefined`. */
function statusCode(line: string, prefix = "status code: "): string | undefined {
  const at = line.indexOf(prefix);
  if (at < 0) return undefined;
  let end = at + prefix.length;
  const start = end;
  while (end < line.length && line.charCodeAt(end) >= 48 && line.charCodeAt(end) <= 57) end++;
  return end === start ? undefined : line.slice(start, end);
}

/** Whether an HTTP status is one the service is to blame for: 429 or 5xx. */
function isServiceStatus(status: string): boolean {
  return status === "429" || (status.length === 3 && status.startsWith("5"));
}

/** The host of the first `scheme://host` in `line`, or `undefined`. */
export function hostOf(line: string): string | undefined {
  const at = line.indexOf("://");
  if (at < 0) return undefined;
  let end = at + 3;
  while (end < line.length && !"/:)] ,".includes(line.charAt(end))) end++;
  const host = line.slice(at + 3, end);
  return host === "" ? undefined : host;
}

/** Whether `line` says the build ended on the patch. */
function isPatchFault(line: string): boolean {
  if (isBuildViolation(line)) return true;
  return PATCH_MARKERS.some((marker) => line.includes(marker));
}

/** Whether `line` holds one of `words`. */
function holdsAny(line: string, words: readonly string[]): boolean {
  return words.some((word) => line.includes(word));
}

/**
 * The fault one line shows, or `undefined`. Only the line itself is read: a project's own tests
 * print network errors too, so those count only on a line that shows a download or the scanner.
 */
function lineFault(line: string): ScanDownloadFault | undefined {
  if (RUNNER_MARKERS.some((marker) => line.includes(marker)))
    return { host: "github-runner", status: "runner_lost" };
  const download = holdsAny(line, DOWNLOAD_CONTEXT);
  const scanner = holdsAny(line, SCANNER_CONTEXT);
  if (!download && !scanner) return undefined;
  if (download) {
    const status = statusCode(line);
    if (status !== undefined)
      return isServiceStatus(status) ? { host: hostOf(line) ?? "unknown", status } : undefined;
  }
  if (scanner) {
    const status = statusCode(line, "HTTP code ");
    if (status !== undefined)
      return isServiceStatus(status) ? { host: hostOf(line) ?? SCANNER_HOST, status } : undefined;
  }
  const host = hostOf(line) ?? (scanner ? SCANNER_HOST : "unknown");
  const marker = NETWORK_MARKERS.find(([text]) => line.includes(text));
  return marker === undefined ? undefined : { host, status: marker[1] };
}

/**
 * The download or service fault a failed scan job's log shows, or `undefined` when the log shows
 * none or also shows that the build ended on the patch (a compiler error, a rule violation, an
 * artifact that does not exist). A failed test does not rule a fault out: it never ends the scan
 * job. The first fault that names a host is kept.
 */
export function scanDownloadFault(log: string): ScanDownloadFault | undefined {
  let found: ScanDownloadFault | undefined;
  for (const raw of log.split("\n")) {
    const line = stripLogTimestamp(raw);
    if (line === "") continue;
    if (isPatchFault(line)) return undefined;
    const fault = lineFault(line);
    if (fault === undefined) continue;
    if (found === undefined || (found.host === "unknown" && fault.host !== "unknown"))
      found = fault;
  }
  return found;
}
