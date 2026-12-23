import { readFileSync } from "node:fs";
import { type CrewContext, type CrewEvent, DEFAULT_GATES, type Refusal } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import type { CheckRun, IssueComment, PollOptions, ReviewThread } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import type { MigratorResult } from "./agents/migrator.js";
import { checkpointFile } from "./checkpoint.js";
import {
  ANSWER_LIMIT,
  ANSWER_OPENING,
  ANSWER_WAIT_MS,
  answerBody,
  answerClosing,
  answerMarker,
  blockingThreads,
  cleanAnswer,
  type FindingAnswer,
  type FindingAnswerer,
  findingAnswerer,
} from "./finding-answer.js";
import { runModule } from "./pipeline.js";
import {
  codemodResult,
  fakeDeps,
  mergedReport,
  migrated,
  moduleInput,
  needsMigrator,
  refusedReport,
} from "./test-support/pipeline.js";

const HEAD = "a1b2c3d4e5f6a7b8";
const TITLE = "Release workflow still builds on JDK 8 while pom targets Java 17";
const FINDING_BODY = `<details>\n<summary>⚠️ <b>Bug:</b> ${TITLE}</summary>\n\nexplained\n</details>`;
const REVIEW = (verdict: string, extra = "") =>
  `${extra}<details>\n<summary><b>Code Review</b> <kbd>${verdict}</kbd></summary>\n</details>`;

/** A pull request with one open Gitar thread; Gitar answers a reply as `gitar` says. */
function fakeGithub(gitar: { after: "approve" | "keep" | "silent" | "responding" }) {
  const replies: Array<{ key: string; body: string; commentId: number }> = [];
  const stored = new Map<string, { id: number; createdAt: string }>();
  let comment: IssueComment = {
    id: 1,
    login: "gitar-bot[bot]",
    body: REVIEW("🚫 Changes requested"),
    createdAt: "2026-12-22T15:00:00Z",
    updatedAt: "2026-12-22T15:01:00Z",
  };
  const thread: ReviewThread = {
    id: "T_1",
    commentId: 77,
    comments: [{ id: 77, author: "gitar-bot", body: FINDING_BODY, createdAt: "t0" }],
    isResolved: false,
    isOutdated: false,
    path: ".github/workflows/release.yml",
    line: 14,
    author: "gitar-bot",
    body: FINDING_BODY,
  };
  const run: CheckRun = {
    id: 1,
    url: "",
    name: "Gitar",
    appSlug: "gitar-bot",
    headSha: HEAD,
    status: "completed",
    conclusion: "success",
    startedAt: "2026-12-22T14:59:00Z",
    completedAt: "2026-12-22T15:01:00Z",
  };
  const github = {
    reads: 0,
    checkRuns: async () => [run],
    issueComments: async () => [comment],
    reviewThreads: async () => ({ headSha: HEAD, threads: [thread] }),
    replyToReview: async (
      _ctx: CrewContext,
      spec: { key: string; prNumber: number; commentId: number; body: string; marker: string },
    ) => {
      // As `effect()` does: a key already done returns its result and writes nothing.
      const had = stored.get(spec.key);
      if (had !== undefined) return had;
      replies.push({ key: spec.key, body: spec.body, commentId: spec.commentId });
      const done = { id: 500 + replies.length, createdAt: "2026-12-22T15:19:13Z" };
      stored.set(spec.key, done);
      if (gitar.after === "silent") return done;
      if (gitar.after === "responding") {
        comment = {
          ...comment,
          body: REVIEW("🚫 Changes requested", "Responding to your feedback\n"),
          updatedAt: "2026-12-22T15:19:41Z",
        };
        return done;
      }
      thread.comments?.push({
        id: 600,
        author: "gitar-bot",
        body:
          gitar.after === "approve"
            ? "Checked `.github/workflows/release.yml` at the PR head: it sets `java-version: 17`."
            : "Still holds: line 9 sets `java-version: 8`, ping @someone",
        createdAt: "2026-12-22T15:19:57Z",
      });
      if (gitar.after === "approve") {
        thread.isResolved = true;
        comment = {
          ...comment,
          body: REVIEW("✅ Approved with suggestions"),
          updatedAt: "2026-12-22T15:19:57Z",
        };
      } else {
        comment = { ...comment, updatedAt: "2026-12-22T15:19:57Z" };
      }
      return done;
    },
  };
  return { github, replies, thread };
}

