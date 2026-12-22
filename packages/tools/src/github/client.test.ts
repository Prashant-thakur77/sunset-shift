import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { type CrewContext, durablePaths, EffectClaims } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { FakeGithub, KilledError } from "../test-support/github-fake.js";
import {
  GithubClient,
  GithubError,
  githubErrorDetail,
  githubToken,
  PR_MARKER_PREFIX,
  parsePullRequest,
  pullRequestMarkers,
} from "./client.js";
import { appendReceipt, receiptsFile, verifyReceipts } from "./receipts.js";
import {
  collectTemplates,
  pushTemplates,
  TEMPLATE_MARKER_FILE,
  templatesHash,
} from "./templates.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

function context(): CrewContext {
  const dir = scratchDir("github-client");
  const paths = durablePaths(join(dir, "state"));
  const claims = new EffectClaims(paths.claims);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  open.push(claims, ledger);
  return { epoch: "e1", agent: "gatekeeper", runDir: join(dir, "run"), ledger, claims };
}

function client(fake: FakeGithub): GithubClient {
  return new GithubClient({
    repo: "fork/repo",
    token: "secret-token",
    fetch: fake.fetch,
    visibilityWindowMs: 50,
    pollIntervalMs: 5,
  });
}

const ROOT = join(import.meta.dirname, "../../../..");

describe("GithubClient", () => {
  it("validates its inputs and keeps the token in the header", async () => {
    expect(() => githubToken({})).toThrow("GITHUB_TOKEN is not set");
    expect(githubToken({ GH: " x " }, "GH")).toBe("x");
    expect(
      () => new GithubClient({ repo: "x", token: "t", fetch: new FakeGithub().fetch }),
    ).toThrow("owner/name");
    expect(
      () => new GithubClient({ repo: "a/b", token: "", fetch: new FakeGithub().fetch }),
    ).toThrow("GITHUB_TOKEN is empty");
    const fake = new FakeGithub();
    const c = client(fake);
    await expect(c.pullRequest(99)).rejects.toThrow(GithubError);
    await expect(c.pullRequest(99)).rejects.not.toThrow("secret-token");
    expect(await c.branchSha("nope")).toBeUndefined();
    expect(await c.fileText("x", "main")).toBeUndefined();
    expect([...fake.auth]).toEqual(["Bearer secret-token"]);
    expect(fake.urls.every((u) => !u.includes("secret-token"))).toBe(true);
    expect(() => parsePullRequest({})).toThrow("no number");
  });

  it("opens a pull request and a comment once, even after a kill after each write", async () => {
    const fake = new FakeGithub();
    const ctx = context();
    await client(fake).createBranch(ctx, { key: "b", branch: "mig", sha: "c0" });
    // GitHub opens no pull request without a commit over base: the branch gets one first.
    fake.push("mig", "c9");
    let kill = true;
    fake.killAfter = () => kill;
    const spec = { key: "pr", branch: "mig", base: "main", title: "T", body: "B", marker: "m:1" };
    await expect(client(fake).openPullRequest(ctx, spec)).rejects.toThrow(KilledError);
    kill = false;
    const pr = await client(fake).openPullRequest(ctx, spec);
    expect(fake.pulls).toHaveLength(1);
    expect(pr.number).toBe(fake.pulls[0]?.number);
    kill = true;
    const comment = { key: "c", prNumber: pr.number, body: "hello", marker: "m:c" };
    await expect(client(fake).comment(ctx, comment)).rejects.toThrow(KilledError);
    kill = false;
    await client(fake).comment(ctx, comment);
    await client(fake).comment(ctx, comment);
    expect(fake.comments[String(pr.number)]).toHaveLength(1);
    expect(await client(fake).findPullRequest("mig", "m:other")).toBeUndefined();
  });

  it("pushes the review templates once per content, in their own commit", async () => {
    const files = collectTemplates(ROOT, join(ROOT, "recipes/java17"));
    const paths = files.map((f) => f.path);
    expect(paths).toContain(".gitar/rules/no-test-edits.md");
    expect(paths).toContain(".gitar/rules/no-quality-gate-change.md");
    expect(paths).toContain(".gitar/review/java17.md");
    const fake = new FakeGithub();
    const ctx = context();
    fake.killAfter = (op) => op === "update_ref";
    await expect(pushTemplates(ctx, client(fake), "main", files)).rejects.toThrow(KilledError);
    fake.killAfter = () => false;
    const first = await pushTemplates(ctx, client(fake), "main", files);
    expect(first.hash).toBe(templatesHash(files));
    expect(fake.writes.filter((w) => w === "update_ref")).toHaveLength(1);
    // A fresh ledger (another night) still finds the commit by its marker file.
    const again = await pushTemplates(context(), client(fake), "main", files);
    expect(again.sha).toBe(first.sha);
    expect(fake.writes.filter((w) => w === "update_ref")).toHaveLength(1);
    expect(await client(fake).fileText(TEMPLATE_MARKER_FILE, "main")).toContain(first.hash);
    await expect(pushTemplates(ctx, client(fake), "main", [])).rejects.toThrow("no review");
    await expect(
      client(fake).pushFiles(context(), {
        key: "k",
        branch: "gone",
        message: "m",
        files: [],
        markerFile: "f",
        marker: "x",
      }),
    ).rejects.toThrow("does not exist");
  });
});

