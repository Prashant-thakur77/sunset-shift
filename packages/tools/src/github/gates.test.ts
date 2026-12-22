import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_GATES } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { parseCheckRuns, parseIssueComments, parseReviewThreads } from "./client.js";
import {
  blockingFindings,
  decodeEntities,
  detailLines,
  findingEvidence,
  type GitarSnapshot,
  gitarGate,
  MAX_DETAIL_CHARS,
  parseFindingSummary,
  parseGitarComment,
  readDetails,
  readGitar,
  stripHtml,
} from "./gates/gitar.js";
import { pollWithBackoff } from "./gates/poll.js";
import { analyzedCommit, issueFinding, readGateStatus, SonarGate } from "./gates/sonar.js";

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
      {
        kind: "Bug",
        title: expect.stringContaining("Re-admission"),
        open: false,
        locations: ["packages/tools/src/delegated/admission.ts:236-243"],
        explanation: "The reservation key stays the same across attempts.",
      },
      {
        kind: "Edge Case",
        title: expect.stringContaining("maxOutputBytes"),
        open: false,
        locations: ["packages/core/src/preflight.ts:59-63"],
        explanation: "Keep a running byte count.",
      },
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
        "Security: Re-admission with same identity runs a paid trial outside the budget\n" +
          "explanation:\nThe reservation key stays the same across attempts.",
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

