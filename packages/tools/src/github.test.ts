import { MergeRefusedError } from "@sunset-shift/saga";
import { describe, expect, it } from "vitest";
import { type GhResult, GithubMergeRemote, revertBranch } from "./github.js";

type Call = readonly string[];

function remote(answers: Array<GhResult | ((args: Call) => GhResult)>, extra = {}) {
  const calls: Call[] = [];
  const queue = [...answers];
  const run = async (args: Call): Promise<GhResult> => {
    calls.push(args);
    const next = queue.shift();
    if (next === undefined) throw new Error(`unexpected call ${args.join(" ")}`);
    return typeof next === "function" ? next(args) : next;
  };
  const sleeps: number[] = [];
  const github = new GithubMergeRemote({
    repo: "o/r",
    run,
    mergeableDelayMs: 5,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...extra,
  });
  return { github, calls, sleeps };
}

const ok = (body: unknown): GhResult => ({ exitCode: 0, stdout: JSON.stringify(body), stderr: "" });
const fail = (status: number, message: string): GhResult => ({
  exitCode: 1,
  stdout: JSON.stringify({ message }),
  stderr: `gh: ${message} (HTTP ${status})`,
});

describe("getPullRequest", () => {
  it("maps open, closed and merged", async () => {
    const { github, calls } = remote([
      ok({ state: "open", head: { sha: "h" } }),
      ok({ state: "closed", merged: false, head: { sha: "h" } }),
      ok({ state: "closed", merged: true, head: { sha: "h" }, merge_commit_sha: "m" }),
    ]);
    expect(await github.getPullRequest(1)).toEqual({ state: "open", headSha: "h" });
    expect(await github.getPullRequest(1)).toEqual({ state: "closed", headSha: "h" });
    expect(await github.getPullRequest(1)).toEqual({
      state: "merged",
      headSha: "h",
      mergeCommit: "m",
    });
    expect(calls[0]).toEqual(["api", "repos/o/r/pulls/1"]);
  });

  it("throws on an error, a non-object answer, bad JSON and a missing head", async () => {
    const { github } = remote([
      fail(500, "boom"),
      ok([]),
      { exitCode: 0, stdout: "<html>", stderr: "" },
      ok({ state: "open" }),
    ]);
    await expect(github.getPullRequest(1)).rejects.toThrow(/HTTP 500/);
    await expect(github.getPullRequest(1)).rejects.toThrow(/not an object/);
    await expect(github.getPullRequest(1)).rejects.toThrow(/not JSON/);
    await expect(github.getPullRequest(1)).rejects.toThrow(/no head sha/);
  });
});

describe("isOnBase", () => {
  it("throws on a status GitHub does not define", async () => {
    const { github } = remote([ok({ status: "weird" }), ok({})]);
    await expect(github.isOnBase("s", "main")).rejects.toThrow(/unexpected status/);
    await expect(github.isOnBase("s", "main")).rejects.toThrow(/unexpected status/);
  });

  it("throws on 404, which is not an answer about the commit", async () => {
    const { github } = remote([fail(404, "Not Found")]);
    await expect(github.isOnBase("s", "main")).rejects.toThrow(/HTTP 404/);
  });

  it("is true for behind or identical, false for ahead and diverged", async () => {
    const { github } = remote([
      ok({ status: "behind" }),
      ok({ status: "identical" }),
      ok({ status: "ahead" }),
      ok({ status: "diverged" }),
    ]);
    expect(await github.isOnBase("s", "main")).toBe(true);
    expect(await github.isOnBase("s", "main")).toBe(true);
    expect(await github.isOnBase("s", "main")).toBe(false);
    expect(await github.isOnBase("s", "main")).toBe(false);
  });

  it("throws on any other failure, which is not an answer", async () => {
    const { github } = remote([fail(502, "Bad Gateway")]);
    await expect(github.isOnBase("s", "main")).rejects.toThrow(/HTTP 502/);
  });
});

