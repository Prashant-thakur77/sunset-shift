import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_GATES } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { parseCheckRuns, parseIssueComments, parseReviewThreads } from "./client.js";
import {
  blockingFindings,
  type GitarSnapshot,
  gitarGate,
  parseFindingSummary,
  parseGitarComment,
  readGitar,
} from "./gates/gitar.js";
import { pollWithBackoff } from "./gates/poll.js";
import { analyzedCommit, readGateStatus, SonarGate } from "./gates/sonar.js";

const FIX = join(import.meta.dirname, "fixtures");
const load = (name: string): unknown => JSON.parse(readFileSync(join(FIX, name), "utf8"));
const HEAD = "da4f9b83ca480c58dca2a9d865591f8a05326b09";
const cfg = DEFAULT_GATES.gitar;

function snapshot(): GitarSnapshot {
  return {
    headSha: HEAD,
    checkRuns: parseCheckRuns(load("pr12-check-runs.json")),
    comments: parseIssueComments(load("pr12-issue-comments.json")),
    threads: parseReviewThreads(load("pr12-review-threads.json")),
  };
}

const gitarBody = () => snapshot().comments[0]?.body ?? "";
const noSleep = { sleep: async () => {}, initialDelayMs: 1 };

describe("Gitar parser on saved responses", () => {
  it("reads the approved verdict and closed findings of pull request 12", () => {
    const review = parseGitarComment(gitarBody());
    expect(review?.verdict).toBe("Approved");
    expect(review?.findings).toEqual([
      { kind: "Bug", title: expect.stringContaining("Re-admission"), open: false },
      { kind: "Edge Case", title: expect.stringContaining("maxOutputBytes"), open: false },
    ]);
    expect(review?.brokenRules).toEqual([]);
  });

  it("counts the verdict for the head: check completed, comment updated after it started", () => {
    const r = readGitar(snapshot());
    expect(r.state).toBe("verdict");
    if (r.state === "verdict") {
      expect(blockingFindings(r.review, r.threadFindings, cfg)).toEqual([]);
      expect(r.threadFindings.every((f) => !f.open)).toBe(true);
    }
  });

  it("gives no verdict for another head, a running check, an old comment or no comment", () => {
    expect(readGitar({ ...snapshot(), headSha: "other" }).state).toBe("no_verdict");
    const s = snapshot();
    const running = s.checkRuns.map((r) => ({ ...r, status: "in_progress" }));
    expect(readGitar({ ...s, checkRuns: running })).toEqual({
      state: "no_verdict",
      why: "Gitar check run is in_progress",
    });
    const old = s.comments.map((c) => ({ ...c, updatedAt: "2026-12-17T05:00:00Z" }));
    expect(readGitar({ ...s, comments: old }).state).toBe("no_verdict");
    expect(readGitar({ ...s, comments: [] }).state).toBe("no_verdict");
    expect(readGitar({ ...s, threads: { ...s.threads, headSha: "x" } }).state).toBe("no_verdict");
  });

  it("treats an unknown format as no verdict", () => {
    expect(parseGitarComment("<summary><b>Code Review</b> <kbd>🤷 Thinking</kbd>")).toBeUndefined();
    expect(parseGitarComment("hello")).toBeUndefined();
    expect(parseGitarComment("<summary><b>Code Review</b> <kbd>✅ Approved")).toBeUndefined();
    const s = snapshot();
    const odd = s.comments.map((c) => ({
      ...c,
      body: c.body.replace("✅ Approved</kbd>", "✨ Shipped</kbd>"),
    }));
    expect(readGitar({ ...s, comments: odd })).toEqual({
      state: "no_verdict",
      why: "unknown Gitar comment format",
    });
  });

  it("parses finding summaries and ignores unknown kinds", () => {
    expect(parseFindingSummary("<summary>⚠️ <b>Security:</b> x</summary>")).toEqual({
      kind: "Security",
      title: "x",
      open: true,
    });
    expect(parseFindingSummary("<summary>⚠️ <b>Style:</b> x</summary>")).toBeUndefined();
    expect(parseFindingSummary("<summary>⚠️ Bug x</summary>")).toBeUndefined();
    expect(parseFindingSummary("<summary>⚠️ <b>Bug x</summary>")).toBeUndefined();
    expect(parseFindingSummary("<summary>Bug</summary>")).toBeUndefined();
  });

  it("blocks on changes requested, an open Bug or Security finding, and a broken rule", () => {
    const body = gitarBody()
      .replace("✅ Approved</kbd>", "⚠️ Changes requested</kbd>")
      .replace("<summary>✅ <b>Bug:</b>", "<summary>⚠️ <b>Bug:</b>")
      .replace("✅ External writes", "❌ External writes");
    const review = parseGitarComment(body);
    expect(review).toBeDefined();
    if (review === undefined) return;
    const out = blockingFindings(review, [], cfg);
    expect(out).toContain("verdict: Changes requested");
    expect(out.some((f) => f.startsWith("Bug:"))).toBe(true);
    expect(out.some((f) => f.startsWith("rule broken:"))).toBe(true);
    expect(
      blockingFindings(review, [], {
        ...cfg,
        blockingVerdicts: [],
        blockingKinds: [],
        brokenRuleBlocks: false,
      }),
    ).toEqual([]);
  });

  it("blocks on an open Security review thread", () => {
    const s = snapshot();
    const thread = s.threads.threads[0];
    if (thread === undefined) throw new Error("fixture");
    const open = {
      ...thread,
      isResolved: false,
      isOutdated: false,
      body: thread.body.replace("<b>Bug:</b>", "<b>Security:</b>"),
    };
    const r = readGitar({ ...s, threads: { ...s.threads, threads: [open] } });
    expect(r.state).toBe("verdict");
    if (r.state === "verdict") {
      expect(blockingFindings(r.review, r.threadFindings, cfg)).toEqual([
        expect.stringContaining("Security:"),
      ]);
    }
    const other = { ...open, author: "someone" };
    const r2 = readGitar({
      ...s,
      threads: { ...s.threads, threads: [other, { ...open, body: "no" }] },
    });
    expect(r2.state === "verdict" && r2.threadFindings).toEqual([]);
  });
});