const noWait = {
  sleep: async () => {},
  initialDelayMs: 1,
  now: (() => {
    let t = 0;
    return () => (t += 60_000);
  })(),
};

function answerer(after: "approve" | "keep" | "silent" | "responding") {
  const fake = fakeGithub({ after });
  const events: Array<{ kind: string; data?: unknown }> = [];
  const answer = findingAnswerer({
    ctx: {} as CrewContext,
    github: fake.github,
    gates: DEFAULT_GATES,
    poll: noWait,
    env: {},
  });
  const run = (text = "release.yml sets java-version 17 at line 14 on the base branch.") =>
    answer({
      repo: "o/a",
      module: "m",
      prNumber: 8,
      headSha: HEAD,
      answer: text,
      emit: (kind, data) => events.push({ kind, data }),
    });
  return { fake, events, run };
}

describe("answering a Gitar finding", () => {
  it("replies once in the open thread and reports Gitar's approval", async () => {
    const { fake, events, run } = answerer("approve");
    const result = await run();
    expect(result).toEqual({ state: "accepted", findings: [`Bug: ${TITLE}`] });
    expect(fake.replies).toHaveLength(1);
    expect(fake.replies[0]?.commentId).toBe(77);
    const body = fake.replies[0]?.body ?? "";
    expect(body.startsWith(ANSWER_OPENING)).toBe(true);
    expect(body.endsWith(answerClosing(HEAD))).toBe(true);
    expect(events.map((e) => e.kind)).toContain("finding_answered");
    expect(events.find((e) => e.kind === "finding_answered")?.data).toEqual({
      finding: `Bug: ${TITLE}`,
      commentId: 77,
      head: HEAD,
    });
    expect(events.map((e) => e.kind)).toContain("finding_answer_accepted");
  });

  it("hands Gitar's reply back, cleaned, when it keeps the finding", async () => {
    const { events, run } = answerer("keep");
    const result = (await run()) as Extract<FindingAnswer, { state: "kept" }>;
    expect(result.state).toBe("kept");
    expect(result.reply).toContain("java-version: 8");
    expect(result.reply).not.toMatch(/@\w/);
    expect(events.map((e) => e.kind)).toContain("finding_answer_kept");
  });

  it("waits through a comment that is still responding, and a restart replies no second time", async () => {
    const { fake, events, run } = answerer("responding");
    const first = await run();
    expect(first.state).toBe("kept");
    expect(events.map((e) => e.kind)).toContain("gitar.no_verdict");
    // A restart between the reply and the verdict: the same key, no second reply, the wait again.
    const again = await run();
    expect(again.state).toBe("kept");
    expect(fake.replies).toHaveLength(1);
  });

  it("answers nothing when Tirion said nothing, no thread is open, or another head is shown", async () => {
    const empty = answerer("approve");
    expect(await empty.run("   ")).toEqual({ state: "none", why: "Tirion's answer is empty" });
    const closed = answerer("approve");
    closed.fake.thread.isResolved = true;
    expect((await closed.run()).state).toBe("none");
    const moved = answerer("approve");
    moved.fake.github.reviewThreads = async () => ({ headSha: "other", threads: [] });
    expect((await moved.run()).state).toBe("none");
    expect([...empty.fake.replies, ...closed.fake.replies, ...moved.fake.replies]).toEqual([]);
  });

  it("posts no mention, no promise and no secret, at most the limit, cut at a line end", () => {
    const cleaned = cleanAnswer(
      "The base has JDK 17 (@octocat saw it).\nWe will fix it later.\nI'll follow up.\nToken value s3cr3t-value-123456",
      { GITHUB_TOKEN: "s3cr3t-value-123456" },
    );
    expect(cleaned).not.toMatch(/@\w/);
    expect(cleaned).not.toMatch(/will|later|follow/i);
    expect(cleaned).not.toContain("s3cr3t-value-123456");
    const long = cleanAnswer(`${"a".repeat(1000)}\n${"b".repeat(1000)}`);
    expect(long).toBe("a".repeat(1000));
    expect(cleanAnswer("x".repeat(3000)).length).toBe(ANSWER_LIMIT);
    const body = answerBody(cleaned, HEAD);
    expect(body).not.toMatch(/\bwill\b/);
    expect(answerMarker(8, HEAD, 77)).toBe(`<!-- sunset-shift:answer:8:${HEAD}:77 -->`);
  });

  it("keeps the evidence of Tirion's real answer and drops only the promise", () => {
    const real = [
      "The release workflow already installs JDK 17 at HEAD (commit `2a87c52`), so the refused item has been fixed outside my scope. Now I'll build.",
      "",
      `${"The migration moved the module to Java 17 and Spring Boot 3. ".repeat(30)}`,
      "",
      "## Answer to the reviewer",
      "",
      "`.github/workflows/release.yml` line 14 sets `java-version: 17` at commit `2a87c52`. We will look again later.",
      "The finding describes the base branch, not this head.",
      "",
      "## Build",
      "",
      "mvn verify passed.",
    ].join("\n");
    expect(cleanAnswer(real)).toBe(
      "`.github/workflows/release.yml` line 14 sets `java-version: 17` at commit `2a87c52`.\nThe finding describes the base branch, not this head.",
    );
    // Without the section: the whole answer, the evidence of the first line kept.
    const plain = cleanAnswer(real.slice(0, real.indexOf("## Answer")));
    expect(
      plain.startsWith("The release workflow already installs JDK 17 at HEAD (commit `2a87c52`)"),
    ).toBe(true);
    expect(plain).not.toContain("I'll");
  });

  it("drops promise phrases only, never the single words later or will of evidence", () => {
    const fixedLater = "The base branch was fixed later (commit 2a87c52).";
    const noCompile = "This will not compile on Java 8.";
    expect(cleanAnswer(fixedLater)).toBe(fixedLater);
    expect(cleanAnswer(noCompile)).toBe(noCompile);
    expect(cleanAnswer("We will fix it in a follow-up.")).toBe("");
    expect(
      cleanAnswer(
        `${fixedLater} We\u2019ll update it. ${noCompile} It is going to be redone in a later change.`,
      ),
    ).toBe(`${fixedLater} ${noCompile}`);
  });

  it("keeps future tense evidence and drops promises of later work by the author", () => {
    for (const evidence of [
      "This will change the default on Java 8.",
      "The output will look different on Java 17.",
      "We will not compile on Java 8.",
      "This is going to fail on Java 8.",
    ]) {
      expect(cleanAnswer(evidence)).toBe(evidence);
    }
    for (const promise of [
      "We'll fix this in the next commit.",
      "I am going to update the plugin.",
      "This will be fixed.",
    ]) {
      expect(cleanAnswer(promise)).toBe("");
    }
  });

  it("finds the section with or without markup, up to the next heading", () => {
    for (const heading of [
      "Answer to the reviewer",
      "## Answer to the reviewer",
      "### Answer to the reviewer:",
      "**Answer to the reviewer**",
      "**Answer to the reviewer:**",
      "**Answer to the reviewer**:",
      "# answer to the reviewer",
    ]) {
      const text = `Work done.\n${heading}\nrelease.yml:14 sets 17.\n**Next**\nmore`;
      expect(cleanAnswer(text)).toBe("release.yml:14 sets 17.");
    }
    expect(cleanAnswer("Work done.\n## Answer to the reviewer\n\n## Build\nok")).toContain(
      "Work done.",
    );
    expect(cleanAnswer("Answer to the reviewer is below.\nrelease.yml:14")).toContain("is below");
  });

  it("counts only open, blocking Gitar threads with a comment id", () => {
    const { thread } = fakeGithub({ after: "approve" });
    expect(blockingThreads([thread], DEFAULT_GATES.gitar)).toHaveLength(1);
    expect(blockingThreads([{ ...thread, commentId: null }], DEFAULT_GATES.gitar)).toEqual([]);
    expect(blockingThreads([{ ...thread, author: "someone" }], DEFAULT_GATES.gitar)).toEqual([]);
    const quality = FINDING_BODY.replace("<b>Bug:</b>", "<b>Quality:</b>");
    expect(blockingThreads([{ ...thread, body: quality }], DEFAULT_GATES.gitar)).toEqual([]);
  });

  it("counts open threads of other kinds only under a blocking verdict and without a blocking kind", () => {
    const { thread } = fakeGithub({ after: "approve" });
    const quality = { ...thread, body: FINDING_BODY.replace("<b>Bug:</b>", "<b>Quality:</b>") };
    const gitar = DEFAULT_GATES.gitar;
    expect(blockingThreads([quality, quality], gitar, "Changes requested")).toHaveLength(2);
    expect(blockingThreads([quality], gitar, "Approved with suggestions")).toEqual([]);
    expect(blockingThreads([quality], gitar, undefined)).toEqual([]);
    // A blocking kind is listed: the other kinds are not.
    expect(blockingThreads([quality, thread], gitar, "Changes requested")).toHaveLength(1);
    // A closed finding is never listed.
    const closed = { ...quality, isResolved: true };
    expect(blockingThreads([closed], gitar, "Changes requested")).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------
// More than one finding: Gitar reads the replies one after another.

type Look = { verdict: string; updatedAt: string; read: Array<{ id: number; body: string }> };

/** Two open Gitar threads; each read of the comments shows the next look, the last one stays. */
function twoFindings(looks: Look[]) {
  const threads: ReviewThread[] = [77, 78].map((id) => ({
    id: `T_${id}`,
    commentId: id,
    comments: [{ id, author: "gitar-bot", body: FINDING_BODY, createdAt: "2026-12-22T15:00:00Z" }],
    isResolved: false,
    isOutdated: false,
    path: ".github/workflows/release.yml",
    line: 14,
    author: "gitar-bot",
    body: FINDING_BODY.replace(TITLE, `${TITLE} ${id}`),
  }));
  const run: CheckRun = {
    id: 1,
    url: "",
    name: "Gitar",
    appSlug: "gitar-bot",
    headSha: HEAD,
    status: "completed",
    conclusion: "success",
    startedAt: "2026-12-22T14:59:00Z",
    completedAt: "2026-12-22T15:01:00Z",
  };
  const replyTimes = ["2026-12-22T15:19:13Z", "2026-12-22T15:19:30Z"];
  let replies = 0;
  let reads = 0;
  const github = {
    checkRuns: async () => [run],
    issueComments: async (): Promise<IssueComment[]> => {
      const look = looks[Math.min(reads, looks.length - 1)] as Look;
      reads++;
      for (const r of look.read) {
        const thread = threads.find((t) => t.commentId === r.id);
        if (thread === undefined || thread.comments?.some((c) => c.body === r.body)) continue;
        thread.comments?.push({
          id: 900 + reads,
          author: "gitar-bot",
          body: r.body,
          createdAt: look.updatedAt,
        });
        if (r.body.startsWith("Checked")) thread.isResolved = true;
      }
      const body = REVIEW(look.verdict);
      return [
        {
          id: 1,
          login: "gitar-bot[bot]",
          body,
          createdAt: "2026-12-22T15:00:00Z",
          updatedAt: look.updatedAt,
        },
      ];
    },
    reviewThreads: async () => ({ headSha: HEAD, threads }),
    replyToReview: async () => ({ id: 500 + replies, createdAt: replyTimes[replies++] ?? "" }),
  };
  return { github, threads };
}

const BLOCKS = "🚫 Changes requested";
const CHECKED = "Checked release.yml at the head: it sets java-version 17.";

async function answerTwo(looks: Look[], poll: Omit<PollOptions, "timeoutMs"> = noWaitClock()) {
  const { github } = twoFindings(looks);
  const events: Array<{ kind: string; data?: unknown }> = [];
  const result = await findingAnswerer({
    ctx: {} as CrewContext,
    github,
    gates: DEFAULT_GATES,
    poll,
    env: {},
  })({
    repo: "o/a",
    module: "m",
    prNumber: 8,
    headSha: HEAD,
    answer: "release.yml sets java-version 17 at line 14.",
    emit: (kind, data) => events.push({ kind, data }),
  });
  return { result, kinds: events.map((e) => e.kind) };
}

function noWaitClock() {
  let t = 0;
  return { sleep: async () => {}, initialDelayMs: 1, now: () => (t += 60_000) };
}

describe("answering two findings", () => {
  it("waits past a blocking verdict while the second reply is unread, then takes the pass", async () => {
    const { result, kinds } = await answerTwo([
      { verdict: BLOCKS, updatedAt: "2026-12-22T15:19:45Z", read: [{ id: 77, body: CHECKED }] },
      {
        verdict: "✅ Approved with suggestions",
        updatedAt: "2026-12-22T15:20:10Z",
        read: [{ id: 78, body: CHECKED }],
      },
    ]);
    expect(result.state).toBe("accepted");
    expect(kinds).toContain("finding_answer_waits");
    expect(kinds).toContain("finding_answer_accepted");
  });

  it("takes a blocking verdict once Gitar has answered every thread, one kept", async () => {
    const { result, kinds } = await answerTwo([
      { verdict: BLOCKS, updatedAt: "2026-12-22T15:19:45Z", read: [{ id: 77, body: CHECKED }] },
      {
        verdict: BLOCKS,
        updatedAt: "2026-12-22T15:20:10Z",
        read: [{ id: 78, body: "Still holds: line 9 sets java-version 8." }],
      },
    ]);
    expect(result).toMatchObject({
      state: "kept",
      reply: "Still holds: line 9 sets java-version 8.",
    });
    expect(kinds.filter((k) => k === "finding_answer_waits")).toHaveLength(1);
    expect(kinds).not.toContain("finding_answer_timeout");
  });

  it("does not count a verdict older than the latest reply", async () => {
    const { result, kinds } = await answerTwo([
      { verdict: "✅ Approved with suggestions", updatedAt: "2026-12-22T15:19:20Z", read: [] },
    ]);
    expect(result.state).toBe("kept");
    expect(kinds).toContain("gitar.no_verdict");
    expect(kinds).not.toContain("gitar.failed");
    expect(kinds).not.toContain("gitar.passed");
  });

  it("stops at one time limit for the whole wait when a reply stays unread", async () => {
    let t = 0;
    const clock = {
      initialDelayMs: 10_000,
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
    };
    const { result, kinds } = await answerTwo(
      [{ verdict: BLOCKS, updatedAt: "2026-12-22T15:19:45Z", read: [{ id: 77, body: CHECKED }] }],
      clock,
    );
    expect(result.state).toBe("kept");
    expect(kinds).toContain("finding_answer_timeout");
    expect(t).toBe(ANSWER_WAIT_MS);
  });
});

// ------------------------------------------------------------------------------------------------
// The pipeline with an answerer.

const GITAR_REFUSAL: Refusal = { reason: "gitar_blocking", evidence: `Bug: ${TITLE}` };
const gitarRefused = () => ({
  ...refusedReport([GITAR_REFUSAL]),
  headSha: HEAD,
  checks: [{ name: "gitar" as const, status: "failed" as const, detail: "Gitar blocks" }],
});

describe("an accepted answer keeps the session that wrote the patch", () => {
  const accepted: FindingAnswer = { state: "accepted", findings: [`Bug: ${TITLE}`] };

  /** Gate 1 is refused by Gitar; the second Migrator run is `second`; gate 2 merges. */
  const run = async (options: {
    codemodPatch?: string;
    first?: Partial<MigratorResult>;
    second: Partial<MigratorResult>;
  }) => {
    const path = checkpointFile(scratchDir("finding answer session"), "o-a-m");
    const gates: Array<{ patchHash: string; patchSource: string; workerSessionId?: string }> = [];
    const saved: Array<Record<string, unknown>> = [];
    let runs = 0;
    const { deps } = fakeDeps({
      codemod: async () =>
        options.codemodPatch === undefined
          ? needsMigrator()
          : codemodResult({ patchHash: options.codemodPatch }),
      migrate: async () => {
        runs++;
        // With a codemod patch the gates refuse that patch first: this is the Migrator's only run.
        const early = runs === 1 && options.codemodPatch === undefined;
        return migrated(early ? (options.first ?? {}) : options.second);
      },
      gatekeep: async (i) => {
        gates.push({
          patchHash: i.patchHash,
          patchSource: i.patchSource,
          ...(i.workerSessionId === undefined ? {} : { workerSessionId: i.workerSessionId }),
        });
        if (gates.length === 1) return gitarRefused();
        saved.push(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>);
        return mergedReport();
      },
      answerFinding: async () => accepted,
      checkpoint: { path, presentPatchHash: async () => "" },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    return { outcome, gates, saved };
  };

  const samePatch: Partial<MigratorResult> = {
    state: "parked",
    reason: "same_patch: nothing changed",
    attempts: 2,
    patchHash: "p1",
    answer: "release.yml sets java-version 17 at line 14.",
  };

  it("gives the Gatekeeper and the checkpoint the session of the run that wrote the patch", async () => {
    const r = await run({
      first: { patchHash: "p1", workerSessionId: "s-1" },
      second: samePatch,
    });
    expect(r.outcome.state).toBe("merged");
    expect(r.gates.map((g) => g.workerSessionId)).toEqual(["s-1", "s-1"]);
    expect(r.saved[0]).toMatchObject({ stage: "gates", patchHash: "p1", workerSessionId: "s-1" });
  });

  it("lets a run with an id of its own and the same patch replace it", async () => {
    const r = await run({
      first: { patchHash: "p1", workerSessionId: "s-1" },
      second: { ...samePatch, state: "passed", reason: "ok", workerSessionId: "s-2" },
    });
    expect(r.gates.at(-1)?.workerSessionId).toBe("s-2");
  });

  it("gives no id for a different patch without one", async () => {
    const r = await run({
      first: { patchHash: "p1", workerSessionId: "s-1" },
      second: { patchHash: "p2" },
    });
    expect(r.gates.map((g) => g.workerSessionId)).toEqual(["s-1", undefined]);
    expect(r.saved[0]?.workerSessionId).toBeUndefined();
  });

  it("keeps an unchanged codemod patch as `codemod`", async () => {
    const r = await run({
      codemodPatch: "c1",
      second: { ...samePatch, patchHash: "c1" },
    });
    expect(r.gates.map((g) => g.patchSource)).toEqual(["codemod", "codemod"]);
    expect(r.gates.map((g) => g.workerSessionId)).toEqual([undefined, undefined]);
  });
});

describe("the pipeline answers Gitar before asking Tirion again", () => {
  const run = async (options: {
    answer: FindingAnswer | Error;
    reports: Array<ReturnType<typeof gitarRefused> | ReturnType<typeof mergedReport>>;
    answers?: string[];
    hashes?: string[];
    held?: boolean;
  }) => {
    const calls: Parameters<FindingAnswerer>[0][] = [];
    const sent: unknown[] = [];
    const gated: Array<{ patchHash: string; hold: boolean }> = [];
    const { deps, events } = fakeDeps({
      codemod: async () => needsMigrator(),
      ...(options.held === true
        ? {
            autonomy: {
              approval: () => ({ needed: true, reason: "first_merge" }),
              recordPass: () => true,
              recordRefusal: () => undefined,
              recordMerge: () => undefined,
            },
            approvals: { state: async () => "none" as const, request: async () => undefined },
          }
        : {}),
      gatekeep: async (i) => {
        gated.push({ patchHash: i.patchHash, hold: i.holdForApproval === true });
        return options.reports.shift() ?? mergedReport();
      },
      migrate: async (i) => {
        sent.push(i.retryFrom);
        const n = sent.length;
        return migrated({
          attempts: n,
          patchHash: options.hashes?.[n - 1] ?? "p1",
          answer: options.answers?.[n - 1] ?? "release.yml sets java-version 17 at line 14.",
        });
      },
      answerFinding: async (input) => {
        calls.push(input);
        if (options.answer instanceof Error) throw options.answer;
        return options.answer;
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    return { outcome, events, calls, sent, gated };
  };

  it("gates the same patch and head again when Gitar accepts the answer", async () => {
    const r = await run({
      answer: { state: "accepted", findings: [`Bug: ${TITLE}`] },
      reports: [gitarRefused(), mergedReport()],
    });
    expect(r.outcome.state).toBe("merged");
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]).toMatchObject({ prNumber: 8, headSha: HEAD });
    expect(r.gated.map((g) => g.patchHash)).toEqual(["p1", "p1"]);
    expect(r.sent).toHaveLength(2);
  });

  it("tells Tirion Gitar's reply when it keeps the finding, and parks on a second unchanged patch", async () => {
    const r = await run({
      answer: { state: "kept", findings: [`Bug: ${TITLE}`], reply: "Still on JDK 8 at line 9." },
      reports: [gitarRefused()],
    });
    expect(r.calls).toHaveLength(1);
    expect(r.gated).toHaveLength(1);
    const third = r.sent[2] as { evidence: Array<{ evidence: string }> } | undefined;
    expect(third?.evidence[0]?.evidence).toContain("Gitar kept it");
    expect(third?.evidence[0]?.evidence).toContain("Gitar's reply: Still on JDK 8 at line 9.");
    expect(r.outcome.state).toBe("parked");
    expect(r.outcome.reason).toBe(
      `Gitar still blocks the merge with the finding "Bug: ${TITLE}", and Tirion left the patch unchanged twice.`,
    );
  });

  it("answers nothing when SonarQube also blocks or Tirion said nothing, and goes on when nothing was open", async () => {
    const both = {
      ...refusedReport([GITAR_REFUSAL, { reason: "sonar_gate_failed", evidence: "1 new bug" }]),
      headSha: HEAD,
      checks: [
        { name: "gitar" as const, status: "failed" as const, detail: "Gitar blocks" },
        { name: "sonar" as const, status: "failed" as const, detail: "1 new bug" },
      ],
    };
    const sonar = await run({ answer: { state: "none", why: "x" }, reports: [both] });
    expect(sonar.calls).toEqual([]);
    const silent = await run({
      answer: { state: "none", why: "x" },
      reports: [gitarRefused()],
      answers: ["first", ""],
    });
    expect(silent.calls).toEqual([]);
    const none = await run({
      answer: { state: "none", why: "no thread" },
      reports: [gitarRefused()],
    });
    expect(none.calls).toHaveLength(1);
    const third = none.sent[2] as { evidence: Array<{ evidence: string }> } | undefined;
    expect(third?.evidence[0]?.evidence).not.toContain("Gitar kept it");
    expect(none.outcome.state).toBe("parked");
  });

  it("emits a failure and goes on as before when answering throws", async () => {
    const r = await run({ answer: new Error("GitHub said 502"), reports: [gitarRefused()] });
    expect(r.events.map((e: CrewEvent) => e.kind)).toContain("finding_answer_failed");
    expect(r.outcome.state).toBe("parked");
  });

  it("names the closed finding in a held first merge's approval request", async () => {
    const ready = { ...mergedReport(), headSha: HEAD, state: "ready" as const };
    const r = await run({
      answer: { state: "accepted", findings: [`Bug: ${TITLE}`] },
      reports: [gitarRefused(), ready],
      held: true,
    });
    expect(r.gated).toEqual([
      { patchHash: "p1", hold: true },
      { patchHash: "p1", hold: true },
    ]);
    expect(r.outcome).toMatchObject({ state: "parked", awaiting: "approval" });
    expect(r.outcome.reason).toContain(
      `the crew answered Gitar's finding "Bug: ${TITLE}" and Gitar closed it`,
    );
  });
});
