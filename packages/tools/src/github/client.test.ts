import { join } from "node:path";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { type CrewContext, durablePaths, EffectClaims } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { FakeGithub, KilledError } from "../test-support/github-fake.js";
import { GithubClient, GithubError, githubToken, parsePullRequest } from "./client.js";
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
