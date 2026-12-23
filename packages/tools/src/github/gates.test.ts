import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_GATES } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { type CheckRun, parseCheckRuns, parseIssueComments, parseReviewThreads } from "./client.js";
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
  readNotes,
  stripHtml,
} from "./gates/gitar.js";
import { pollWithBackoff } from "./gates/poll.js";
import {
  analyzedCommit,
  failedScanRun,
  issueFinding,
  readGateStatus,
  SCAN_LOG_MAX_CHARS,
  SonarGate,
  scanLogFindings,
} from "./gates/sonar.js";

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

  it("treats a comment that is still responding to feedback as no verdict", () => {
    const s = snapshot();
    const responding = s.comments.map((c, i) =>
      i === 0 ? { ...c, body: `Responding to your feedback\n\n${c.body}` } : c,
    );
    expect(readGitar({ ...s, comments: responding })).toEqual({
      state: "no_verdict",
      why: "Gitar is still responding to feedback",
    });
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

  const fleetman = (): GitarSnapshot => ({
    ...snapshot(),
    comments: parseIssueComments(load("fleetman2-issue-comments.json")),
  });

  it("reads the Blocked verdict, two open findings and the nested fixes of the real comment", () => {
    const review = parseGitarComment(fleetman().comments[0]?.body ?? "");
    if (review === undefined) throw new Error("fixture");
    expect(review.verdict).toBe("Blocked");
    expect(review.findings.filter((f) => f.open)).toHaveLength(2);
    expect(review.findings.map((f) => f.locations)).toEqual([["pom.xml:21-23"], ["pom.xml:37-51"]]);
    const [first, second] = review.findings;
    expect(first?.title).toBe("Docker image runs JRE 8, cannot load Java 17 bytecode");
    expect(first?.fix).toMatch(
      /^Use a Java 17 runtime base image so the bytecode the build produces can run in the container\.\n````\nFROM eclipse-temurin:17-jre\n/,
    );
    expect(first?.fix?.endsWith("````")).toBe(true);
    expect(first?.explanation).toMatch(/^The pom now sets /);
    expect(first?.explanation).not.toContain("Use a Java 17 runtime");
    expect(second?.fix).toContain("<artifactId>jaxb-api</artifactId>");
    expect(second?.fix).toMatch(/^Declare JAXB API and runtime explicitly/);
  });

  it("fails the gate on the real Blocked comment at once, both findings first, verdict last", async () => {
    const events: string[] = [];
    let slept = 0;
    const s = fleetman();
    const result = await gitarGate(
      {
        checkRuns: async () => s.checkRuns,
        issueComments: async () => s.comments,
        reviewThreads: async () => s.threads,
      },
      2,
      HEAD,
      cfg,
      {
        sleep: async () => {
          slept++;
        },
        initialDelayMs: 1,
        timeoutMs: 10,
      },
      (kind) => events.push(kind),
    );
    expect(result.status).toBe("failed");
    expect(slept).toBe(0);
    expect(events).toEqual(["gitar.waiting", "gitar.failed"]);
    const findings = result.status === "failed" ? (result.findings ?? []) : [];
    expect(findings).toHaveLength(3);
    expect(findings[0]).toMatch(
      /^Bug: Docker image runs JRE 8, cannot load Java 17 bytecode\nlocation: pom\.xml:21-23\n/,
    );
    expect(findings[0]).toContain("suggested fix:\nUse a Java 17 runtime base image");
    expect(findings[0]).toContain("FROM eclipse-temurin:17-jre");
    expect(findings[1]).toMatch(/^Bug: javax\.xml\.bind used with no JAXB dependency declared\n/);
    expect(findings[2]).toBe("verdict: Blocked");
  });

  it("closes a code fence only with at least as many backticks", () => {
    const d = readDetails([
      "<details>",
      "<summary>Do this.</summary>",
      "",
      "````md",
      "```",
      "inner",
      "```",
      "`````",
      "</details>",
      "after",
    ]);
    expect(d.fix).toBe("Do this.\n````md\n```\ninner\n```\n`````\n\nafter");
    expect(d.explanation).toBeUndefined();
    const plain = readDetails(["<details>", "<summary>Only words</summary>", "text"]);
    expect(plain).toEqual({ explanation: "Only words\ntext" });
    expect(readDetails(["<details>", "<summary>Last</summary>"])).toEqual({ explanation: "Last" });
    expect(parseFindingSummary("<summary>🚨 <b>Bug:</b> x</summary>")?.open).toBe(true);
  });

  describe("a blocking verdict without a Bug or Security finding", () => {
    const review = (
      verdict: string,
      findings: { kind: string; title: string; open: boolean }[],
    ) => ({
      verdict,
      findings,
      brokenRules: [],
    });
    const quality = (title: string, open = true) => ({ kind: "Quality", title, open });

    it("lists every open finding, then the verdict", () => {
      const r = review("Changes requested", [
        quality("one"),
        quality("two"),
        quality("old", false),
      ]);
      expect(blockingFindings(r as never, [], cfg)).toEqual([
        "Quality: one",
        "Quality: two",
        "verdict: Changes requested",
      ]);
    });

    it("lists only the Bug and the verdict when a Bug is open", () => {
      const r = review("Changes requested", [
        quality("one"),
        { kind: "Bug", title: "b", open: true },
      ]);
      expect(blockingFindings(r as never, [], cfg)).toEqual([
        "Bug: b",
        "verdict: Changes requested",
      ]);
    });

    it("passes with open findings under a verdict that does not block", () => {
      const r = review("Approved with suggestions", [quality("one")]);
      expect(blockingFindings(r as never, [], cfg)).toEqual([]);
    });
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

describe("Gitar notes above the review", () => {
  const source = (s: GitarSnapshot) => ({
    checkRuns: async () => s.checkRuns,
    issueComments: async () => s.comments,
    reviewThreads: async () => s.threads,
  });
  const withNote = (note: string): GitarSnapshot => {
    const s = snapshot();
    return {
      ...s,
      comments: s.comments.map((c, i) => (i === 0 ? { ...c, body: `${note}\n\n${c.body}` } : c)),
    };
  };
  const NEAR =
    "> [!NOTE]\n> This author is close to the monthly PR review limit, which resets on **January 1**.";
  const DEFERRED =
    "> [!WARNING]\n> Gitar deferred this review: the monthly quota is used up. Capacity returns on **January 1**.";
  const run = async (s: GitarSnapshot) => {
    const events: string[] = [];
    const result = await gitarGate(
      source(s),
      12,
      HEAD,
      cfg,
      { ...noSleep, timeoutMs: 10 },
      (kind) => events.push(kind),
    );
    return { result, events };
  };

  it("passes with the known near-limit note and records gitar.limit_near once", async () => {
    const { result, events } = await run(withNote(NEAR));
    expect(result.status).toBe("passed");
    expect(events.filter((e) => e === "gitar.limit_near")).toHaveLength(1);
  });

  it("parks as gitar_deferred on another limit note, whatever verdict is below it", async () => {
    const s = withNote(DEFERRED);
    expect(readGitar(s)).toMatchObject({ state: "no_verdict", why: "Gitar deferred its review" });
    const { result, events } = await run(s);
    expect(result).toEqual({
      status: "parked",
      reason: "gitar_deferred",
      detail: "Gitar has no review left for this account until January 1",
    });
    expect(events).toContain("gitar.deferred");
    expect(events).not.toContain("gitar.passed");
  });

  it("keeps the first 200 characters of the note", () => {
    const long = `> [!CAUTION]\n> Review limit reached ${"x".repeat(400)}`;
    const r = readGitar(withNote(long));
    expect(r.state === "no_verdict" && r.deferred?.note.length).toBe(200);
  });

  it("leaves an unrelated note and a quoted finding alone", () => {
    const r = readGitar(withNote("> [!NOTE]\n> Gitar reviewed the pull request."));
    expect(r.state).toBe("verdict");
    expect(r.state === "verdict" && r.limitNear).toBeUndefined();
    expect(readNotes(gitarBody())).toEqual([]);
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

  const run = (over: Partial<CheckRun> = {}): CheckRun => ({
    id: 77,
    url: "https://github.test/o/r/actions/runs/1/job/77",
    name: "scan",
    appSlug: "github-actions",
    headSha: HEAD,
    status: "completed",
    conclusion: "failure",
    startedAt: null,
    completedAt: null,
    ...over,
  });

  function scanGate(
    answers: { list: unknown; status: unknown },
    scan: { runs: () => CheckRun[]; log: () => Promise<string> },
  ) {
    const calls = { checkRuns: 0 };
    const g = new SonarGate({
      token: "t",
      projectKey: "p",
      fetch: async (url) => ({
        ok: true,
        status: 200,
        json: async () => (url.includes("project_pull_requests") ? answers.list : answers.status),
      }),
      scan: {
        jobNames: ["scan"],
        checkRuns: async () => {
          calls.checkRuns++;
          return scan.runs();
        },
        jobLog: scan.log,
      },
    });
    return { g, calls };
  }

  const noResult = { list: { pullRequests: [] }, status: {} };
  const log = [
    "2026-01-01T00:00:00Z [INFO] Building",
    "2026-01-01T00:00:01Z [ERROR] Failed to execute goal spring-boot-maven-plugin:2.4.0:repackage: Unsupported class file major version 61",
    `##[error]The scan failed. ${"x".repeat(400)}`,
    "##[error]Process completed with exit code 1.",
  ].join("\n");

  it("ends the wait at once when the scan job failed and SonarQube has no result", async () => {
    const events: string[] = [];
    const { g } = scanGate(noResult, { runs: () => [run()], log: async () => log });
    const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 60_000 }, (k) =>
      events.push(k),
    );
    expect(result).toMatchObject({ status: "failed", reason: "scan_failed" });
    const findings = result.status === "failed" ? result.findings : [];
    expect(findings).toHaveLength(2);
    expect(findings[0]).toContain("Unsupported class file major version 61");
    expect(findings[1]?.length).toBe(SCAN_LOG_MAX_CHARS);
    expect(events).toContain("sonar.scan_failed");
  });

  it("names the job when its log cannot be read", async () => {
    const events: string[] = [];
    const { g } = scanGate(noResult, {
      runs: () => [run({ conclusion: "timed_out" })],
      log: async () => {
        throw new Error("HTTP 410");
      },
    });
    const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, (k) => events.push(k));
    expect(result).toMatchObject({
      status: "failed",
      reason: "scan_failed",
      findings: [expect.stringContaining("https://github.test/o/r/actions/runs/1/job/77")],
    });
    expect(events).toContain("sonar.scan_log_unreadable");
  });

  it("keeps waiting for a queued, running, passed or cancelled scan", async () => {
    for (const over of [
      { status: "queued", conclusion: null },
      { status: "in_progress", conclusion: null },
      { conclusion: "success" },
      { conclusion: "cancelled" },
      { name: "other" },
      { headSha: "older" },
    ]) {
      const { g, calls } = scanGate(noResult, { runs: () => [run(over)], log: async () => log });
      const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, () => {});
      expect(result).toMatchObject({ status: "parked", reason: "sonar_timeout" });
      expect(calls.checkRuns).toBe(1);
    }
  });

  it("reads only the newest scan run of the commit by start time", async () => {
    const older = { startedAt: "2026-12-17T05:00:00Z", completedAt: "2026-12-17T05:02:00Z" };
    const newer = { id: 78, startedAt: "2026-12-17T05:03:00Z" };
    for (const newest of [
      { ...newer, status: "queued", conclusion: null, startedAt: null },
      { ...newer, status: "in_progress", conclusion: null },
      { ...newer, conclusion: "success" },
    ]) {
      // The newer run comes first and last in the list: the order of the answer does not matter.
      for (const runs of [
        [run(newest), run(older)],
        [run(older), run(newest)],
      ]) {
        const { g } = scanGate(noResult, { runs: () => runs, log: async () => log });
        const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, () => {});
        expect(result).toMatchObject({ status: "parked", reason: "sonar_timeout" });
      }
    }
    // A newer failed run after an older pass ends the wait, naming the newer job.
    const { g } = scanGate(noResult, {
      runs: () => [run({ ...newer, url: "" }), run({ ...older, conclusion: "success" })],
      log: async () => "",
    });
    const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, () => {});
    expect(result).toMatchObject({
      status: "failed",
      reason: "scan_failed",
      findings: [expect.stringContaining("job 78")],
    });
    // Same start time: the higher id is the re-run.
    expect(
      failedScanRun(
        [run({ ...older, id: 80, conclusion: "success" }), run({ ...older, id: 79 })],
        ["scan"],
        HEAD,
      ),
    ).toBeUndefined();
    expect(failedScanRun([run({ startedAt: "not a time" })], ["scan"], HEAD)?.id).toBe(77);
  });

  it("lets a SonarQube result for the commit win over the scan job", async () => {
    const { g, calls } = scanGate(
      { list: load("sonar-project-pull-requests.json"), status: load("sonar-gate-pr12.json") },
      { runs: () => [run()], log: async () => log },
    );
    const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, () => {});
    expect(result.status).toBe("passed");
    expect(calls.checkRuns).toBe(0);
  });

  it("lets a failed SonarQube gate win over a failed scan job and lists the open issues", async () => {
    const events: string[] = [];
    const g = new SonarGate({
      token: "t",
      projectKey: "p",
      fetch: async (url) => {
        const body = url.includes("project_pull_requests")
          ? load("sonar-project-pull-requests.json")
          : url.includes("issues/search")
            ? {
                issues: [
                  {
                    key: "k1",
                    rule: "java:S2095",
                    message: "Close it",
                    component: "p:A.java",
                    line: 3,
                  },
                ],
              }
            : {
                projectStatus: {
                  status: "ERROR",
                  conditions: [{ status: "ERROR", metricKey: "new_bugs" }],
                },
              };
        return { ok: true, status: 200, json: async () => body };
      },
      scan: { jobNames: ["scan"], checkRuns: async () => [run()], jobLog: async () => log },
    });
    const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, (k) => events.push(k));
    expect(result).toEqual({
      status: "failed",
      detail: `new-code gate ERROR for ${HEAD}`,
      findings: ["new_bugs ? (? ?)", "issue java:S2095 at A.java:3: Close it"],
    });
    expect(result).not.toHaveProperty("reason");
    expect(events).toContain("sonar.failed");
    expect(events).not.toContain("sonar.scan_failed");
  });

  it("reports a check run read error and an unknown job name, and keeps waiting", async () => {
    const events: string[] = [];
    const { g } = scanGate(noResult, {
      runs: () => {
        throw new Error("down");
      },
      log: async () => log,
    });
    expect(
      (await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, (k) => events.push(k))).status,
    ).toBe("parked");
    expect(events).toContain("sonar.check_runs_failed");
    const unknown: string[] = [];
    const blind = new SonarGate({
      token: "t",
      projectKey: "p",
      fetch: async () => ({ ok: true, status: 200, json: async () => noResult.list }),
      scan: { jobNames: [], checkRuns: async () => [run()], jobLog: async () => log },
    });
    await blind.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, (k) => unknown.push(k));
    expect(unknown).toEqual(["sonar.waiting", "sonar.scan_job_unknown", "sonar.timeout"]);
  });

  it("keeps 20 error lines, and a finding when the log holds none", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `[ERROR] line ${i}`).join("\n");
    const kept = scanLogFindings(many);
    expect(kept).toHaveLength(21);
    expect(kept[20]).toBe("0 more violations and 10 more error lines left out");
    const { g } = scanGate(noResult, { runs: () => [run()], log: async () => "all fine" });
    const result = await g.waitFor(12, HEAD, { ...noSleep, timeoutMs: 0 }, () => {});
    expect(result).toMatchObject({
      findings: [expect.stringContaining("holds no error line")],
    });
  });

  const TS = "2025-12-22T03:14:15.9265358Z ";
  const HELP = [
    "[ERROR] ",
    "[ERROR] To see the full stack trace of the errors, re-run Maven with the -e switch.",
    "[ERROR] Re-run Maven using the -X switch to enable full debug logging.",
    "[ERROR]",
    "[ERROR] For more information about the errors and possible solutions, please read the following articles:",
    "[ERROR] [Help 1] http://cwiki.apache.org/confluence/display/MAVEN/MojoFailureException",
    "[ERROR] [Help 1]",
    "##[error]Process completed with exit code 1.",
  ];

  it("names each PMD violation with class, line and rule, without help text or timestamps", () => {
    const pmd = Array.from(
      { length: 10 },
      (_, i) =>
        `${TS}[WARNING] PMD Failure: com.acme.Config:${20 + i} Rule:ClassWithOnlyPrivateConstructorsShouldBeFinal Priority:1 This class has only private constructors and may be final.`,
    );
    const summary = `${TS}[ERROR] Failed to execute goal org.apache.maven.plugins:maven-pmd-plugin:3.26.0:check (default) on project liquibase-linter: PMD 7.17.0 has found 10 violations. For more details see: /home/runner/work/ll/ll/target/pmd.xml -> [Help 1]`;
    const log = [`${TS}[INFO] Scanning`, ...pmd, summary, ...HELP.map((h) => `${TS}${h}`)].join(
      "\n",
    );
    const findings = scanLogFindings(log);
    expect(findings).toHaveLength(11);
    for (let i = 0; i < 10; i += 1)
      expect(findings[i]).toBe(
        `[WARNING] PMD Failure: com.acme.Config:${20 + i} Rule:ClassWithOnlyPrivateConstructorsShouldBeFinal Priority:1 This class has only private constructors and may be final.`,
      );
    expect(findings[10]).toContain("PMD 7.17.0 has found 10 violations");
    expect(findings[10]).toContain("see: target/pmd.xml");
    expect(findings.join("\n")).not.toMatch(/Help 1\] http|-X switch|full stack|exit code|2025-12/);
  });

  it("puts Checkstyle, SpotBugs, CPD and enforcer violations before other errors", () => {
    const log = [
      "[ERROR] Failed to execute goal ...:check (validate) on project x: You have 2 Checkstyle violations.",
      "[WARN] /home/runner/work/x/x/src/main/java/com/acme/A.java:12:5: Missing a Javadoc comment. [MissingJavadocMethod]",
      "[ERROR] src/main/java/com/acme/B.java:[3,8] (imports) UnusedImports: Unused import - java.util.List.",
      "[ERROR] Medium: com.acme.C.getItems() may expose internal representation [com.acme.C] At C.java:[line 26] EI_EXPOSE_REP",
      "[WARNING] CPD Failure: Found 12 lines of duplicated code at locations:",
      "[WARNING] Rule 0: org.apache.maven.enforcer.rules.version.RequireJavaVersion failed with message:",
      "[ERROR] /home/runner/work/x/x/src/main/java/com/acme/D.java:[4,1] cannot find symbol",
      "[WARNING] /src/E.java:[1,1] deprecated without a rule",
      ...HELP,
    ].join("\n");
    expect(scanLogFindings(log)).toEqual([
      "[WARN] src/main/java/com/acme/A.java:12:5: Missing a Javadoc comment. [MissingJavadocMethod]",
      "[ERROR] src/main/java/com/acme/B.java:[3,8] (imports) UnusedImports: Unused import - java.util.List.",
      "[ERROR] Medium: com.acme.C.getItems() may expose internal representation [com.acme.C] At C.java:[line 26] EI_EXPOSE_REP",
      "[WARNING] CPD Failure: Found 12 lines of duplicated code at locations:",
      "[WARNING] Rule 0: org.apache.maven.enforcer.rules.version.RequireJavaVersion failed with message:",
      "[ERROR] src/main/java/com/acme/D.java:[4,1] cannot find symbol",
      "[ERROR] Failed to execute goal ...:check (validate) on project x: You have 2 Checkstyle violations.",
    ]);
  });

  it("keeps a summary line alone, and at most 20 violations with a count of the rest", () => {
    const only = `${TS}[ERROR] Failed to execute goal pmd:check: PMD 7.17.0 has found 10 violations.`;
    expect(scanLogFindings([only, ...HELP].join("\n"))).toEqual([
      "[ERROR] Failed to execute goal pmd:check: PMD 7.17.0 has found 10 violations.",
    ]);
    const many = Array.from({ length: 25 }, (_, i) => `[WARNING] PMD Failure: a.B:${i} Rule:R`);
    const kept = scanLogFindings([...many, "[ERROR] summary"].join("\n"));
    expect(kept).toHaveLength(21);
    expect(kept[19]).toContain("a.B:19");
    expect(kept[20]).toBe("5 more violations and 1 more error line left out");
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
