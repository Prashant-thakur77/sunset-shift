/**
 * The morning report as a GitHub issue, one per night. The write goes through `effect()`, keyed by
 * repository and epoch. Its trace is the issue itself: `reconcile` lists the repository's issues
 * (open and closed) with the label and takes the one whose title matches exactly, so a crew killed
 * after GitHub accepted the issue and before it was journaled finds it and opens no second one. The
 * list endpoint is read-your-writes, unlike the search index. The token is only ever put in the
 * `Authorization` header; errors and events carry a status and a fixed reason, never a body.
 */
import {
  type CrewContext,
  type EnvSource,
  effect,
  effectKey,
  type JsonObject,
} from "@sunset-shift/core";

export const REPORT_LABEL = "morning-report";
const LABEL_COLOR = "fbca04";
const API = "https://api.github.com";
/** One GitHub call: a report issue is small, so fifteen seconds is generous. */
const REQUEST_TIMEOUT_MS = 15_000;
/** The list is read at most this many pages of 100 issues: a thousand nights of reports. */
const MAX_PAGES = 10;
const PAGE_SIZE = 100;

export interface ReportIssueInput {
  /** `owner/name`. */
  repo: string;
  epoch: string;
  markdown: string;
}

export type IssueOutcome =
  | { status: "posted"; url: string; number: number; source: "ledger" | "reconciled" | "performed" }
  | { status: "failed"; httpStatus: number | null; reason: string };

export interface IssueOptions {
  env?: EnvSource;
  /** The HTTP client; default the global `fetch`. Tests pass a fake GitHub. */
  fetch?: typeof fetch;
}

/** A failed GitHub call: the status and a fixed reason, never the response body. */
class IssueError extends Error {
  constructor(
    readonly httpStatus: number | null,
    reason: string,
  ) {
    super(reason);
  }
}

export function issueTitle(epoch: string): string {
  return `Morning report: ${epoch}`;
}

function reasonFor(status: number, rateLimited: boolean): string {
  if (rateLimited || status === 429) return "rate limited";
  if (status === 401) return "token rejected";
  if (status === 403) return "forbidden";
  if (status === 404) return "repository or token scope not found";
  return `GitHub answered ${status}`;
}

class Client {
  constructor(
    private readonly token: string,
    private readonly doFetch: typeof fetch,
  ) {}

  private async call(
    method: string,
    path: string,
    body?: JsonObject,
  ): Promise<{ status: number; json: unknown; limited: boolean }> {
    let response: Response;
    try {
      response = await this.doFetch(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "sunset-shift",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new IssueError(null, "network error");
    }
    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return {
      status: response.status,
      json,
      limited: response.headers.get("x-ratelimit-remaining") === "0",
    };
  }

  /** A call whose success is a 2xx (or one of `accept`); anything else becomes an `IssueError`. */
  async expect(
    method: string,
    path: string,
    accept: readonly number[],
    body?: JsonObject,
  ): Promise<{ status: number; json: unknown }> {
    const result = await this.call(method, path, body);
    if ((result.status >= 200 && result.status < 300) || accept.includes(result.status))
      return result;
    throw new IssueError(result.status, reasonFor(result.status, result.limited));
  }
}

interface ListedIssue {
  title?: unknown;
  html_url?: unknown;
  number?: unknown;
  pull_request?: unknown;
}

function asRecord(issue: ListedIssue): JsonObject | undefined {
  if (typeof issue.html_url !== "string" || typeof issue.number !== "number") return undefined;
  return { url: issue.html_url, number: issue.number };
}

async function findIssue(
  client: Client,
  repo: string,
  title: string,
): Promise<JsonObject | undefined> {
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { json } = await client.expect(
      "GET",
      `/repos/${repo}/issues?state=all&labels=${REPORT_LABEL}&per_page=${PAGE_SIZE}&page=${page}`,
      [],
    );
    const issues = Array.isArray(json) ? (json as ListedIssue[]) : [];
    for (const issue of issues) {
      if (issue.pull_request !== undefined || issue.title !== title) continue;
      const found = asRecord(issue);
      if (found !== undefined) return found;
    }
    if (issues.length < PAGE_SIZE) return undefined;
  }
  return undefined;
}

/** Creates the label when it is missing. A 422 means another run created it first. */
async function ensureLabel(client: Client, repo: string): Promise<void> {
  const present = await client.expect("GET", `/repos/${repo}/labels/${REPORT_LABEL}`, [404]);
  if (present.status !== 404) return;
  await client.expect("POST", `/repos/${repo}/labels`, [422], {
    name: REPORT_LABEL,
    color: LABEL_COLOR,
    description: "The Clerk's morning report",
  });
}

/** Opens the night's issue once. Never throws: a failure is returned for the Clerk to report. */
export async function postReportIssue(
  crew: CrewContext,
  input: ReportIssueInput,
  options: IssueOptions = {},
): Promise<IssueOutcome> {
  const token = options.env?.GITHUB_TOKEN;
  if (token === undefined || token === "")
    return { status: "failed", httpStatus: null, reason: "no token (GITHUB_TOKEN is not set)" };
  const client = new Client(token, options.fetch ?? fetch);
  const title = issueTitle(input.epoch);
  try {
    const outcome = await effect(crew, {
      key: effectKey({
        repo: input.repo,
        module: "morning-report",
        patchHash: input.epoch,
        action: "report-issue",
      }),
      action: "report-issue",
      reconcile: () => findIssue(client, input.repo, title),
      act: async () => {
        await ensureLabel(client, input.repo);
        const { json } = await client.expect("POST", `/repos/${input.repo}/issues`, [], {
          title,
          body: input.markdown,
          labels: [REPORT_LABEL],
        });
        const made = asRecord((json ?? {}) as ListedIssue);
        if (made === undefined) throw new IssueError(null, "GitHub gave no issue address");
        return made;
      },
    });
    return {
      status: "posted",
      url: String(outcome.result.url),
      number: Number(outcome.result.number),
      source: outcome.source,
    };
  } catch (error) {
    if (error instanceof IssueError)
      return { status: "failed", httpStatus: error.httpStatus, reason: error.message };
    return { status: "failed", httpStatus: null, reason: "the effect did not finish" };
  }
}
