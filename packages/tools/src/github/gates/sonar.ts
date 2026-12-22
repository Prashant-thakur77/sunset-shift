/**
 * The SonarQube new-code gate for a pull request's head commit. `project_pull_requests/list` says
 * which commit the last analysis saw; a result for any other commit is not a result. `NONE`, an
 * error, an unknown pull request or a missing analysis is never a pass. `fetch` is injected.
 */
import type { FetchLike } from "../../sonar/api.js";
import { parseIssuePage, type SonarIssue } from "../../sonar/types.js";
import { type PollOptions, pollWithBackoff } from "./poll.js";

export type GateEmit = (kind: string, data: Record<string, string | number | boolean>) => void;

export type GateResult =
  | { status: "passed"; detail: string }
  | { status: "failed"; detail: string; findings: string[] }
  | { status: "parked"; reason: string; detail: string };

export interface SonarGateOptions {
  fetch: FetchLike;
  token: string;
  projectKey: string;
  baseUrl?: string;
  /** Per request; a SonarQube answer is small. */
  timeoutMs?: number;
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
  async check(
    prNumber: number,
    headSha: string,
  ): Promise<
    | {
        status: "passed" | "failed";
        detail: string;
        findings: string[];
        issuesUnavailable?: string;
      }
    | undefined
  > {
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

  /** Waits for the gate of `headSha`; the time limit gives `parked` with `sonar_timeout`. */
  async waitFor(
    prNumber: number,
    headSha: string,
    poll: PollOptions,
    emit: GateEmit,
  ): Promise<GateResult> {
    emit("sonar.waiting", { prNumber, headSha });
    const verdict = await pollWithBackoff(async () => {
      try {
        const v = await this.check(prNumber, headSha);
        return v === undefined ? { done: false } : { done: true, value: v };
      } catch (error) {
        emit("sonar.read_failed", { message: error instanceof Error ? error.message : "unknown" });
        return { done: false };
      }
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
    return verdict.status === "passed"
      ? { status: "passed", detail: verdict.detail }
      : { status: "failed", detail: verdict.detail, findings: verdict.findings };
  }
}
