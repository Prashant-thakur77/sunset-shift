/**
 * The GitHub reads and writes the crew needs, over the REST and GraphQL APIs. `fetch` is injected,
 * so tests make no request. The token goes only into the `Authorization` header and never into a
 * message. Every write goes through `effect()` and leaves a marker so a restart finds it again: a
 * pull request by its branch and a marker in its body, a comment by its marker, a commit by its
 * message marker.
 */
import { appendEvent, type CrewContext, effect, type JsonObject, redact } from "@sunset-shift/core";
import {
  restartScan,
  type ScanRestartOptions,
  type ScanRestartSpec,
  type ScanRestartTrace,
} from "./scan-restart.js";

export type GithubFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** The body as text; needed only for answers that are not JSON (a job's log). */
  text?(): Promise<string>;
}>;

export interface GithubClientOptions {
  /** `owner/name`. */
  repo: string;
  token: string;
  fetch: GithubFetch;
  /** Name of the variable that held the token, for messages. */
  tokenVariable?: string;
  apiUrl?: string;
  /** Per request; GitHub answers in seconds, 30 s leaves room for a slow replica. */
  timeoutMs?: number;
  /** Effect visibility window for tests; defaults to `effect()`'s. */
  visibilityWindowMs?: number;
  pollIntervalMs?: number;
}

export interface PullRequest {
  number: number;
  headSha: string;
  headRef: string;
  baseRef: string;
  state: "open" | "closed" | "merged";
  body: string;
}

export interface IssueComment {
  id: number;
  login: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface CheckRun {
  /** For a GitHub Actions check run, the id of its job. */
  id: number;
  /** `html_url`, empty when absent. */
  url: string;
  name: string;
  appSlug: string;
  headSha: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

/** A comment of a review thread. */
export interface ReviewComment {
  /** The REST id (`databaseId`); `null` when GitHub gave none. */
  id: number | null;
  author: string;
  body: string;
  createdAt: string;
}

export interface ReviewThread {
  /** The thread's GraphQL node id; absent in a thread built by hand. */
  id?: string;
  /** The REST id of the thread's first comment, the one a reply answers; `null` when unknown. */
  commentId?: number | null;
  /** The thread's last comments (at most {@link THREAD_COMMENTS}), oldest first. */
  comments?: ReviewComment[];
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  author: string;
  body: string;
}

export class GithubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GithubError";
  }
}

/**
 * One file of a module's patch, read from its worktree. A deleted file has no content; any other file
 * carries its bytes and whether it is executable. A symlink is marked so `pushPatch` can refuse it.
 */
export type PatchFile =
  | { path: string; deleted: true }
  | { path: string; deleted?: false; content: Uint8Array; executable: boolean; symlink?: boolean };

/**
 * The tree entries of a patch. A symlink or a binary file throws an error naming the path: the git
 * data API takes text content only, and a symlink would push a link target as a file.
 */
export function patchTreeEntries(
  files: readonly PatchFile[],
): Array<{ path: string; mode: string; type: "blob"; content?: string; sha?: null }> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return files.map((file) => {
    if (file.deleted === true) return { path: file.path, mode: "100644", type: "blob", sha: null };
    if (file.symlink === true) {
      throw new Error(`the patch holds a symlink, ${file.path}, which cannot be pushed`);
    }
    let content: string | undefined;
    if (!file.content.includes(0)) {
      try {
        content = decoder.decode(file.content);
      } catch {
        content = undefined;
      }
    }
    if (content === undefined) {
      throw new Error(`the patch holds a binary file, ${file.path}, which cannot be pushed`);
    }
    return { path: file.path, mode: file.executable ? "100755" : "100644", type: "blob", content };
  });
}

/** One entry of a git/trees request: a blob with text content, or `sha: null` to delete the path. */
type TreeEntry = { path: string; mode: string; type: "blob"; content?: string; sha?: null };

type Json = Record<string, unknown>;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_PAGES = 10;
const PER_PAGE = 100;

const obj = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Reads the token from the environment; a missing one names the variable, never a value. */
export function githubToken(
  env: Readonly<Record<string, string | undefined>>,
  variable = "GITHUB_TOKEN",
): string {
  const token = env[variable]?.trim();
  if (token === undefined || token === "") throw new Error(`${variable} is not set`);
  return token;
}

