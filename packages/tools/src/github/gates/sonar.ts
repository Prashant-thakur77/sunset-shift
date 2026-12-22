/**
 * The SonarQube new-code gate for a pull request's head commit. `project_pull_requests/list` says
 * which commit the last analysis saw; a result for any other commit is not a result. `NONE`, an
 * error, an unknown pull request or a missing analysis is never a pass. `fetch` is injected.
 */
import { buildLogFindings, redact } from "@sunset-shift/core";
import type { FetchLike } from "../../sonar/api.js";
import { parseIssuePage, type SonarIssue } from "../../sonar/types.js";
import type { CheckRun } from "../client.js";
import { type PollOptions, pollWithBackoff } from "./poll.js";
import { type ScanDownloadFault, scanDownloadFault } from "./scan-fault.js";

export type GateEmit = (kind: string, data: Record<string, string | number | boolean>) => void;

/** A scan check run, by id and start time: the run a restart of the scan must be newer than. */
export interface ScanRunRef {
  id: number;
  startedAt: string | null;
}

/** A scan job that failed on a download or the service: what failed it, and on which run. */
export type ScanDownload = ScanDownloadFault & { run: ScanRunRef };

export type GateResult =
  | { status: "passed"; detail: string }
  | {
      status: "failed";
      detail: string;
      findings: string[];
      reason?: "scan_failed" | "scan_download_failed";
      /** Set with `scan_download_failed`: the patch is not to blame. */
      download?: ScanDownload;
    }
  | { status: "parked"; reason: string; detail: string };

/**
 * One verdict on a commit, from SonarQube (`check`) or from the scan job (`scanFailure`, with
 * `scan`). `issuesUnavailable` holds why the open issues could not be read.
 */
export interface SonarVerdict {
  status: "passed" | "failed";
  detail: string;
  findings: string[];
  scan?: true;
  download?: ScanDownload;
  issuesUnavailable?: string;
}

/**
 * The scan job of the pull request's workflow, read through GitHub (read-only calls). Its check run
 * ending in anything but `success` (or `cancelled`) while SonarQube has no result ends the wait.
 */
export interface ScanJobSource {
  /** Check run names of the scan job; an empty list reads no check run. */
  jobNames: readonly string[];
  checkRuns(sha: string): Promise<CheckRun[]>;
  jobLog(jobId: number): Promise<string>;
}

/** Error lines kept from a failed scan job's log, and the characters kept of each. */
export const SCAN_LOG_MAX_LINES = 20;
export const SCAN_LOG_MAX_CHARS = 300;

/**
 * The findings of a job log, cut and redacted: the lines that name a violation (PMD, CPD,
 * Checkstyle, SpotBugs, the enforcer, compiler errors) first, then the other error lines (`[ERROR]`
 * or `##[error]`), without Maven's help text or GitHub's timestamps. See {@link buildLogFindings}.
 */
export function scanLogFindings(log: string): string[] {
  return buildLogFindings(log, { maxLines: SCAN_LOG_MAX_LINES, maxChars: SCAN_LOG_MAX_CHARS });
}

/**
 * When a check run started: a run with no start time or an unreadable one has not started yet, so it
 * counts as the newest.
 */
