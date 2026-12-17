/**
 * The same gate and issue reads through the SonarQube Web API, used when the MCP server is not
 * reachable. `fetch` is injected, so tests make no request. The token is the user name of HTTP
 * Basic and never appears in an error.
 */
import {
  MAX_PAGES,
  PAGE_SIZE,
  parseGate,
  parseIssuePage,
  type QualityGate,
  type SonarIssue,
  type Target,
} from "./types.js";

export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface SonarApiOptions {
  fetch: FetchLike;
  /** Name of the variable holding the token, for messages. */
  tokenVariable?: string;
  token: string;
  baseUrl?: string;
  /** Per request; one answer is small and the server replies in seconds. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

export class SonarApi {
  private readonly baseUrl: string;
  private readonly auth: string;

  constructor(private readonly options: SonarApiOptions) {
    if (options.token === "") {
      throw new Error(`${options.tokenVariable ?? "SONARQUBE_TOKEN"} is empty`);
    }
    let base = options.baseUrl ?? "https://sonarcloud.io";
    // Trailing slashes are cut by hand: no regular expression, so no backtracking.
    while (base.endsWith("/")) base = base.slice(0, -1);
    this.baseUrl = base;
    this.auth = `Basic ${Buffer.from(`${options.token}:`).toString("base64")}`;
  }

  private async get(path: string, params: Record<string, string>): Promise<unknown> {
    const query = new URLSearchParams(params).toString();
    const response = await this.options.fetch(`${this.baseUrl}${path}?${query}`, {
      headers: { Authorization: this.auth, Accept: "application/json" },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`SonarQube Web API ${path} answered HTTP ${response.status}`);
    return response.json();
  }

  async qualityGate(target: Target): Promise<QualityGate> {
    const params: Record<string, string> = { projectKey: target.projectKey };
    if (target.pullRequest !== undefined) params.pullRequest = target.pullRequest;
    return parseGate(await this.get("/api/qualitygates/project_status", params));
  }

  /** Open issues, every page up to `MAX_PAGES`. */
  async issues(target: Target): Promise<SonarIssue[]> {
    const out: SonarIssue[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const params: Record<string, string> = {
        componentKeys: target.projectKey,
        resolved: "false",
        ps: String(PAGE_SIZE),
        p: String(page),
      };
      if (target.pullRequest !== undefined) params.pullRequest = target.pullRequest;
      const answer = parseIssuePage(await this.get("/api/issues/search", params));
      out.push(...answer.issues);
      if (answer.issues.length < PAGE_SIZE) break;
      if (answer.total !== undefined && out.length >= answer.total) break;
    }
    return out;
  }
}