/** The HTML comment that marks a body as written by the crew. */
export const markerComment = (marker: string): string => `<!-- ${marker} -->`;

/** Every pull request marker starts with this; a body holding one was written by the crew. */
export const PR_MARKER_PREFIX = "sunset-shift:pr:";

/** The pull request marker comments of a body, in order and once each. Scanned without a regex. */
export function pullRequestMarkers(body: string): string[] {
  const open = `<!-- ${PR_MARKER_PREFIX}`;
  const found: string[] = [];
  let from = 0;
  for (;;) {
    const start = body.indexOf(open, from);
    if (start < 0) break;
    const end = body.indexOf(" -->", start + open.length);
    if (end < 0) break;
    const comment = body.slice(start, end + " -->".length);
    if (!comment.includes("\n") && !found.includes(comment)) found.push(comment);
    from = end + " -->".length;
  }
  return found;
}

/** The longest GitHub detail added to an error message. */
const MAX_DETAIL_LENGTH = 200;

/**
 * GitHub's own `message` and first `errors[].message` of an error answer, on one line, redacted and
 * at most 200 characters; empty for an answer without them. The token is redacted by its value too.
 */
export function githubErrorDetail(raw: unknown, token: string): string {
  const answer = obj(raw);
  const first = obj(list(answer.errors)[0]);
  const parts = [str(answer.message), str(first.message)]
    .map(
      (part) =>
        part
          ?.split(/\s+/)
          .filter((word) => word !== "")
          .join(" ") ?? "",
    )
    .filter((part) => part !== "");
  if (parts.length === 0) return "";
  const env = { ...process.env, GITHUB_TOKEN: token };
  const text = redact(parts.join(": "), env);
  return text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH - 3)}...` : text;
}

export function parsePullRequest(raw: unknown): PullRequest {
  const pr = obj(raw);
  const head = obj(pr.head);
  const base = obj(pr.base);
  const number = pr.number;
  const headSha = str(head.sha);
  if (typeof number !== "number" || headSha === undefined) {
    throw new Error("GitHub pull request answer has no number or head sha");
  }
  const merged = pr.merged === true || str(pr.merged_at) !== undefined;
  return {
    number,
    headSha,
    headRef: str(head.ref) ?? "",
    baseRef: str(base.ref) ?? "",
    state: merged ? "merged" : pr.state === "closed" ? "closed" : "open",
    body: str(pr.body) ?? "",
  };
}

export function parseIssueComments(raw: unknown): IssueComment[] {
  return list(raw).flatMap((item) => {
    const c = obj(item);
    const id = c.id;
    const body = str(c.body);
    if (typeof id !== "number" || body === undefined) return [];
    return [
      {
        id,
        login: str(obj(c.user).login) ?? "",
        body,
        createdAt: str(c.created_at) ?? "",
        updatedAt: str(c.updated_at) ?? "",
      },
    ];
  });
}

export function parseCheckRuns(raw: unknown): CheckRun[] {
  return list(obj(raw).check_runs).map((item) => {
    const run = obj(item);
    return {
      id: typeof run.id === "number" ? run.id : 0,
      url: str(run.html_url) ?? "",
      name: str(run.name) ?? "",
      appSlug: str(obj(run.app).slug) ?? "",
      headSha: str(run.head_sha) ?? "",
      status: str(run.status) ?? "",
      conclusion: str(run.conclusion) ?? null,
      startedAt: str(run.started_at) ?? null,
      completedAt: str(run.completed_at) ?? null,
    };
  });
}

/** Parses the GraphQL `reviewThreads` answer; the first comment of a thread is its finding. */
export function parseReviewThreads(raw: unknown): { headSha: string; threads: ReviewThread[] } {
  const pr = obj(obj(obj(obj(raw).data).repository).pullRequest);
  const headSha = str(pr.headRefOid);
  if (headSha === undefined) throw new Error("GitHub reviewThreads answer has no pull request");
  const threads = list(obj(pr.reviewThreads).nodes).map((item) => {
    const t = obj(item);
    const first = obj(list(obj(t.comments).nodes)[0]);
    const comments = list(obj(t.recent).nodes).map((node): ReviewComment => {
      const c = obj(node);
      return {
        id: typeof c.databaseId === "number" ? c.databaseId : null,
        author: str(obj(c.author).login) ?? "",
        body: str(c.body) ?? "",
        createdAt: str(c.createdAt) ?? "",
      };
    });
    return {
      id: str(t.id) ?? "",
      commentId: typeof first.databaseId === "number" ? first.databaseId : null,
      comments,
      isResolved: t.isResolved === true,
      isOutdated: t.isOutdated === true,
      path: str(t.path) ?? "",
      line: typeof t.line === "number" ? t.line : null,
      author: str(obj(first.author).login) ?? "",
      body: str(first.body) ?? "",
    };
  });
  return { headSha, threads };
}

/**
 * Comments read per review thread: a thread of the crew's reply and Gitar's answers stays far below
 * it, so the marker of a reply is found again after a restart.
 */
export const THREAD_COMMENTS = 50;

const REVIEW_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      reviewThreads(first: 100) {
        nodes { id isResolved isOutdated path line
          comments(first: 1) { nodes { databaseId author { login } body createdAt } }
          recent: comments(last: ${THREAD_COMMENTS}) {
            nodes { databaseId author { login } body createdAt } } }
      }
    }
  }
}`;

