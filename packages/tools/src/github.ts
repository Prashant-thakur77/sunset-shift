import { createHash } from "node:crypto";
import { MergeRefusedError, type MergeRemote } from "@sunset-shift/saga";

export interface GhResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs `gh` with an argument array. No shell is involved; tests inject a fake. */
export type GhRunner = (args: readonly string[]) => Promise<GhResult>;

export interface GithubMergeRemoteOptions {
  /** `owner/name`. */
  repo: string;
  run: GhRunner;
  /** The base branch for revert pull requests; the repository's default branch when unset. */
  baseBranch?: string;
  /** How often to ask again while GitHub has not computed `mergeable`. */
  mergeableAttempts?: number;
  mergeableDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

type Json = Record<string, unknown>;

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function httpStatus(result: GhResult): number | undefined {
  const match =
    /\(HTTP (\d{3})\)/.exec(result.stderr) ?? /"status":\s*"?(\d{3})/.exec(result.stdout);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function failure(what: string, result: GhResult): Error {
  const status = httpStatus(result);
  return new Error(
    `gh api ${what} failed${status === undefined ? "" : ` (HTTP ${status})`}: ${firstLine(result.stderr)}`,
  );
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

function parse(what: string, text: string): Json {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`gh api ${what}: answer is not JSON`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`gh api ${what}: answer is not an object`);
  }
  return value as Json;
}

const asString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const asObject = (value: unknown): Json =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};

/** Branch that carries a revert, derived from its marker so it can be found again. */
export function revertBranch(marker: string): string {
  return `sunset-shift/revert-${createHash("sha256").update(marker).digest("hex").slice(0, 16)}`;
}

/** `MergeRemote` over `gh api`. */
export class GithubMergeRemote implements MergeRemote {
  private readonly repo: string;
  private readonly run: GhRunner;
  private readonly sleep: (ms: number) => Promise<void>;
  private base: string | undefined;

  constructor(private readonly options: GithubMergeRemoteOptions) {
    this.repo = options.repo;
    this.run = options.run;
    this.sleep = options.sleep ?? realSleep;
    this.base = options.baseBranch;
  }

  private async get(path: string): Promise<GhResult> {
    return this.run(["api", path]);
  }

  private async send(
    method: string,
    path: string,
    fields: Record<string, string>,
  ): Promise<GhResult> {
    const args = ["api", "--method", method, path];
    for (const [key, value] of Object.entries(fields)) args.push("-f", `${key}=${value}`);
    return this.run(args);
  }

  private async pull(n: number): Promise<Json> {
    const what = `pulls/${n}`;
    const result = await this.get(`repos/${this.repo}/pulls/${n}`);
    if (result.exitCode !== 0) throw failure(what, result);
    return parse(what, result.stdout);
  }

  async getPullRequest(
    n: number,
  ): Promise<{ state: "open" | "closed" | "merged"; headSha: string; mergeCommit?: string }> {
    const pr = await this.pull(n);
    const headSha = asString(asObject(pr.head).sha);
    if (headSha === undefined) throw new Error(`gh api pulls/${n}: no head sha`);
    const merged = pr.merged === true || asString(pr.merged_at) !== undefined;
    const state = merged ? "merged" : pr.state === "closed" ? "closed" : "open";
    const mergeCommit = asString(pr.merge_commit_sha);
    return {
      state,
      headSha,
      ...(state === "merged" && mergeCommit !== undefined ? { mergeCommit } : {}),
    };
  }

  async isOnBase(sha: string, base: string): Promise<boolean> {
    const what = `compare ${base}...${sha}`;
    const result = await this.get(
      `repos/${this.repo}/compare/${encodeURIComponent(base)}...${sha}`,
    );
    // 404 also means a lost token, a renamed repository or a commit not visible yet: an error.
    if (result.exitCode !== 0) throw failure(what, result);
    const status = asString(parse(what, result.stdout).status);
    // `sha` is on `base` when it is behind it or the same commit.
    if (status === "behind" || status === "identical") return true;
    if (status === "ahead" || status === "diverged") return false;
    throw new Error(`gh api ${what}: unexpected status`);
  }