describe("merge", () => {
  it("sends the expected head sha as an argument array", async () => {
    const { github, calls } = remote([ok({ mergeable: true }), ok({ merged: true, sha: "m1" })]);
    expect(await github.merge(7, "h1")).toEqual({ mergeCommit: "m1" });
    expect(calls[1]).toEqual([
      "api",
      "--method",
      "PUT",
      "repos/o/r/pulls/7/merge",
      "-f",
      "sha=h1",
      "-f",
      "merge_method=merge",
    ]);
  });

  it("waits while mergeable is unknown", async () => {
    const { github, sleeps } = remote([
      ok({ mergeable: null }),
      ok({ mergeable: null }),
      ok({ mergeable: true }),
      ok({ merged: true, sha: "m1" }),
    ]);
    await github.merge(7, "h1");
    expect(sleeps).toEqual([5, 5]);
  });

  it("refuses with mergeable_unknown when it stays unknown", async () => {
    const { github } = remote([ok({ mergeable: null }), ok({ mergeable: null })], {
      mergeableAttempts: 2,
    });
    await expect(github.merge(7, "h1")).rejects.toMatchObject({ reason: "mergeable_unknown" });
  });

  it("refuses with not_mergeable on a conflict", async () => {
    const { github } = remote([ok({ mergeable: false })]);
    await expect(github.merge(7, "h1")).rejects.toBeInstanceOf(MergeRefusedError);
  });

  it("maps 405, 409 and a moved head to refusals", async () => {
    const { github } = remote([
      ok({ mergeable: true }),
      fail(405, "Pull Request is not mergeable"),
      ok({ mergeable: true }),
      fail(409, "Merge conflict"),
      ok({ mergeable: true }),
      fail(409, "Head branch was modified. Review and try the merge again."),
    ]);
    await expect(github.merge(7, "h1")).rejects.toMatchObject({ reason: "merge_refused_405" });
    await expect(github.merge(7, "h1")).rejects.toMatchObject({ reason: "merge_refused_409" });
    await expect(github.merge(7, "h1")).rejects.toMatchObject({ reason: "head_moved" });
  });

  it("throws a plain error on other failures and an answer without a commit", async () => {
    const { github } = remote([
      ok({ mergeable: true }),
      fail(500, "boom"),
      ok({ mergeable: true }),
      ok({ merged: false }),
    ]);
    const first = await github.merge(7, "h1").catch((e: unknown) => e);
    expect(first).toBeInstanceOf(Error);
    expect(first).not.toBeInstanceOf(MergeRefusedError);
    await expect(github.merge(7, "h1")).rejects.toThrow(/no merge commit/);
  });
});

describe("revert", () => {
  it("finds a revert by its branch, or none", async () => {
    const { github, calls } = remote([ok([{ number: 12 }]), ok([])]);
    expect(await github.findRevert("mk")).toEqual({ prNumber: 12 });
    expect(await github.findRevert("mk")).toBeUndefined();
    expect(calls[0]?.[1]).toContain(encodeURIComponent(`o:${revertBranch("mk")}`));
  });

  it("rejects a non-list answer and a failure", async () => {
    const { github } = remote([ok({}), fail(500, "x"), { exitCode: 0, stdout: "no", stderr: "" }]);
    await expect(github.findRevert("mk")).rejects.toThrow(/not a list/);
    await expect(github.findRevert("mk")).rejects.toThrow(/HTTP 500/);
    await expect(github.findRevert("mk")).rejects.toThrow(/not JSON/);
  });

  it("opens a revert pull request on the default branch", async () => {
    const { github, calls } = remote([
      ok({ default_branch: "main" }),
      ok({ parents: [{ sha: "p1" }, { sha: "p2" }] }),
      ok({ tree: { sha: "t1" } }),
      ok({ sha: "r1" }),
      ok({}),
      ok({ number: 31 }),
    ]);
    expect(await github.openRevert("m1", "mk")).toEqual({ prNumber: 31 });
    const pr = calls[5] ?? [];
    expect(pr).toContain(`head=${revertBranch("mk")}`);
    expect(pr).toContain("base=main");
    expect(pr.join(" ")).toContain("<!-- mk -->");
  });

  it("goes on when the branch exists and finds the pull request after a 422", async () => {
    const { github } = remote(
      [
        ok({ parents: [{ sha: "p1" }] }),
        ok({ tree: { sha: "t1" } }),
        ok({ sha: "r1" }),
        fail(422, "Reference already exists"),
        fail(422, "A pull request already exists"),
        ok([{ number: 44 }]),
      ],
      { baseBranch: "main" },
    );
    expect(await github.openRevert("m1", "mk")).toEqual({ prNumber: 44 });
  });

  it("throws when the pull request cannot be created", async () => {
    const { github } = remote(
      [
        ok({ parents: [{ sha: "p1" }] }),
        ok({ tree: { sha: "t1" } }),
        ok({ sha: "r1" }),
        ok({}),
        fail(500, "boom"),
      ],
      { baseBranch: "main" },
    );
    await expect(github.openRevert("m1", "mk")).rejects.toThrow(/HTTP 500/);
  });

  it("throws when the commit has no parent, tree or number", async () => {
    const a = remote([ok({ parents: [] })], { baseBranch: "main" });
    await expect(a.github.openRevert("m1", "mk")).rejects.toThrow(/no parent/);
    const b = remote([ok({ parents: [{ sha: "p" }] }), ok({})], { baseBranch: "main" });
    await expect(b.github.openRevert("m1", "mk")).rejects.toThrow(/no tree/);
    const c = remote(
      [
        ok({ parents: [{ sha: "p" }] }),
        ok({ tree: { sha: "t" } }),
        ok({ sha: "r" }),
        ok({}),
        ok({}),
      ],
      { baseBranch: "main" },
    );
    await expect(c.github.openRevert("m1", "mk")).rejects.toThrow(/no number/);
    const d = remote([ok({})]);
    await expect(d.github.openRevert("m1", "mk")).rejects.toThrow(/default_branch/);
  });
});