function startedAt(run: CheckRun): number {
  const time = run.startedAt === null ? Number.NaN : Date.parse(run.startedAt);
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/** Whether `a` is newer than `b`: the later start, then the higher id (GitHub ids only grow). */
function isNewer(a: CheckRun, b: CheckRun): boolean {
  const sa = startedAt(a);
  const sb = startedAt(b);
  return sa === sb ? a.id > b.id : sa > sb;
}

/**
 * Whether `run` is newer than the floor of a restart. A floor without a readable start time would
 * count as infinitely new and drop every later run, so then only the id decides.
 */
function isAfterFloor(run: CheckRun, floor: CheckRun): boolean {
  return startedAt(floor) === Number.POSITIVE_INFINITY ? run.id > floor.id : isNewer(run, floor);
}

/**
 * The scan job's check run of `headSha` when it completed without success; cancelled ones excluded.
 * One commit can have several (a push run and a pull request run, or a re-run): only the newest by
 * start time counts, so an older failure never ends the wait while a newer run is queued, running
 * or passed.
 */
export function failedScanRun(
  runs: readonly CheckRun[],
  jobNames: readonly string[],
  headSha: string,
  after?: ScanRunRef,
): CheckRun | undefined {
  const newest = newestScanRun(runs, jobNames, headSha, after);
  if (newest === undefined) return undefined;
  return newest.status === "completed" &&
    newest.conclusion !== "success" &&
    newest.conclusion !== "cancelled"
    ? newest
    : undefined;
}

/**
 * The newest scan check run of `headSha`; with `after`, only a run newer than that one (a scan
 * started again), so an older failed run no longer counts once a newer one exists.
 */
export function newestScanRun(
  runs: readonly CheckRun[],
  jobNames: readonly string[],
  headSha: string,
  after?: ScanRunRef,
): CheckRun | undefined {
  const floor: CheckRun | undefined =
    after === undefined
      ? undefined
      : {
          id: after.id,
          startedAt: after.startedAt,
          url: "",
          name: "",
          appSlug: "",
          headSha,
          status: "completed",
          conclusion: null,
          completedAt: null,
        };
  let newest: CheckRun | undefined;
  for (const run of runs) {
    if (!jobNames.includes(run.name)) continue;
    if (run.headSha !== "" && run.headSha !== headSha) continue;
    if (floor !== undefined && (run.id === floor.id || !isAfterFloor(run, floor))) continue;
    if (newest === undefined || isNewer(run, newest)) newest = run;
  }
  return newest;
}

export interface SonarGateOptions {
  fetch: FetchLike;
  token: string;
  projectKey: string;
  baseUrl?: string;
  /** Per request; a SonarQube answer is small. */
  timeoutMs?: number;
  /** The scan job of the pull request; without it only SonarQube is read. */
  scan?: ScanJobSource;
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** The commit the last analysis of pull request `key` saw, from `project_pull_requests/list`. */
export function analyzedCommit(raw: unknown, key: string): string | undefined {
  const list = obj(raw).pullRequests;
  if (!Array.isArray(list)) return undefined;
  const pr = obj(list.find((item) => obj(item).key === key));
  if (str(pr.analysisDate) === undefined) return undefined;
  return str(obj(pr.commit).sha);
}

/** Reads `project_status`: `OK` passes, `ERROR` fails with the failed conditions, all else no verdict. */
export function readGateStatus(
  raw: unknown,
): { status: "OK" } | { status: "ERROR"; failed: string[] } | { status: "unknown"; why: string } {
  const answer = obj(raw);
  if (Array.isArray(answer.errors))
    return { status: "unknown", why: "SonarQube answered an error" };
  const project = obj(answer.projectStatus);
  const status = str(project.status);
  if (status === "OK") return { status: "OK" };
  if (status === "ERROR") {
    const conditions = Array.isArray(project.conditions) ? project.conditions : [];
    const failed = conditions
      .map(obj)
      .filter((c) => c.status === "ERROR")
      .map(
        (c) =>
          `${str(c.metricKey) ?? "?"} ${str(c.actualValue) ?? "?"} (${str(c.comparator) ?? "?"} ${str(c.errorThreshold) ?? "?"})`,
      );
    return { status: "ERROR", failed };
  }
  return { status: "unknown", why: `quality gate status ${status ?? "missing"}` };
}

/** Most open issues of a failed gate handed back as findings: one page. */
export const MAX_GATE_ISSUES = 50;

/** `<project>:<path>` of SonarQube as the path in the repository. */
function filePath(component: string, projectKey: string): string {
  return component.startsWith(`${projectKey}:`)
    ? component.slice(projectKey.length + 1)
    : component;
}

/**
 * An open issue as a finding: `issue <rule> at <file>:<line>: <message>`, one line. The message and
 * path come from the repository and are untrusted; the Migrator scans and fences them.
 */
export function issueFinding(issue: SonarIssue, projectKey: string): string {
  const file = filePath(issue.component.text, projectKey);
  const at = file === "" ? "" : ` at ${file}${issue.line === undefined ? "" : `:${issue.line}`}`;
  const message = issue.message.text.split("\n").join(" ").trim();
  return `issue ${issue.rule}${at}: ${message}`;
}

export class SonarGate {
  private readonly baseUrl: string;
  private readonly auth: string;

  constructor(private readonly options: SonarGateOptions) {
    if (options.token === "") throw new Error("SONARQUBE_TOKEN is empty");
    let base = options.baseUrl ?? "https://sonarcloud.io";
    while (base.endsWith("/")) base = base.slice(0, -1);
    this.baseUrl = base;
    this.auth = `Basic ${Buffer.from(`${options.token}:`).toString("base64")}`;
  }

  /** `undefined` for an answer that is not 2xx: the caller treats it as no result. */
  private async get(path: string, params: Record<string, string>): Promise<unknown> {
    const response = await this.options.fetch(
      `${this.baseUrl}${path}?${new URLSearchParams(params).toString()}`,
      {
        headers: { Authorization: this.auth, Accept: "application/json" },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000),
      },
    );
    const body = await response.json().catch(() => ({}));
    return response.ok ? body : { errors: [{ status: response.status }], ...obj(body) };
  }

  /** One look: a verdict for `headSha`, or `undefined` while there is none for that commit. */
  async check(prNumber: number, headSha: string): Promise<SonarVerdict | undefined> {
    const prs = await this.get("/api/project_pull_requests/list", {
      project: this.options.projectKey,
    });
    if (analyzedCommit(prs, String(prNumber)) !== headSha) return undefined;
    const gate = readGateStatus(
      await this.get("/api/qualitygates/project_status", {
        projectKey: this.options.projectKey,
        pullRequest: String(prNumber),
      }),
    );
    // The gate may have been computed for an older analysis; ask the list again afterwards.
    const after = await this.get("/api/project_pull_requests/list", {
      project: this.options.projectKey,
    });
    if (analyzedCommit(after, String(prNumber)) !== headSha) return undefined;
    if (gate.status === "OK") {
      return { status: "passed", detail: `new-code gate OK for ${headSha}`, findings: [] };
    }
    if (gate.status === "ERROR") {
      const issues = await this.openIssues(prNumber);
      return {
        status: "failed",
        detail: `new-code gate ERROR for ${headSha}`,
        findings: [...gate.failed, ...("findings" in issues ? issues.findings : [])],
        ...("unavailable" in issues ? { issuesUnavailable: issues.unavailable } : {}),
      };
    }
    return undefined;
  }

  /**
   * The pull request's open issues with rule, file, line and message, so the Migrator learns what
   * to change and not only which condition failed. A failed read leaves the conditions alone.
   */
  private async openIssues(
    prNumber: number,
  ): Promise<{ findings: string[] } | { unavailable: string }> {
    try {
      const page = parseIssuePage(
        await this.get("/api/issues/search", {
          componentKeys: this.options.projectKey,
          pullRequest: String(prNumber),
          resolved: "false",
          ps: String(MAX_GATE_ISSUES),
        }),
      );
      return { findings: page.issues.map((i) => issueFinding(i, this.options.projectKey)) };
    } catch (error) {
      return { unavailable: error instanceof Error ? error.message : "unknown" };
    }
  }

  /**
   * The scan job's verdict on `headSha` when it completed without success: its log's error lines,
   * or a finding that names the job when the log cannot be read. `undefined` while it is queued,
   * running, passed or cancelled, and on a read error (emitted).
   */
  private async scanFailure(
    headSha: string,
    emit: GateEmit,
    after: ScanRunRef | undefined,
  ): Promise<SonarVerdict | undefined> {
    const scan = this.options.scan;
    if (scan === undefined || scan.jobNames.length === 0) return undefined;
    let run: CheckRun | undefined;
    try {
      run = failedScanRun(await scan.checkRuns(headSha), scan.jobNames, headSha, after);
    } catch (error) {
      emit("sonar.check_runs_failed", {
        message: redact(error instanceof Error ? error.message : "unknown"),
      });
      return undefined;
    }
    if (run === undefined) return undefined;
    const where = run.url === "" ? `job ${run.id}` : run.url;
    let findings: string[];
    let download: ScanDownloadFault | undefined;
    try {
      const log = await scan.jobLog(run.id);
      download = scanDownloadFault(log);
      findings = scanLogFindings(log);
      if (findings.length === 0)
        findings = [
          `the scan job ${run.name} ended ${run.conclusion}; its log holds no error line: ${where}`,
        ];
    } catch (error) {
      emit("sonar.scan_log_unreadable", {
        job: run.id,
        message: redact(error instanceof Error ? error.message : "unknown"),
      });
      findings = [`the log of the scan job ${run.name} could not be read: ${where}`];
    }
    emit("sonar.scan_failed", { headSha, job: run.id, conclusion: run.conclusion ?? "none" });
    const detail = `scan job ${run.name} ended ${run.conclusion} for ${headSha} before SonarQube had a result`;
    if (download !== undefined) {
      emit("sonar.scan_download_fault", { headSha, job: run.id, ...download });
      return {
        status: "failed",
        detail: `${detail}: ${download.host} answered ${download.status}`,
        findings,
        scan: true,
        download: { ...download, run: { id: run.id, startedAt: run.startedAt } },
      };
    }
    return { status: "failed", detail, findings, scan: true };
  }

  /**
   * Waits for the gate of `headSha`; the time limit gives `parked` with `sonar_timeout`. Each look
   * also reads the scan job: a scan that failed while SonarQube has no result ends the wait as
   * `failed` with `scan_failed`, or with `scan_download_failed` when its log shows a download or
   * service fault and nothing the patch did. A SonarQube result for the commit always wins. With
   * `after`, scan runs not newer than that one are not read (the scan was started again).
   */
  async waitFor(
    prNumber: number,
    headSha: string,
    poll: PollOptions,
    emit: GateEmit,
    after?: ScanRunRef,
  ): Promise<GateResult> {
    emit("sonar.waiting", { prNumber, headSha });
    if (this.options.scan !== undefined && this.options.scan.jobNames.length === 0)
      emit("sonar.scan_job_unknown", { prNumber, headSha });
    const look = async (): Promise<SonarVerdict | undefined> => {
      try {
        const v = await this.check(prNumber, headSha);
        if (v !== undefined) return v;
      } catch (error) {
        emit("sonar.read_failed", { message: error instanceof Error ? error.message : "unknown" });
      }
      return this.scanFailure(headSha, emit, after);
    };
    const verdict = await pollWithBackoff(async () => {
      const v = await look();
      return v === undefined ? { done: false } : { done: true, value: v };
    }, poll);
    if (verdict === undefined) {
      emit("sonar.timeout", { prNumber, headSha });
      return {
        status: "parked",
        reason: "sonar_timeout",
        detail: `no SonarQube result for ${headSha} within ${poll.timeoutMs} ms`,
      };
    }
    if (verdict.issuesUnavailable !== undefined) {
      emit("sonar.issues_unavailable", { prNumber, headSha, reason: verdict.issuesUnavailable });
    }
    emit(`sonar.${verdict.status}`, { prNumber, headSha, findings: verdict.findings.length });
    if (verdict.status === "passed") return { status: "passed", detail: verdict.detail };
    if (verdict.download !== undefined)
      return {
        status: "failed",
        reason: "scan_download_failed",
        detail: verdict.detail,
        findings: verdict.findings,
        download: verdict.download,
      };
    return verdict.scan === true
      ? {
          status: "failed",
          reason: "scan_failed",
          detail: verdict.detail,
          findings: verdict.findings,
        }
      : { status: "failed", detail: verdict.detail, findings: verdict.findings };
  }
}