  async merge(n: number, expectedHeadSha: string): Promise<{ mergeCommit: string }> {
    const attempts = this.options.mergeableAttempts ?? 6;
    const delay = this.options.mergeableDelayMs ?? 2_000;
    for (let i = 0; ; i++) {
      const pr = await this.pull(n);
      if (pr.mergeable === false) {
        throw new MergeRefusedError("not_mergeable", `pull request ${n} is not mergeable`);
      }
      if (pr.mergeable === true) break;
      if (i + 1 >= attempts) {
        throw new MergeRefusedError(
          "mergeable_unknown",
          `GitHub has not computed mergeable for pull request ${n} after ${attempts} tries`,
        );
      }
      await this.sleep(delay);
    }
    const result = await this.send("PUT", `repos/${this.repo}/pulls/${n}/merge`, {
      sha: expectedHeadSha,
      merge_method: "merge",
    });
    if (result.exitCode !== 0) {
      const status = httpStatus(result);
      const text = `${result.stderr}${result.stdout}`;
      if (status === 409 && /head branch was modified/i.test(text)) {
        throw new MergeRefusedError(
          "head_moved",
          `pull request ${n} head moved: ${firstLine(result.stderr)}`,
        );
      }
      if (status === 405 || status === 409) {
        throw new MergeRefusedError(
          `merge_refused_${status}`,
          `GitHub refused to merge pull request ${n} (HTTP ${status}): ${firstLine(result.stderr)}`,
        );
      }
      throw failure(`pulls/${n}/merge`, result);
    }
    const body = parse(`pulls/${n}/merge`, result.stdout);
    const mergeCommit = asString(body.sha);
    if (body.merged !== true || mergeCommit === undefined) {
      throw new Error(`gh api pulls/${n}/merge: answer has no merge commit`);
    }
    return { mergeCommit };
  }

  private async baseBranch(): Promise<string> {
    if (this.base !== undefined) return this.base;
    const result = await this.get(`repos/${this.repo}`);
    if (result.exitCode !== 0) throw failure("repo", result);
    const name = asString(parse("repo", result.stdout).default_branch);
    if (name === undefined) throw new Error("gh api repo: no default_branch");
    this.base = name;
    return name;
  }

  async findRevert(marker: string): Promise<{ prNumber: number } | undefined> {
    const owner = this.repo.split("/")[0] ?? "";
    const head = encodeURIComponent(`${owner}:${revertBranch(marker)}`);
    const what = "pulls?head";
    const result = await this.get(`repos/${this.repo}/pulls?state=all&head=${head}`);
    if (result.exitCode !== 0) throw failure(what, result);
    let list: unknown;
    try {
      list = JSON.parse(result.stdout);
    } catch {
      throw new Error(`gh api ${what}: answer is not JSON`);
    }
    if (!Array.isArray(list)) throw new Error(`gh api ${what}: answer is not a list`);
    const first = asObject(list[0]);
    return typeof first.number === "number" ? { prNumber: first.number } : undefined;
  }

  /** Opens a pull request that reverts `mergeCommit`: a new commit with the first parent's tree. */
  async openRevert(mergeCommit: string, marker: string): Promise<{ prNumber: number }> {
    const base = await this.baseBranch();
    const branch = revertBranch(marker);
    const commit = await this.get(`repos/${this.repo}/git/commits/${mergeCommit}`);
    if (commit.exitCode !== 0) throw failure("git/commits", commit);
    const parents = parse("git/commits", commit.stdout).parents;
    const parent = asString(asObject(Array.isArray(parents) ? parents[0] : undefined).sha);
    if (parent === undefined) throw new Error(`commit ${mergeCommit} has no parent to revert to`);
    const parentCommit = await this.get(`repos/${this.repo}/git/commits/${parent}`);
    if (parentCommit.exitCode !== 0) throw failure("git/commits parent", parentCommit);
    const tree = asString(asObject(parse("git/commits parent", parentCommit.stdout).tree).sha);
    if (tree === undefined) throw new Error(`commit ${parent} has no tree`);

    const created = await this.send("POST", `repos/${this.repo}/git/commits`, {
      message: `Revert ${mergeCommit.slice(0, 12)}`,
      tree,
      "parents[]": mergeCommit,
    });
    if (created.exitCode !== 0) throw failure("git/commits create", created);
    const revertSha = asString(parse("git/commits create", created.stdout).sha);
    if (revertSha === undefined) throw new Error("gh api git/commits create: no sha");

    const ref = await this.send("POST", `repos/${this.repo}/git/refs`, {
      ref: `refs/heads/${branch}`,
      sha: revertSha,
    });
    // 422: the branch exists already, from an earlier attempt that died before opening the pull request.
    if (ref.exitCode !== 0 && httpStatus(ref) !== 422) throw failure("git/refs", ref);

    const pr = await this.send("POST", `repos/${this.repo}/pulls`, {
      title: `Revert ${mergeCommit.slice(0, 12)}`,
      head: branch,
      base,
      body: `Reverts ${mergeCommit}, which is not on the base branch or has no receipt.\n\n<!-- ${marker} -->`,
    });
    if (pr.exitCode !== 0) {
      if (httpStatus(pr) === 422) {
        const found = await this.findRevert(marker);
        if (found !== undefined) return found;
      }
      throw failure("pulls create", pr);
    }
    const number = parse("pulls create", pr.stdout).number;
    if (typeof number !== "number") throw new Error("gh api pulls create: no number");
    return { prNumber: number };
  }
}