/** Parses the GraphQL `lastEditedAt` answer: GitHub's own time of the last body or title edit. */
export function parseLastEditedAt(raw: unknown): string | null {
  const pr = obj(obj(obj(obj(raw).data).repository).pullRequest);
  if (!("lastEditedAt" in pr)) throw new Error("GitHub lastEditedAt answer has no pull request");
  return str(pr.lastEditedAt) ?? null;
}

const LAST_EDITED_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { lastEditedAt }
  }
}`;

export class GithubClient {
  readonly repo: string;
  readonly owner: string;
  private readonly apiUrl: string;

  constructor(private readonly options: GithubClientOptions) {
    if (options.token === "")
      throw new Error(`${options.tokenVariable ?? "GITHUB_TOKEN"} is empty`);
    const [owner, name] = options.repo.split("/");
    if (owner === undefined || owner === "" || name === undefined || name === "") {
      throw new Error("repo must be owner/name");
    }
    this.repo = options.repo;
    this.owner = owner;
    let base = options.apiUrl ?? "https://api.github.com";
    // Trailing slashes are cut by hand: no regular expression, so no backtracking.
    while (base.endsWith("/")) base = base.slice(0, -1);
    this.apiUrl = base;
  }

  async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.options.fetch(`${this.apiUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.options.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    const pathOnly = path.split("?")[0] ?? path;
    if (!response.ok) {
      let detail = "";
      try {
        detail = githubErrorDetail(await response.json(), this.options.token);
      } catch {
        // An answer that is no JSON adds nothing to the message.
        detail = "";
      }
      throw new GithubError(
        response.status,
        `GitHub ${method} ${pathOnly} answered HTTP ${response.status}${detail === "" ? "" : `: ${detail}`}`,
      );
    }
    return response.status === 204 ? {} : response.json();
  }

  private async pages(path: string): Promise<unknown[]> {
    const out: unknown[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= MAX_PAGES; page++) {
      const items = list(
        await this.request("GET", `${path}${sep}per_page=${PER_PAGE}&page=${page}`),
      );
      out.push(...items);
      if (items.length < PER_PAGE) break;
    }
    return out;
  }

  // Reads: no effect needed.

  async pullRequest(n: number): Promise<PullRequest> {
    return parsePullRequest(await this.request("GET", `/repos/${this.repo}/pulls/${n}`));
  }

  /** The pull request from `branch` whose body carries `marker`, open or closed. */
  async findPullRequest(branch: string, marker: string): Promise<PullRequest | undefined> {
    const head = encodeURIComponent(`${this.owner}:${branch}`);
    const all = await this.pages(`/repos/${this.repo}/pulls?state=all&head=${head}`);
    return all
      .map((raw) => parsePullRequest(raw))
      .find((pr) => pr.headRef === branch && pr.body.includes(markerComment(marker)));
  }

  /** Every pull request of the repository, open or closed (up to the page limit). Read only. */
  async listPullRequests(): Promise<PullRequest[]> {
    return (await this.pages(`/repos/${this.repo}/pulls?state=all`)).map((raw) =>
      parsePullRequest(raw),
    );
  }

  async issueComments(n: number): Promise<IssueComment[]> {
    return parseIssueComments(await this.pages(`/repos/${this.repo}/issues/${n}/comments`));
  }

  async findComment(n: number, marker: string): Promise<IssueComment | undefined> {
    const tag = markerComment(marker);
    return (await this.issueComments(n)).find((c) => c.body.includes(tag));
  }

  async checkRuns(sha: string): Promise<CheckRun[]> {
    return parseCheckRuns(
      await this.request(
        "GET",
        `/repos/${this.repo}/commits/${sha}/check-runs?per_page=${PER_PAGE}`,
      ),
    );
  }

  /**
   * The log of an Actions job as text (`GET /repos/{repo}/actions/jobs/{id}/logs`; GitHub answers
   * with a redirect that `fetch` follows). Throws when it cannot be read.
   */
  async jobLog(jobId: number): Promise<string> {
    const path = `/repos/${this.repo}/actions/jobs/${jobId}/logs`;
    const response = await this.options.fetch(`${this.apiUrl}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.options.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new GithubError(response.status, `GitHub GET ${path} answered HTTP ${response.status}`);
    }
    if (response.text === undefined) throw new Error(`GitHub GET ${path} gave no text body`);
    return response.text();
  }

  async reviewThreads(n: number): Promise<{ headSha: string; threads: ReviewThread[] }> {
    const name = this.repo.slice(this.owner.length + 1);
    return parseReviewThreads(
      await this.request("POST", "/graphql", {
        query: REVIEW_THREADS_QUERY,
        variables: { owner: this.owner, name, number: n },
      }),
    );
  }

  /** When GitHub last saw the body or title edited; `null` when it never was. */
  async lastEditedAt(n: number): Promise<string | null> {
    const name = this.repo.slice(this.owner.length + 1);
    return parseLastEditedAt(
      await this.request("POST", "/graphql", {
        query: LAST_EDITED_QUERY,
        variables: { owner: this.owner, name, number: n },
      }),
    );
  }

  /** The commit a branch points at, or `undefined` when the branch does not exist. */
  async branchSha(branch: string): Promise<string | undefined> {
    try {
      const ref = await this.request(
        "GET",
        `/repos/${this.repo}/git/ref/heads/${encodeURIComponent(branch)}`,
      );
      return str(obj(obj(ref).object).sha);
    } catch (error) {
      if (error instanceof GithubError && error.status === 404) return undefined;
      throw error;
    }
  }

  /** A file's text at `ref`, or `undefined` when it does not exist. */
  async fileText(path: string, ref: string): Promise<string | undefined> {
    try {
      const raw = obj(
        await this.request(
          "GET",
          `/repos/${this.repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
        ),
      );
      const content = str(raw.content);
      return content === undefined ? undefined : Buffer.from(content, "base64").toString("utf8");
    } catch (error) {
      if (error instanceof GithubError && error.status === 404) return undefined;
      throw error;
    }
  }

  private window() {
    return {
      ...(this.options.visibilityWindowMs === undefined
        ? {}
        : { visibilityWindowMs: this.options.visibilityWindowMs }),
      ...(this.options.pollIntervalMs === undefined
        ? {}
        : { pollIntervalMs: this.options.pollIntervalMs }),
    };
  }

  // Writes: each through effect().

  /** Points `branch` at `sha` once; an existing branch is the trace a restart finds. */
  async createBranch(
    ctx: CrewContext,
    spec: { key: string; branch: string; sha: string },
  ): Promise<{ branch: string; sha: string }> {
    const { result } = await effect(ctx, {
      key: spec.key,
      action: "create_branch",
      ...this.window(),
      reconcile: async () => {
        const sha = await this.branchSha(spec.branch);
        return sha === undefined ? undefined : { branch: spec.branch, sha };
      },
      act: async () => {
        await this.request("POST", `/repos/${this.repo}/git/refs`, {
          ref: `refs/heads/${spec.branch}`,
          sha: spec.sha,
        });
        return { branch: spec.branch, sha: spec.sha };
      },
    });
    return result;
  }

  /**
   * Commits `files` on top of `branch` and moves the branch, once. The commit message carries the
   * marker; `reconcile` reads `markerFile` on the branch and finds the write when it holds `marker`.
   */
  async pushFiles(
    ctx: CrewContext,
    spec: {
      key: string;
      branch: string;
      message: string;
      files: ReadonlyArray<{ path: string; content: string }>;
      markerFile: string;
      marker: string;
    },
  ): Promise<{ sha: string }> {
    const { result } = await effect(ctx, {
      key: spec.key,
      action: "push_files",
      ...this.window(),
      reconcile: async () => {
        const text = await this.fileText(spec.markerFile, spec.branch);
        if (text?.trim() !== spec.marker) return undefined;
        const sha = await this.branchSha(spec.branch);
        return sha === undefined ? undefined : { sha };
      },
      act: async () => {
        const parent = await this.branchSha(spec.branch);
        if (parent === undefined) throw new Error(`branch ${spec.branch} does not exist`);
        const parentCommit = obj(
          await this.request("GET", `/repos/${this.repo}/git/commits/${parent}`),
        );
        const baseTree = str(obj(parentCommit.tree).sha);
        if (baseTree === undefined) throw new Error(`commit ${parent} has no tree`);
        const files = [...spec.files, { path: spec.markerFile, content: `${spec.marker}\n` }];
        return this.commitTree({
          branch: spec.branch,
          parent,
          baseTree,
          entries: files.map((f) => ({
            path: f.path,
            mode: "100644",
            type: "blob",
            content: f.content,
          })),
          message: spec.message,
          marker: spec.marker,
        });
      },
    });
    return result;
  }

  /** Whether `commit` is `head` or an ancestor of it (GitHub's compare: `identical` or `ahead`). */
  async contains(head: string, commit: string): Promise<boolean> {
    if (head === commit) return true;
    const answer = obj(
      await this.request(
        "GET",
        `/repos/${this.repo}/compare/${encodeURIComponent(commit)}...${encodeURIComponent(head)}`,
      ),
    );
    const status = str(answer.status);
    if (status === undefined) throw new Error("GitHub compare answer has no status");
    return status === "identical" || status === "ahead";
  }

  /**
   * Makes one commit of `entries` on top of `baseTree` with `parent` as its parent and `marker` in the
   * message body, then moves `branch` to it without force. `extraParents` follow `parent`: a branch
   * made on an older base gets the new base as a second parent, so the pull request's merge base is
   * the new base and its diff shows only the migration.
   */
  private async commitTree(spec: {
    branch: string;
    parent: string;
    /** More parents after `parent`, for a branch made on an older base. */
    extraParents?: readonly string[];
    baseTree: string;
    entries: TreeEntry[];
    message: string;
    marker: string;
  }): Promise<{ sha: string }> {
    const tree = obj(
      await this.request("POST", `/repos/${this.repo}/git/trees`, {
        base_tree: spec.baseTree,
        tree: spec.entries,
      }),
    );
    const commit = obj(
      await this.request("POST", `/repos/${this.repo}/git/commits`, {
        message: `${spec.message}\n\n${spec.marker}`,
        tree: str(tree.sha),
        parents: [spec.parent, ...(spec.extraParents ?? [])],
      }),
    );
    const sha = str(commit.sha);
    if (sha === undefined) throw new Error("GitHub git/commits answer has no sha");
    // Not forced: a branch that moved meanwhile refuses, and the next run reconciles.
    await this.request(
      "PATCH",
      `/repos/${this.repo}/git/refs/heads/${encodeURIComponent(spec.branch)}`,
      { sha, force: false },
    );
    return { sha };
  }

  /**
   * Pushes a module's patch as one commit on `branch`, once. The branch is created at `baseSha` with
   * `createBranch`; the commit holds the patch on top of the base tree, with `marker` in the message
   * body and no marker file, so the pull request diff is only the migration. `reconcile` reads the
   * branch head: a head commit whose message holds `marker` is the finished write; a branch still at
   * `baseSha` is not. The commit carries no author or committer, so GitHub sets the token's account and the
   * real time. A crash after the commit and before the ref move leaves a commit no branch points at;
   * the retry makes a new one and moves the ref without force, so the branch gets exactly one.
   */
  async pushPatch(
    ctx: CrewContext,
    spec: {
      key: string;
      branch: string;
      baseSha: string;
      message: string;
      marker: string;
      files: readonly PatchFile[];
    },
  ): Promise<{ sha: string }> {
    if (spec.files.length === 0) throw new Error(`the patch for ${spec.branch} is empty`);
    // Checked before any write: a binary file or a symlink never leaves a half-made branch.
    const entries = patchTreeEntries(spec.files);
    await this.createBranch(ctx, {
      key: `${spec.key}:branch`,
      branch: spec.branch,
      sha: spec.baseSha,
    });
    const { result } = await effect(ctx, {
      key: spec.key,
      action: "push_patch",
      ...this.window(),
      reconcile: async () => {
        const head = await this.branchSha(spec.branch);
        if (head === undefined) return undefined;
        const commit = obj(await this.request("GET", `/repos/${this.repo}/git/commits/${head}`));
        return str(commit.message)?.includes(spec.marker) === true ? { sha: head } : undefined;
      },
      act: async () => {
        const parent = await this.branchSha(spec.branch);
        if (parent === undefined) throw new Error(`branch ${spec.branch} does not exist`);
        const baseCommit = obj(
          await this.request("GET", `/repos/${this.repo}/git/commits/${spec.baseSha}`),
        );
        const baseTree = str(obj(baseCommit.tree).sha);
        if (baseTree === undefined) throw new Error(`commit ${spec.baseSha} has no tree`);
        // The tree is the base tree plus the patch, whatever an older attempt left on the branch.
        // A branch made on an older base gets `baseSha` as a second parent, so the merge base of the
        // pull request is the new base and its diff shows only the migration.
        const extra = (await this.contains(parent, spec.baseSha)) ? [] : [spec.baseSha];
        return this.commitTree({
          branch: spec.branch,
          parent,
          ...(extra.length === 0 ? {} : { extraParents: extra }),
          baseTree,
          entries,
          message: spec.message,
          marker: spec.marker,
        });
      },
    });
    return result;
  }

  /** The open pull requests from `branch` into `base`. Read only. */
  async openPullRequests(branch: string, base: string): Promise<PullRequest[]> {
    const head = encodeURIComponent(`${this.owner}:${branch}`);
    const all = await this.pages(
      `/repos/${this.repo}/pulls?state=open&head=${head}&base=${encodeURIComponent(base)}`,
    );
    return all
      .map((raw) => parsePullRequest(raw))
      .filter((pr) => pr.state === "open" && pr.headRef === branch && pr.baseRef === base);
  }

  private emit(ctx: CrewContext, kind: string, data: JsonObject): void {
    appendEvent(ctx.runDir, {
      ts: new Date().toISOString(),
      epoch: ctx.epoch,
      agent: ctx.agent,
      kind,
      repo: this.repo,
      data,
    });
  }

  /**
   * Opens the pull request once; found again by its branch and the marker in its body. An open pull
   * request of the crew from the same branch into the same base (an older patch) is updated with
   * this patch's title and body, its pull request markers kept and this one's added. One a person
   * opened is left alone and refused.
   */
  async openPullRequest(
    ctx: CrewContext,
    spec: {
      key: string;
      branch: string;
      base: string;
      title: string;
      body: string;
      marker: string;
    },
  ): Promise<{ number: number; headSha: string }> {
    const { result } = await effect(ctx, {
      key: spec.key,
      action: "open_pull_request",
      ...this.window(),
      reconcile: async () => {
        const found = await this.findPullRequest(spec.branch, spec.marker);
        return found === undefined ? undefined : { number: found.number, headSha: found.headSha };
      },
      act: async () => {
        const existing = (await this.openPullRequests(spec.branch, spec.base))[0];
        if (existing !== undefined) {
          const kept = pullRequestMarkers(existing.body);
          if (kept.length === 0) {
            this.emit(ctx, "pull_request_taken", {
              prNumber: existing.number,
              branch: spec.branch,
            });
            throw new Error(
              `pull request #${existing.number} is open from ${spec.branch}: a person's pull request already uses this branch`,
            );
          }
          const marker = markerComment(spec.marker);
          const markers = [...kept.filter((m) => m !== marker), marker];
          const updated = parsePullRequest(
            await this.request("PATCH", `/repos/${this.repo}/pulls/${existing.number}`, {
              title: spec.title,
              body: `${spec.body}\n\n${markers.join("\n")}`,
            }),
          );
          this.emit(ctx, "pull_request_updated", {
            prNumber: updated.number,
            branch: spec.branch,
          });
          return { number: updated.number, headSha: updated.headSha };
        }
        const pr = parsePullRequest(
          await this.request("POST", `/repos/${this.repo}/pulls`, {
            title: spec.title,
            head: spec.branch,
            base: spec.base,
            body: `${spec.body}\n\n${markerComment(spec.marker)}`,
          }),
        );
        return { number: pr.number, headSha: pr.headSha };
      },
    });
    return result;
  }

  /**
   * Starts the scan job of `headSha` again by closing and reopening the pull request, once per failed
   * scan run (see `restartScan`). Returns the new scan check run.
   */
  async restartScan(
    ctx: CrewContext,
    spec: ScanRestartSpec,
    options: ScanRestartOptions = {},
  ): Promise<ScanRestartTrace> {
    return restartScan(
      ctx,
      {
        repo: this.repo,
        pullRequest: (n) => this.pullRequest(n),
        // Only called inside the `effect()` of `restartScan`.
        setPullRequestState: async (n, state) => {
          await this.request("PATCH", `/repos/${this.repo}/pulls/${n}`, { state });
        },
        checkRuns: (sha) => this.checkRuns(sha),
      },
      spec,
      {
        ...(this.options.pollIntervalMs === undefined
          ? {}
          : { pollIntervalMs: this.options.pollIntervalMs }),
        ...options,
      },
    );
  }

  /** Adds a marker comment to the body of a pull request once; found again in the body. */
  async markBody(
    ctx: CrewContext,
    spec: { key: string; prNumber: number; marker: string },
  ): Promise<{ changed: boolean }> {
    const { result } = await effect<{ changed: boolean }>(ctx, {
      key: spec.key,
      action: "mark_pull_request",
      ...this.window(),
      reconcile: async () => {
        const pr = await this.pullRequest(spec.prNumber);
        return pr.body.includes(markerComment(spec.marker)) ? { changed: false } : undefined;
      },
      act: async () => {
        const pr = await this.pullRequest(spec.prNumber);
        await this.request("PATCH", `/repos/${this.repo}/pulls/${spec.prNumber}`, {
          body: `${pr.body}\n\n${markerComment(spec.marker)}`,
        });
        return { changed: true };
      },
    });
    return result;
  }

  /** Posts a comment once; found again by its marker. */
  async comment(
    ctx: CrewContext,
    spec: { key: string; prNumber: number; body: string; marker: string },
  ): Promise<{ id: number }> {
    const { result } = await effect(ctx, {
      key: spec.key,
      action: "comment",
      ...this.window(),
      reconcile: async () => {
        const found = await this.findComment(spec.prNumber, spec.marker);
        return found === undefined ? undefined : { id: found.id };
      },
      act: async () => {
        const created = obj(
          await this.request("POST", `/repos/${this.repo}/issues/${spec.prNumber}/comments`, {
            body: `${spec.body}\n\n${markerComment(spec.marker)}`,
          }),
        );
        if (typeof created.id !== "number") throw new Error("GitHub comment answer has no id");
        return { id: created.id };
      },
    });
    return result;
  }

  /**
   * Replies once in the review thread of the comment `commentId`; found again by its marker among
   * the thread's comments, so a restart never replies twice.
   */
  async replyToReview(
    ctx: CrewContext,
    spec: { key: string; prNumber: number; commentId: number; body: string; marker: string },
  ): Promise<{ id: number; createdAt: string }> {
    const tag = markerComment(spec.marker);
    const { result } = await effect(ctx, {
      key: spec.key,
      action: "review_reply",
      ...this.window(),
      reconcile: async () => {
        const { threads } = await this.reviewThreads(spec.prNumber);
        for (const thread of threads) {
          const found = (thread.comments ?? []).find((c) => c.body.includes(tag));
          if (found !== undefined) return { id: found.id ?? 0, createdAt: found.createdAt };
        }
        return undefined;
      },
      act: async () => {
        const created = obj(
          await this.request(
            "POST",
            `/repos/${this.repo}/pulls/${spec.prNumber}/comments/${spec.commentId}/replies`,
            { body: `${spec.body}\n\n${tag}` },
          ),
        );
        if (typeof created.id !== "number") throw new Error("GitHub reply answer has no id");
        return { id: created.id, createdAt: str(created.created_at) ?? new Date().toISOString() };
      },
    });
    return result;
  }
}