describe("gitarGate", () => {
  const source = (s: GitarSnapshot) => ({
    checkRuns: async () => s.checkRuns,
    issueComments: async () => s.comments,
    reviewThreads: async () => s.threads,
  });

  it("a green Gitar check with a blocking finding fails", async () => {
    const s = snapshot();
    const body = gitarBody().replace("<summary>✅ <b>Bug:</b>", "<summary>⚠️ <b>Bug:</b>");
    expect(s.checkRuns.find((r) => r.name === "Gitar")?.conclusion).toBe("success");
    const events: string[] = [];
    const result = await gitarGate(
      source({ ...s, comments: s.comments.map((c, i) => (i === 0 ? { ...c, body } : c)) }),
      12,
      HEAD,
      cfg,
      { ...noSleep, timeoutMs: 10 },
      (kind) => events.push(kind),
    );
    expect(result.status).toBe("failed");
    expect(events).toContain("gitar.failed");
  });

  it("passes the saved approved review and parks on a time limit", async () => {
    const pass = await gitarGate(
      source(snapshot()),
      12,
      HEAD,
      cfg,
      { ...noSleep, timeoutMs: 10 },
      () => {},
    );
    expect(pass.status).toBe("passed");
    let t = 0;
    const events: string[] = [];
    const parked = await gitarGate(
      {
        ...source(snapshot()),
        checkRuns: async () => {
          throw new Error("down");
        },
      },
      12,
      HEAD,
      cfg,
      { ...noSleep, timeoutMs: 5, now: () => (t += 3) },
      (kind) => events.push(kind),
    );
    expect(parked).toMatchObject({ status: "parked", reason: "gitar_timeout" });
    expect(events).toContain("gitar.read_failed");
    const waiting = await gitarGate(
      source({ ...snapshot(), comments: [] }),
      12,
      HEAD,
      cfg,
      { ...noSleep, timeoutMs: 0 },
      (k) => events.push(k),
    );
    expect(waiting.status).toBe("parked");
    expect(events).toContain("gitar.no_verdict");
  });
});

