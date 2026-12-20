/**
 * The GitHub reads and writes the crew needs, over the REST and GraphQL APIs. `fetch` is injected,
 * so tests make no request. The token goes only into the `Authorization` header and never into a
 * message. Every write goes through `effect()` and leaves a marker so a restart finds it again: a
 * pull request by its branch and a marker in its body, a comment by its marker, a commit by its
 * message marker.
 */
import { type CrewContext, effect } from "@sunset-shift/core";

export type GithubFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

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
  name: string;
  appSlug: string;
  headSha: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface ReviewThread {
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

/** The author and committer of a migration commit; with a fixed date, a repeated commit is the same. */
export const PATCH_AUTHOR = {
  name: "Sunset Shift",
  email: "sunset-shift@users.noreply.github.com",
} as const;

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
    return {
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

const REVIEW_THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      headRefOid
      reviewThreads(first: 100) {
        nodes { id isResolved isOutdated path line
          comments(first: 1) { nodes { author { login } body createdAt } } }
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
      throw new GithubError(
        response.status,
        `GitHub ${method} ${pathOnly} answered HTTP ${response.status}`,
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
        const tree = obj(
          await this.request("POST", `/repos/${this.repo}/git/trees`, {
            base_tree: baseTree,
            tree: files.map((f) => ({
              path: f.path,
              mode: "100644",
              type: "blob",
              content: f.content,
            })),
          }),
        );
        const commit = obj(
          await this.request("POST", `/repos/${this.repo}/git/commits`, {
            message: `${spec.message}\n\n${spec.marker}`,
            tree: str(tree.sha),
            parents: [parent],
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
      },
    });
    return result;
  }

  /**
   * Pushes a module's patch as one commit on `branch`, once. The branch is created at `baseSha` with
   * `createBranch`; the commit holds the patch on top of the base tree, with `marker` in the message
   * body and no marker file, so the pull request diff is only the migration. `reconcile` reads the
   * branch head: a head commit whose message holds `marker` is the finished write; a branch still at
   * `baseSha` is not. With `date`, the commit is the same object when it is made again after a crash
   * before the ref moved, so the branch never gets a second one. The ref is moved without force.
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
      /** ISO time of the author and committer; fixed, so a repeated commit has the same sha. */
      date?: string;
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
        const tree = obj(
          await this.request("POST", `/repos/${this.repo}/git/trees`, {
            base_tree: baseTree,
            tree: entries,
          }),
        );
        const who =
          spec.date === undefined
            ? {}
            : {
                author: { ...PATCH_AUTHOR, date: spec.date },
                committer: { ...PATCH_AUTHOR, date: spec.date },
              };
        const commit = obj(
          await this.request("POST", `/repos/${this.repo}/git/commits`, {
            message: `${spec.message}\n\n${spec.marker}`,
            tree: str(tree.sha),
            parents: [parent],
            ...who,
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
      },
    });
    return result;
  }

  /** Opens the pull request once; found again by its branch and the marker in its body. */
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
}