describe("Gitar finding details", () => {
  const cryptid = (): string =>
    parseIssueComments(load("cryptid1-issue-comments.json"))[0]?.body ?? "";

  it("reads three locations and an explanation holding the fix from the real comment", () => {
    const review = parseGitarComment(cryptid());
    if (review === undefined) throw new Error("fixture");
    expect(review.verdict).toBe("Changes requested");
    expect(review.findings).toHaveLength(1);
    const finding = review.findings[0];
    expect(finding?.kind).toBe("Bug");
    expect(finding?.title).toBe("Groovy 2.4 / Spock 1.1 test stack untouched for Java 17");
    expect(finding?.open).toBe(true);
    expect(finding?.locations).toEqual(["pom.xml:36", "pom.xml:40", "pom.xml:142"]);
    expect(finding?.explanation).toMatch(/^The compiler is moved to /);
    expect(finding?.explanation).toContain("Fix: upgrade Groovy and Spock to versions");
    expect(finding?.fix).toBeUndefined();
    const out = blockingFindings(review, [], cfg);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(
      /^Bug: Groovy 2\.4 \/ Spock 1\.1 test stack untouched for Java 17\nlocation: pom\.xml:36\nlocation: pom\.xml:40\nlocation: pom\.xml:142\nexplanation:\nThe compiler is moved to /,
    );
    expect(out[0]).not.toContain("suggested fix:");
    expect(out[1]).toBe("verdict: Changes requested");
  });

  it("hands over locations, explanation and the suggested fix with its code (made-up comment)", () => {
    const body = [
      "<details>",
      "<summary><b>Code Review</b> <kbd>⚠️ Changes requested</kbd> <kbd>0 closed / 1 findings</kbd></summary>",
      "",
      "<details>",
      "<summary>⚠️ <b>Bug:</b> Groovy 2.4 / Spock 1.1 test stack untouched for Java 17</summary>",
      "",
      "> <kbd>📄 pom.xml:48-61</kbd> <kbd>📄 src/test/groovy/cryptid/SightingSpec.groovy:1</kbd>",
      "> The patch sets <code>maven.compiler.release</code> to 17 but keeps <code>groovy-all</code> " +
        "2.4.21 and <code>spock-core</code> 1.1-groovy-2.4. Groovy 2.4 cannot read Java 17 class " +
        "files &amp; fails with <i>Unsupported class file major version 61</i>, so the Spock specs never run.",
      ">",
      "> <details>",
      "> <summary>Suggested fix</summary>",
      ">",
      "> ```xml",
      "> <dependency>",
      ">   <groupId>org.spockframework</groupId>",
      ">   <artifactId>spock-core</artifactId>",
      ">   <version>2.3-groovy-4.0</version>",
      ">   <scope>test</scope>",
      "> </dependency>",
      "> ```",
      "> Replace <code>groovy-all</code> with <code>org.apache.groovy:groovy</code> 4.0 and move " +
        "<code>gmavenplus-plugin</code> to 3.0.2.",
      "> </details>",
      "",
      "</details>",
      "",
      "</details>",
    ].join("\n");
    const review = parseGitarComment(body);
    if (review === undefined) throw new Error("made-up comment");
    const out = blockingFindings(review, [], cfg);
    expect(out).toEqual([
      [
        "Bug: Groovy 2.4 / Spock 1.1 test stack untouched for Java 17",
        "location: pom.xml:48-61",
        "location: src/test/groovy/cryptid/SightingSpec.groovy:1",
        "explanation:",
        "The patch sets maven.compiler.release to 17 but keeps groovy-all 2.4.21 and spock-core " +
          "1.1-groovy-2.4. Groovy 2.4 cannot read Java 17 class files & fails with Unsupported " +
          "class file major version 61, so the Spock specs never run.",
        "suggested fix:",
        "```xml",
        "<dependency>",
        "  <groupId>org.spockframework</groupId>",
        "  <artifactId>spock-core</artifactId>",
        "  <version>2.3-groovy-4.0</version>",
        "  <scope>test</scope>",
        "</dependency>",
        "```",
        "Replace groovy-all with org.apache.groovy:groovy 4.0 and move gmavenplus-plugin to 3.0.2.",
      ].join("\n"),
      "verdict: Changes requested",
    ]);
  });

  it("keeps one finding of a comment and its thread, with the longer text", () => {
    const review = parseGitarComment(cryptid());
    if (review === undefined) throw new Error("fixture");
    const bare = {
      kind: "Bug",
      title: "Groovy 2.4 / Spock 1.1 test stack untouched for Java 17",
      open: true,
    };
    const out = blockingFindings({ ...review, findings: [bare] }, review.findings, cfg);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain("location: pom.xml:142");
    expect(out[0]).toContain("explanation:");
  });

  it("counts a finding whose details cannot be read with its title alone", () => {
    const body = [
      "<summary><b>Code Review</b> <kbd>⚠️ Changes requested</kbd></summary>",
      "<details>",
      "<summary>⚠️ <b>Bug:</b> odd</summary>",
      "<!-- gitar:closure --><kbd>Resolved</kbd><!-- /gitar:closure -->",
      "<sub>Was this helpful?</sub>",
      "<unclosed",
      "</details>",
    ].join("\n");
    const review = parseGitarComment(body);
    expect(review?.findings).toEqual([{ kind: "Bug", title: "odd", open: true }]);
    expect(findingEvidence({ kind: "Bug", title: "odd", open: true })).toBe("Bug: odd");
  });

  it("cuts the explanation and the fix to 1,200 characters", () => {
    const long = "x".repeat(3000);
    const d = readDetails([long, "<b>Suggested fix:</b> do this", long]);
    expect(d.explanation).toHaveLength(MAX_DETAIL_CHARS);
    expect(d.explanation?.endsWith("…")).toBe(true);
    expect(d.fix?.startsWith("do this\n")).toBe(true);
    expect(d.fix).toHaveLength(MAX_DETAIL_CHARS);
  });

  it("strips tags and comments, decodes entities and keeps other text", () => {
    expect(stripHtml("a <b>b</b> <!-- c --> 1 < 2 &lt;i&gt; &#39;q&#x27; &nbsp;&bogus; &")).toBe(
      "a b  1 < 2 <i> 'q' \u00a0&bogus; &".replace("\u00a0", " "),
    );
    expect(decodeEntities("&#0; &#x; &#12x; &amp;amp; &AMP;")).toBe("&#0; &#x; &#12x; &amp; &");
    expect(stripHtml("text <!-- open")).toBe("text ");
    expect(detailLines(["<summary>x</summary>", "a", "</details>", "after"], 0)).toEqual(["a"]);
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
    await gate({ list, status }).g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, (k) =>
      events.push(k),
    );
    expect(events).toContain("sonar.issues_unavailable");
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

  it("hands back each open issue with its rule, file, line and message", async () => {
    const list = load("sonar-project-pull-requests.json");
    const status = {
      projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "new_bugs" }] },
    };
    const issues = {
      issues: [
        {
          key: "k1",
          rule: "java:S2095",
          message: "Use try-with-resources\nhere.",
          component: "p:src/main/java/Foo.java",
          line: 12,
        },
        { key: "k2", rule: "java:S1135", message: "Complete the task", component: "other" },
        { key: "k3", rule: "xml:S1", message: "m" },
      ],
    };
    const urls: string[] = [];
    const g = new SonarGate({
      token: "t",
      projectKey: "p",
      fetch: async (url) => {
        urls.push(url);
        const body = url.includes("project_pull_requests")
          ? list
          : url.includes("issues/search")
            ? issues
            : status;
        return { ok: true, status: 200, json: async () => body };
      },
    });
    expect(await g.check(12, HEAD)).toEqual({
      status: "failed",
      detail: `new-code gate ERROR for ${HEAD}`,
      findings: [
        "new_bugs ? (? ?)",
        "issue java:S2095 at src/main/java/Foo.java:12: Use try-with-resources here.",
        "issue java:S1135 at other: Complete the task",
        "issue xml:S1: m",
      ],
    });
    const search = urls.find((u) => u.includes("issues/search")) ?? "";
    expect(search).toContain("pullRequest=12");
    expect(search).toContain("resolved=false");
    expect(
      issueFinding(
        {
          key: "k",
          rule: "r",
          severity: "MAJOR",
          component: { untrusted: true, text: "p:a.ts" },
          message: { untrusted: true, text: "m" },
        },
        "p",
      ),
    ).toBe("issue r at a.ts: m");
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