describe("SonarQube gate", () => {
  it("reads the analyzed commit and gate status of saved responses", () => {
    const list = load("sonar-project-pull-requests.json");
    expect(analyzedCommit(list, "12")).toBe(HEAD);
    expect(analyzedCommit(list, "13")).toBeUndefined();
    expect(analyzedCommit({}, "12")).toBeUndefined();
    expect(readGateStatus(load("sonar-gate-pr12.json"))).toEqual({ status: "OK" });
    expect(readGateStatus(load("sonar-gate-missing.json")).status).toBe("unknown");
    expect(readGateStatus({ projectStatus: { status: "NONE" } })).toEqual({
      status: "unknown",
      why: "quality gate status NONE",
    });
    expect(
      readGateStatus({
        projectStatus: {
          status: "ERROR",
          conditions: [
            {
              status: "ERROR",
              metricKey: "new_coverage",
              actualValue: "50",
              comparator: "LT",
              errorThreshold: "80",
            },
            { status: "OK" },
          ],
        },
      }),
    ).toEqual({ status: "ERROR", failed: ["new_coverage 50 (LT 80)"] });
  });

  function gate(answers: { list: unknown; status: unknown; ok?: boolean }) {
    const urls: string[] = [];
    const g = new SonarGate({
      token: "t",
      projectKey: "p",
      baseUrl: "https://sonar.test/",
      fetch: async (url, init) => {
        urls.push(url);
        expect(init.headers.Authorization).toMatch(/^Basic /);
        const body = url.includes("project_pull_requests") ? answers.list : answers.status;
        return {
          ok: answers.ok ?? true,
          status: answers.ok === false ? 404 : 200,
          json: async () => body,
        };
      },
    });
    return { g, urls };
  }

  it("passes only for the head commit", async () => {
    const list = load("sonar-project-pull-requests.json");
    const { g, urls } = gate({ list, status: load("sonar-gate-pr12.json") });
    expect((await g.check(12, HEAD))?.status).toBe("passed");
    expect(urls.every((u) => !u.includes("t@") && u.startsWith("https://sonar.test/api/"))).toBe(
      true,
    );
    expect(await g.check(12, "older")).toBeUndefined();
  });

  it("never passes NONE, an unknown pull request or an error answer", async () => {
    const list = load("sonar-project-pull-requests.json");
    expect(
      await gate({ list, status: { projectStatus: { status: "NONE" } } }).g.check(12, HEAD),
    ).toBeUndefined();
    expect(
      await gate({ list, status: load("sonar-gate-missing.json") }).g.check(12, HEAD),
    ).toBeUndefined();
    expect(await gate({ list, status: {}, ok: false }).g.check(12, HEAD)).toBeUndefined();
    const events: string[] = [];
    const parked = await gate({ list, status: load("sonar-gate-missing.json") }).g.waitFor(
      12,
      HEAD,
      { ...noSleep, timeoutMs: 0 },
      (k) => events.push(k),
    );
    expect(parked).toMatchObject({ status: "parked", reason: "sonar_timeout" });
    expect(events).toEqual(["sonar.waiting", "sonar.timeout"]);
  });

  it("fails with the failed conditions, and reports read errors", async () => {
    const list = load("sonar-project-pull-requests.json");
    const status = {
      projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_bugs" }] },
    };
    const failed = await gate({ list, status }).g.waitFor(
      12,
      HEAD,
      { ...noSleep, timeoutMs: 0 },
      () => {},
    );
    expect(failed).toMatchObject({ status: "failed", findings: ["new_bugs ? (? ?)"] });
    const events: string[] = [];
    const broken = new SonarGate({
      token: "t",
      projectKey: "p",
      fetch: async () => {
        throw new Error("down");
      },
    });
    await broken.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, (k) => events.push(k));
    expect(events).toContain("sonar.read_failed");
    expect(
      () =>
        new SonarGate({
          token: "",
          projectKey: "p",
          fetch: async () => {
            throw new Error();
          },
        }),
    ).toThrow("SONARQUBE_TOKEN is empty");
  });
});

describe("pollWithBackoff", () => {
  it("doubles the pause up to the cap and stops at the limit", async () => {
    const pauses: number[] = [];
    let t = 0;
    const out = await pollWithBackoff(async () => ({ done: false }), {
      timeoutMs: 100,
      initialDelayMs: 10,
      maxDelayMs: 30,
      now: () => t,
      sleep: async (ms) => {
        pauses.push(ms);
        t += ms;
      },
    });
    expect(out).toBeUndefined();
    expect(pauses).toEqual([10, 20, 30, 30, 10]);
  });
});