describe("FakeGithub pull requests", () => {
  const spec = { key: "pr", branch: "mig", base: "main", title: "T", body: "B", marker: "m" };

  it("answers 422 for a head branch that does not exist", async () => {
    const fake = new FakeGithub();
    await expect(client(fake).openPullRequest(context(), spec)).rejects.toThrow(
      "GitHub POST /repos/fork/repo/pulls answered HTTP 422",
    );
    expect(fake.pulls).toEqual([]);
  });

  it("answers 422 when head and base are the same commit", async () => {
    const fake = new FakeGithub();
    fake.branches.mig = "c0";
    await expect(client(fake).openPullRequest(context(), spec)).rejects.toThrow("HTTP 422");
    expect(fake.pulls).toEqual([]);
  });
});

describe("GithubClient.openPullRequest on a branch with an open pull request", () => {
  const OLD = "sunset-shift:pr:old";
  const NEW = "sunset-shift:pr:new";
  const spec = { key: "pr2", branch: "mig", base: "main", title: "T2", body: "B2", marker: NEW };
  const seeded = (
    pr: Partial<{ body: string; state: "open" | "closed"; merged: boolean; base: string }> = {},
  ): FakeGithub => {
    const fake = new FakeGithub();
    fake.branches.mig = "c9";
    fake.pulls.push({
      number: 7,
      head: { ref: "mig", sha: "c9" },
      base: { ref: pr.base ?? "main" },
      body: pr.body ?? `B1\n\n<!-- ${OLD} -->`,
      state: pr.state ?? "open",
      merged: pr.merged ?? false,
    });
    fake.next = 8;
    return fake;
  };
  const events = (ctx: CrewContext): string[] => {
    const file = join(ctx.runDir, "events.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  };

  it("updates the crew's open pull request with one PATCH and keeps both markers", async () => {
    const fake = seeded();
    const ctx = context();
    const pr = await client(fake).openPullRequest(ctx, spec);
    expect(pr).toEqual({ number: 7, headSha: "c9" });
    expect(fake.writes).toEqual(["mark_pull_request"]);
    expect(fake.pulls).toHaveLength(1);
    expect(fake.pulls[0]?.body).toBe(`B2\n\n<!-- ${OLD} -->\n<!-- ${NEW} -->`);
    expect(events(ctx).some((line) => line.includes('"kind":"pull_request_updated"'))).toBe(true);
    // Run again, another night: found by its marker, nothing written.
    expect(await client(fake).openPullRequest(context(), spec)).toEqual(pr);
    expect(fake.writes).toEqual(["mark_pull_request"]);
  });

  it("after a crash behind the PATCH, neither patches again nor posts", async () => {
    const fake = seeded();
    const ctx = context();
    fake.killAfter = (op) => op === "mark_pull_request";
    await expect(client(fake).openPullRequest(ctx, spec)).rejects.toThrow(KilledError);
    fake.killAfter = () => false;
    const pr = await client(fake).openPullRequest(ctx, spec);
    expect(pr.number).toBe(7);
    expect(fake.writes).toEqual(["mark_pull_request"]);
    expect(fake.pulls).toHaveLength(1);
  });

  it("refuses a person's open pull request on the branch and writes nothing", async () => {
    const fake = seeded({ body: "opened by hand" });
    const ctx = context();
    await expect(client(fake).openPullRequest(ctx, spec)).rejects.toThrow(
      "pull request #7 is open from mig: a person's pull request already uses this branch",
    );
    expect(fake.writes).toEqual([]);
    expect(fake.pulls[0]?.body).toBe("opened by hand");
    expect(events(ctx).some((line) => line.includes('"kind":"pull_request_taken"'))).toBe(true);
  });

  it("posts a new pull request when the branch's one is closed or merged", async () => {
    for (const old of [{ state: "closed" as const }, { state: "closed" as const, merged: true }]) {
      const fake = seeded(old);
      const pr = await client(fake).openPullRequest(context(), spec);
      expect(pr.number).toBe(8);
      expect(fake.writes).toEqual(["open_pull_request"]);
    }
  });

  it("posts a new pull request when the open one has another base", async () => {
    const fake = seeded({ base: "develop" });
    const pr = await client(fake).openPullRequest(context(), spec);
    expect(pr.number).toBe(8);
    expect(fake.writes).toEqual(["open_pull_request"]);
    expect(fake.pulls[0]?.body).toContain(OLD);
  });

  it("reads the markers of a body once each, skipping unfinished ones", () => {
    expect(
      pullRequestMarkers(
        `x <!-- ${OLD} --> <!-- other --> <!-- ${OLD} --> <!-- ${PR_MARKER_PREFIX}a\nb --> <!-- ${NEW}`,
      ),
    ).toEqual([`<!-- ${OLD} -->`]);
  });
});

describe("GithubClient.jobLog and check runs", () => {
  const make = (answer: { ok: boolean; status: number; text?: string }) => {
    const urls: string[] = [];
    const c = new GithubClient({
      repo: "fork/repo",
      token: "secret-token",
      fetch: async (url) => {
        urls.push(url);
        return {
          ok: answer.ok,
          status: answer.status,
          json: async () => ({
            check_runs: [
              { id: 9, html_url: "https://h/job/9", name: "scan", head_sha: "abc" },
              { name: "bare" },
            ],
          }),
          ...(answer.text === undefined ? {} : { text: async () => answer.text ?? "" }),
        };
      },
    });
    return { c, urls };
  };

  it("reads a job's log as text and the id and URL of check runs", async () => {
    const { c, urls } = make({ ok: true, status: 200, text: "[ERROR] x" });
    expect(await c.jobLog(9)).toBe("[ERROR] x");
    expect(urls[0]).toBe("https://api.github.com/repos/fork/repo/actions/jobs/9/logs");
    const runs = await c.checkRuns("abc");
    expect(runs.map((r) => [r.id, r.url])).toEqual([
      [9, "https://h/job/9"],
      [0, ""],
    ]);
  });

  it("throws for a log it cannot read", async () => {
    await expect(make({ ok: false, status: 410 }).c.jobLog(9)).rejects.toThrow("HTTP 410");
    await expect(make({ ok: true, status: 200 }).c.jobLog(9)).rejects.toThrow("no text body");
  });
});

describe("GithubClient.request errors", () => {
  const answering = (status: number, json: () => Promise<unknown>): GithubClient =>
    new GithubClient({
      repo: "fork/repo",
      token: "secret-token-value",
      fetch: async () => ({ ok: false, status, json }),
    });

  it("adds GitHub's message and first error, redacted, on one line", async () => {
    const leaked = `ghp_${"a".repeat(30)}`;
    const c = answering(422, async () => ({
      message: "Validation Failed",
      errors: [
        { message: `A pull request already exists for fork:mig.\n${leaked} secret-token-value` },
        { message: "second" },
      ],
    }));
    const error = await c.request("POST", "/repos/fork/repo/pulls", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubError);
    expect((error as GithubError).status).toBe(422);
    const text = (error as GithubError).message;
    expect(text).toBe(
      "GitHub POST /repos/fork/repo/pulls answered HTTP 422: Validation Failed: A pull request already exists for fork:mig. [redacted] [redacted:GITHUB_TOKEN]",
    );
    expect(text).not.toContain(leaked);
    expect(text).not.toContain("second");
  });

  it("keeps the detail to 200 characters and adds nothing for a body that is no JSON", async () => {
    const long = answering(422, async () => ({ message: "x".repeat(500) }));
    const error = (await long.request("GET", "/x").catch((e: unknown) => e)) as Error;
    expect(error.message.length).toBe("GitHub GET /x answered HTTP 422: ".length + 200);
    const broken = answering(502, async () => {
      throw new SyntaxError("Unexpected token <");
    });
    await expect(broken.request("GET", "/x?a=1")).rejects.toThrow(
      /^GitHub GET \/x answered HTTP 502$/,
    );
    expect(githubErrorDetail({ errors: [{ code: "invalid" }] }, "t")).toBe("");
    expect(githubErrorDetail("plain", "t")).toBe("");
  });
});

describe("GithubClient.pushPatch", () => {
  const text = (s: string) => new TextEncoder().encode(s);
  const seed = (): FakeGithub => {
    const fake = new FakeGithub();
    fake.trees.t0 = { "pom.xml": "<old/>", "gone.txt": "bye", "keep.txt": "same" };
    return fake;
  };
  const spec = {
    key: "push",
    branch: "sunset/core",
    baseSha: "c0",
    message: "Migrate core with java17",
    marker: "sunset-shift:patch:abc",
    files: [
      { path: "pom.xml", content: text("<new/>"), executable: false },
      { path: "run.sh", content: text("#!/bin/sh\n"), executable: true },
      { path: "gone.txt", deleted: true as const },
    ],
  };

  it("creates the branch and commits added, modified and deleted files with their modes", async () => {
    const fake = seed();
    const { sha } = await client(fake).pushPatch(context(), spec);
    expect(fake.branches["sunset/core"]).toBe(sha);
    const commit = fake.commits[sha];
    expect(commit?.parents).toEqual(["c0"]);
    expect(commit?.message).toBe("Migrate core with java17\n\nsunset-shift:patch:abc");
    expect(fake.trees[commit?.tree ?? ""]).toEqual({
      "pom.xml": "<new/>",
      "keep.txt": "same",
      "run.sh": "#!/bin/sh\n",
    });
    expect(fake.modes[commit?.tree ?? ""]).toMatchObject({
      "pom.xml": "100644",
      "run.sh": "100755",
    });
    expect(fake.writes).toEqual(["create_branch", "create_commit", "update_ref"]);
    // No fixed author or committer: GitHub sets the token's account and the real time.
    expect(commit).not.toHaveProperty("author");
    // A pull request can now be opened from the branch.
    const pr = await client(fake).openPullRequest(context(), {
      key: "pr",
      branch: "sunset/core",
      base: "main",
      title: "T",
      body: "B",
      marker: "m",
    });
    expect(pr.headSha).toBe(sha);
  });

  it("after a crash between the commit and the ref move, leaves one commit on the branch", async () => {
    const fake = seed();
    const ctx = context();
    fake.killAfter = (op) => op === "create_commit";
    await expect(client(fake).pushPatch(ctx, spec)).rejects.toThrow(KilledError);
    expect(fake.branches["sunset/core"]).toBe("c0");
    fake.killAfter = () => false;
    const { sha } = await client(fake).pushPatch(ctx, spec);
    // The first commit stays behind with no branch on it; the branch holds only the retry's commit.
    expect(fake.writes.filter((w) => w === "create_commit")).toHaveLength(2);
    expect(fake.branches["sunset/core"]).toBe(sha);
    expect(fake.commits[sha]?.parents).toEqual(["c0"]);
    expect(fake.commits[sha]?.message).toContain(spec.marker);
    expect(fake.writes.filter((w) => w === "update_ref")).toHaveLength(1);
    // Another night, with a fresh ledger, finds the commit by its marker and writes nothing.
    const before = fake.writes.length;
    expect(await client(fake).pushPatch(context(), spec)).toEqual({ sha });
    expect(fake.writes).toHaveLength(before);
  });

  it("bases a new push on a moved base: the base is a second parent, the tree the new base's", async () => {
    const fake = seed();
    const first = await client(fake).pushPatch(context(), spec);
    // A person merged a test pull request: main moved from c0 to c1, which adds a test file.
    fake.trees.t1 = { ...fake.trees.t0, "FooTest.java": "test" };
    fake.commits.c1 = { tree: "t1", parents: ["c0"], message: "merge tests" };
    fake.branches.main = "c1";
    const moved = { ...spec, key: "push-c1", baseSha: "c1", marker: "sunset-shift:patch:def" };
    const { sha } = await client(fake).pushPatch(context(), moved);
    expect(fake.branches["sunset/core"]).toBe(sha);
    expect(fake.commits[sha]?.parents).toEqual([first.sha, "c1"]);
    expect(fake.trees[fake.commits[sha]?.tree ?? ""]).toMatchObject({ "FooTest.java": "test" });
    // Pushed again on the same base: one parent, the branch already holds c1.
    const again = { ...moved, key: "push-c1-2", marker: "sunset-shift:patch:ghi" };
    const next = await client(fake).pushPatch(context(), again);
    expect(fake.commits[next.sha]?.parents).toEqual([sha]);
  });

  it("refuses a binary file, a symlink and an empty patch before any write", async () => {
    const fake = seed();
    const binary = {
      path: "img/logo.png",
      content: new Uint8Array([137, 80, 0, 1]),
      executable: false,
    };
    await expect(client(fake).pushPatch(context(), { ...spec, files: [binary] })).rejects.toThrow(
      "binary file, img/logo.png",
    );
    const invalid = { path: "bad.bin", content: new Uint8Array([0xff, 0xfe]), executable: false };
    await expect(client(fake).pushPatch(context(), { ...spec, files: [invalid] })).rejects.toThrow(
      "bad.bin",
    );
    const link = { path: "lib", content: text("target"), executable: false, symlink: true };
    await expect(client(fake).pushPatch(context(), { ...spec, files: [link] })).rejects.toThrow(
      "symlink, lib",
    );
    await expect(client(fake).pushPatch(context(), { ...spec, files: [] })).rejects.toThrow(
      "empty",
    );
    expect(fake.writes).toEqual([]);
  });
});

describe("proof receipts", () => {
  it("chains receipts, skips a repeat and notices a dropped last entry", async () => {
    const { runDir } = context();
    const evidence = {
      repo: "fork/repo",
      module: "core",
      prNumber: 1,
      headSha: "h1",
      mergeCommit: "m1",
      checks: [
        { name: "sonar", status: "passed" as const, detail: "ok" },
        { name: "vortex", status: "not_run" as const, detail: "off" },
      ],
    };
    const a = appendReceipt(runDir, evidence, "2026-12-17T00:00:00.000Z");
    expect(appendReceipt(runDir, evidence, "2026-12-17T00:00:00.000Z")).toEqual(a);
    const b = appendReceipt(runDir, { ...evidence, mergeCommit: "m2" }, "2026-12-17T00:00:00.000Z");
    expect(b.prevHash).toBe(a.hash);
    expect(verifyReceipts(runDir, b.hash)).toEqual({ ok: true });
    expect(verifyReceipts(runDir, a.hash).ok).toBe(false);
    const { readFileSync, writeFileSync } = await import("node:fs");
    const lines = readFileSync(receiptsFile(runDir), "utf8").trim().split("\n");
    writeFileSync(receiptsFile(runDir), `${lines.reverse().join("\n")}\n`);
    expect(verifyReceipts(runDir)).toEqual({ ok: false, why: "entry 2 breaks the chain" });
  });
});
