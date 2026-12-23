import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_GATES,
  type GatesConfig,
  type Refusal,
  readEvents,
  readJsonLines,
  TEST_MIGRATION_MARKER,
  type Verdict,
} from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { runMergeSaga } from "@sunset-shift/saga";
import {
  type GitarSource,
  GithubClient,
  parseCheckRuns,
  parseIssueComments,
  parseReviewThreads,
  verifyPromotionLedger,
  verifyReceipts,
} from "@sunset-shift/tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilePrRemote } from "../../../saga/src/test-support/pr-remote.js";
import { FakeGithub, KilledError } from "../../../tools/src/test-support/github-fake.js";
import { testSagaContext } from "../../../tools/src/test-support/saga-context.js";
import { runModule } from "../pipeline.js";
import { fakeDeps, moduleInput } from "../test-support/pipeline.js";
import {
  type GatekeeperDeps,
  type GatekeeperInput,
  gatekeep,
  gitarGateFn,
  missingRequired,
  RELEASE_GATE_NOT_APPLICABLE,
  readWorktreePatch,
  renderReport,
  sonarGateFn,
  WORKER_WITHOUT_SESSION,
} from "./gatekeeper.js";

const FIX = join(import.meta.dirname, "../../../tools/src/github/fixtures");
const load = (name: string): unknown => JSON.parse(readFileSync(join(FIX, name), "utf8"));
const HEAD = "da4f9b83ca480c58dca2a9d865591f8a05326b09";
/** GitHub's `lastEditedAt` of the body edit in the tests; the newer Gitar comment is later. */
const EDITED_AT = "2998-01-01T00:00:00Z";
const NEWER = "2999-01-01T00:00:00Z";
const noWait = { sleep: async () => {}, initialDelayMs: 1 };

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

const input: GatekeeperInput = {
  repo: "fork/repo",
  module: "core",
  patchHash: "p1",
  branch: "mig",
  base: "main",
  title: "Migrate core to Java 17",
  body: "Migration of core.",
  patchSource: "worker",
  workerSessionId: "worker-session-1",
};

/** A patch the codemod wrote alone: no worker session. */
const { workerSessionId: _noSession, ...withoutSession } = input;
const codemodOnly: GatekeeperInput = { ...withoutSession, patchSource: "codemod" };

/** Gitar's saved review of pull request 12, served for whatever head the fork has now. */
function gitarSource(fake: FakeGithub, comment?: (body: string) => string): GitarSource {
  return {
    checkRuns: async (sha) =>
      parseCheckRuns(load("pr12-check-runs.json")).map((r) => ({ ...r, headSha: sha })),
    issueComments: async () =>
      parseIssueComments(load("pr12-issue-comments.json")).map((c) => ({
        ...c,
        body: comment === undefined ? c.body : comment(c.body),
      })),
    reviewThreads: async () => ({
      ...parseReviewThreads(load("pr12-review-threads.json")),
      headSha: fake.branches.mig ?? "",
    }),
  };
}

const tmChallenge = async (): Promise<Verdict> => ({
  ok: true,
  checks: [],
  mode: "test-migration",
});

function world(gates: GatesConfig = DEFAULT_GATES) {
  const dir = scratchDir("gatekeeper");
  const ctx = testSagaContext(dir);
  open.push(ctx);
  const fake = new FakeGithub();
  fake.branches.mig = HEAD;
  const remoteFile = join(dir, "remote.json");
  FilePrRemote.seed(remoteFile, { number: 1, headSha: HEAD });
  // GitHub's GraphQL `lastEditedAt` is faked: it becomes `editedAt` once the body is PATCHed, after
  // `lag` reads that still answer null (a replica that has not caught up).
  const graphql = { lastEditedAt: null as string | null, lag: 0, pending: false };
  const fetchWithGraphql: typeof fake.fetch = async (url, init) => {
    if (String(url).endsWith("/graphql")) {
      if (graphql.pending && graphql.lag > 0) graphql.lag--;
      else if (graphql.pending) {
        graphql.lastEditedAt = EDITED_AT;
        graphql.pending = false;
      }
      const shown = graphql.pending ? null : graphql.lastEditedAt;
      return Response.json({ data: { repository: { pullRequest: { lastEditedAt: shown } } } });
    }
    if (init?.method === "PATCH") graphql.pending = true;
    return fake.fetch(url, init);
  };
  const calls = { challenge: [] as string[], release: [] as string[], sonar: [] as string[] };
  const refusals: Refusal[][] = [];
  let kill: (op: string) => boolean = () => false;
  const build = (over: Partial<GatekeeperDeps> = {}): GatekeeperDeps => {
    const github = new GithubClient({
      repo: input.repo,
      token: "t",
      fetch: fetchWithGraphql,
      visibilityWindowMs: 30,
      pollIntervalMs: 5,
    });
    const remote = new FilePrRemote(remoteFile, {
      onCall: (op, phase) => {
        if (phase === "after" && kill(op)) throw new KilledError(op);
      },
    });
    return {
      ctx,
      github,
      gates,
      sonar: async (_n, sha) => {
        calls.sonar.push(sha);
        return { status: "passed", detail: `gate OK for ${sha}` };
      },
      gitar: gitarGateFn(gitarSource(fake), gates, noWait),
      challenge: async (sha) => {
        calls.challenge.push(sha);
        return { ok: true, checks: [] };
      },
      releaseGate: async (sha) => {
        calls.release.push(sha);
        return { consolidated: true, stage: "consolidated" };
      },
      merge: (m) =>
        runMergeSaga(
          ctx,
          { repo: input.repo, module: input.module, baseBranch: input.base, ...m },
          remote,
          { visibilityWindowMs: 30, pollIntervalMs: 5 },
        ),
      reattempt: async (_module, evidence) => {
        refusals.push([...evidence]);
      },
      now: () => "2026-12-17T06:00:00.000Z",
      ...over,
    };
  };
  return {
    ctx,
    fake,
    remoteFile,
    calls,
    graphql,
    refusals,
    build,
    setKill: (k: (op: string) => boolean) => {
      kill = k;
      fake.killAfter = k;
    },
  };
}

describe("gatekeep", () => {
  it("goes through every gate, merges once and records the receipt", async () => {
    const w = world();
    const report = await gatekeep(w.build(), input);
    expect(report.state).toBe("merged");
    expect(report.notRun).toEqual([
      { name: "vortex", reason: "Vortex is not enabled for this SonarQube organization" },
    ]);
    expect(report.checks.map((c) => `${c.name}:${c.status}`)).toEqual([
      "sonar:passed",
      "gitar:passed",
      "challenger:passed",
      "release_gate:passed",
      "vortex:not_run",
    ]);
    expect(w.calls.challenge).toEqual([HEAD]);
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(1);
    const comments = w.fake.comments["1"] ?? [];
    expect(comments).toHaveLength(1);
    if (report.state !== "merged") return;
    expect(comments[0]?.body).toContain(report.receiptHash);
    expect(comments[0]?.body).toContain("Did not run: vortex");
    const [line] = readJsonLines(join(w.ctx.runDir, "receipts.jsonl"));
    expect(comments[0]?.body).toContain(String(line?.receiptId));
    expect(comments[0]?.body).toContain(String(line?.ledgerHash));
    expect(verifyPromotionLedger(w.ctx.runDir).valid).toBe(true);
    expect(verifyReceipts(w.ctx.runDir, report.receiptHash)).toEqual({ ok: true });
    expect(readJsonLines(join(w.ctx.runDir, "receipts.jsonl"))).toHaveLength(1);
    const kinds = readEvents(w.ctx.runDir).map((e) => e.kind);
    expect(kinds).toContain("gatekeeper.started");
    expect(kinds).toContain("gatekeeper.merged");
  });

  it("holds a merge for a person when every check passes: ready, no merge, no receipt", async () => {
    const w = world();
    let merges = 0;
    const deps = w.build();
    const report = await gatekeep(
      {
        ...deps,
        merge: async (m) => {
          merges++;
          return deps.merge(m);
        },
      },
      { ...input, holdForApproval: true },
    );
    expect(report.state).toBe("ready");
    expect(report.prNumber).toBe(1);
    expect(report.headSha).toBe(HEAD);
    expect(report.checks.map((c) => `${c.name}:${c.status}`)).toContain("sonar:passed");
    expect(merges).toBe(0);
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
    expect(w.fake.comments["1"] ?? []).toHaveLength(0);
    expect(readJsonLines(join(w.ctx.runDir, "receipts.jsonl"))).toHaveLength(0);
    expect(readEvents(w.ctx.runDir).map((e) => e.kind)).toContain("gatekeeper.ready");
  });

  it("holds a merge when the head is not one a person approved, and merges an approved head", async () => {
    const w = world();
    const held = await gatekeep(w.build(), { ...input, approvedHeads: ["other"] });
    expect(held.state).toBe("ready");
    const merged = await gatekeep(w.build(), { ...input, approvedHeads: [HEAD] });
    expect(merged.state).toBe("merged");
  });

  it("still refuses a failing check under holdForApproval", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({ releaseGate: async () => ({ consolidated: false, stage: "rejected" }) }),
      { ...input, holdForApproval: true },
    );
    expect(report.state).toBe("refused");
    expect(w.refusals[0]?.[0]?.reason).toBe("release_gate_failed");
  });

  it("merges a codemod-only patch with release_gate not_applicable and never calls the gate", async () => {
    const w = world();
    const report = await gatekeep(w.build(), codemodOnly);
    expect(report.state).toBe("merged");
    const gate = report.checks.find((c) => c.name === "release_gate");
    expect(gate).toEqual({
      name: "release_gate",
      status: "not_applicable",
      detail: "codemod only: no delegated worker patch",
    });
    expect(RELEASE_GATE_NOT_APPLICABLE).toBe(gate?.detail);
    expect(w.calls.release).toEqual([]);
    expect(report.notRun.map((n) => n.name)).toEqual(["vortex"]);
    const receipt = readJsonLines(join(w.ctx.runDir, "receipts.jsonl"));
    expect(JSON.stringify(receipt)).toContain("skipped");
    expect(readEvents(w.ctx.runDir).map((e) => e.kind)).toContain("gatekeeper.check.release_gate");
  });

  it("shows packaging the Challenger could not check in the report and the not-run list", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({
        challenge: async () => ({
          ok: true,
          checks: [
            { name: "package", status: "not_run", detail: "no network", cause: "environment" },
          ],
        }),
      }),
      codemodOnly,
    );
    expect(report.state).toBe("merged");
    expect(report.checks.find((c) => c.name === "challenger")?.detail).toContain(
      "not checked: package (no network)",
    );
    expect(report.notRun).toContainEqual({ name: "challenger.package", reason: "no network" });
  });

  it("names a framework check that did not run and not one that had nothing to check", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({
        challenge: async () => ({
          ok: true,
          checks: [
            { name: "framework_reads_classes", status: "not_run", detail: "no class path" },
            { name: "libraries_read_classes", status: "not_run", detail: "probe silent" },
            {
              name: "program_start",
              status: "not_run",
              detail: "the module has no program",
              applies: false,
            },
          ],
        }),
      }),
      codemodOnly,
    );
    const names = report.notRun.map((n) => n.name);
    expect(names).toContain("challenger.framework_reads_classes");
    expect(names).toContain("challenger.libraries_read_classes");
    expect(names).not.toContain("challenger.program_start");
  });

  it("passes the worker session to the release gate of a Migrator patch", async () => {
    const w = world();
    const sessions: string[] = [];
    const report = await gatekeep(
      w.build({
        releaseGate: async (_sha, session) => {
          sessions.push(session);
          return { consolidated: true, stage: "consolidated" };
        },
      }),
      input,
    );
    expect(report.state).toBe("merged");
    expect(sessions).toEqual(["worker-session-1"]);
  });

  it("refuses a Migrator patch whose gate is not consolidated", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({ releaseGate: async () => ({ consolidated: false, stage: "rejected" }) }),
      input,
    );
    expect(report.state).toBe("refused");
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
    expect(w.refusals[0]?.[0]?.reason).toBe("release_gate_failed");
  });

  it("refuses a worker patch without a session id, and never infers codemod from it", async () => {
    const w = world();
    const report = await gatekeep(w.build(), { ...withoutSession });
    expect(report.state).toBe("refused");
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
    expect(w.calls.release).toEqual([]);
    expect(report.checks.find((c) => c.name === "release_gate")).toEqual({
      name: "release_gate",
      status: "failed",
      detail: WORKER_WITHOUT_SESSION,
    });
    expect(w.refusals[0]).toEqual([
      { reason: "release_gate_failed", evidence: "worker patch without a session id" },
    ]);
  });

  it("still runs the gate for a codemod patch that has a session id", async () => {
    const w = world();
    const report = await gatekeep(w.build(), { ...input, patchSource: "codemod" });
    expect(report.state).toBe("merged");
    expect(w.calls.release).toEqual([HEAD]);
    expect(report.checks.find((c) => c.name === "release_gate")?.status).toBe("passed");
  });

  it("parks a Migrator patch that has no gate result", async () => {
    const w = world();
    const { releaseGate: _gone, ...noGate } = w.build();
    const report = await gatekeep(noGate, input);
    expect(report.state).toBe("parked");
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
  });

  it("accepts not_applicable only for release_gate of a patch without a worker session", () => {
    const required = DEFAULT_GATES.requiredChecks;
    const checks = (gate: "passed" | "not_applicable", other: "passed" | "not_applicable") =>
      required.map((name) => ({
        name,
        status: name === "release_gate" ? gate : other,
        detail: "d",
      }));
    // Codemod only: accepted.
    expect(missingRequired(required, checks("not_applicable", "passed"), "codemod")).toEqual([]);
    // A worker patch with not_applicable: refused.
    expect(missingRequired(required, checks("not_applicable", "passed"), "worker")).toEqual([
      "release_gate",
    ]);
    // not_applicable on any other check: refused, whatever the source.
    for (const source of ["codemod", "worker"] as const) {
      expect(missingRequired(required, checks("not_applicable", "not_applicable"), source)).toEqual(
        source === "worker"
          ? ["challenger", "sonar", "gitar", "release_gate"]
          : ["challenger", "sonar", "gitar"],
      );
    }
    expect(missingRequired(required, checks("passed", "passed"), "worker")).toEqual([]);
  });

  it("does not merge a green Gitar check with a blocking finding", async () => {
    const w = world();
    const blocking = (body: string) =>
      body.replace("<summary>✅ <b>Bug:</b>", "<summary>⚠️ <b>Bug:</b>");
    const report = await gatekeep(
      w.build({ gitar: gitarGateFn(gitarSource(w.fake, blocking), DEFAULT_GATES, noWait) }),
      input,
    );
    expect(report.state).toBe("refused");
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
    expect(w.refusals[0]?.[0]?.reason).toBe("gitar_blocking");
    expect(w.calls.challenge).toEqual([]);
  });

  it("sends SonarQube findings back to the Migrator", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({
        sonar: async () => ({ status: "failed", detail: "ERROR", findings: ["new_bugs 1"] }),
      }),
      input,
    );
    expect(report.state).toBe("refused");
    expect(w.refusals[0]).toEqual([{ reason: "sonar_gate_failed", evidence: "new_bugs 1" }]);
  });

  it("sends the error lines of a failed scan job back to the Migrator", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({
        sonar: async () => ({
          status: "failed",
          reason: "scan_failed",
          detail: "scan job scan ended failure",
          findings: ["[ERROR] Unsupported class file major version 61"],
        }),
      }),
      input,
    );
    expect(report.state).toBe("refused");
    expect(report.checks.find((c) => c.name === "sonar")?.detail).toBe(
      "scan_failed: scan job scan ended failure",
    );
    expect(w.refusals[0]).toEqual([
      { reason: "sonar_gate_failed", evidence: "[ERROR] Unsupported class file major version 61" },
    ]);
    expect(w.calls.challenge).toEqual([]);
  });

  it("stops the merge after a push and runs the checks again on the new head", async () => {
    const w = world();
    let pushed = false;
    const report = await gatekeep(
      w.build({
        releaseGate: async (sha) => {
          w.calls.release.push(sha);
          if (!pushed) {
            pushed = true;
            w.fake.push("mig", "h2");
            FilePrRemote.update(w.remoteFile, 1, { headSha: "h2" });
          }
          return { consolidated: true, stage: "consolidated" };
        },
      }),
      input,
    );
    expect(report).toMatchObject({ state: "merged", headSha: "h2" });
    expect(w.calls.challenge).toEqual([HEAD, "h2"]);
    expect(w.calls.sonar).toEqual([HEAD, "h2"]);
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(1);
    expect(readEvents(w.ctx.runDir).some((e) => e.kind === "gatekeeper.merge_parked")).toBe(true);
  });

  it.each(["open_pull_request", "merge", "comment"])(
    "leaves one pull request, one comment and one merge after a kill after %s",
    async (op) => {
      const w = world();
      w.setKill((o) => o === op);
      await expect(gatekeep(w.build(), input)).rejects.toThrow(`killed after ${op}`);
      expect(readEvents(w.ctx.runDir).some((e) => e.kind === "gatekeeper.failed")).toBe(true);
      w.setKill(() => false);
      const report = await gatekeep(w.build(), input);
      expect(report.state).toBe("merged");
      await gatekeep(w.build(), input);
      expect(w.fake.pulls).toHaveLength(1);
      expect(w.fake.comments["1"] ?? []).toHaveLength(1);
      expect(FilePrRemote.read(w.remoteFile).merges).toBe(1);
    },
  );

  it("records one promotion decision when the kill came between the ledger write and the receipt line", async () => {
    const w = world();
    const first = await gatekeep(w.build(), input);
    expect(first.state).toBe("merged");
    // The receipt line is lost, as after a kill right after the ledger write.
    writeFileSync(join(w.ctx.runDir, "receipts.jsonl"), "");
    const again = await gatekeep(w.build(), input);
    expect(again.state).toBe("merged");
    const ledger = readJsonLines(join(w.ctx.runDir, "promotion-ledger.jsonl"));
    expect(ledger).toHaveLength(1);
    expect(readJsonLines(join(w.ctx.runDir, "receipts.jsonl"))).toHaveLength(1);
    expect(verifyPromotionLedger(w.ctx.runDir).valid).toBe(true);
    if (first.state === "merged" && again.state === "merged") {
      const [line] = readJsonLines(join(w.ctx.runDir, "receipts.jsonl"));
      expect(line?.ledgerHash).toBe(
        String(readJsonLines(join(w.ctx.runDir, "receipts.jsonl"))[0]?.ledgerHash),
      );
      expect(first.mergeCommit).toBe(again.mergeCommit);
    }
  });

  it("parks when the input has no challengeMode but the verdict ran in test-migration mode", async () => {
    const plain = world();
    await gatekeep(plain.build(), input);
    expect(plain.fake.pulls[0]?.body).not.toContain("sunset-shift:test-migration");

    const w = world();
    const report = await gatekeep(
      w.build({
        challenge: async (sha) => {
          w.calls.challenge.push(sha);
          return { ok: true, checks: [], mode: "test-migration" };
        },
      }),
      input,
    );
    expect(report).toMatchObject({ state: "parked", reason: "challenge_mode_mismatch" });
    expect(w.fake.pulls[0]?.body).not.toContain(TEST_MIGRATION_MARKER);
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
    const events = readEvents(w.ctx.runDir);
    expect(events.some((e) => e.kind === "gatekeeper.challenge_mode_mismatch")).toBe(true);
    expect(events.some((e) => e.kind === "gatekeeper.test_migration_marked")).toBe(false);
  });

  it("parks when the input says test-migration but the verdict has no mode", async () => {
    const w = world();
    const report = await gatekeep(w.build(), { ...input, challengeMode: "test-migration" });
    expect(report).toMatchObject({ state: "parked", reason: "challenge_mode_mismatch" });
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
  });

  it("creates a test-migration pull request with the marker, so Gitar's first review sees it", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({ challenge: async () => ({ ok: true, checks: [], mode: "test-migration" }) }),
      { ...input, challengeMode: "test-migration" },
    );
    expect(report.state).toBe("merged");
    const body = w.fake.pulls[0]?.body ?? "";
    expect(body.split(`<!-- ${TEST_MIGRATION_MARKER} -->`)).toHaveLength(2);
    const events = readEvents(w.ctx.runDir);
    expect(events.some((e) => e.kind === "gatekeeper.gitar_waits_for_newer")).toBe(false);
  });

  it("ignores an older Gitar verdict after marking an existing pull request, then accepts a newer one", async () => {
    const w = world();
    // A first run leaves an unmarked pull request behind.
    const first = await gatekeep(
      w.build({ maxRounds: 1, merge: async () => ({ state: "parked", reason: "head_moved" }) }),
      input,
    );
    expect(first.state).toBe("parked");
    expect(w.fake.pulls[0]?.body).not.toContain(TEST_MIGRATION_MARKER);

    let t = 0;
    const clock = {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      initialDelayMs: 1,
      maxDelayMs: 600_000,
    };
    const marked = { ...input, challengeMode: "test-migration" as const };
    const second = await gatekeep(
      w.build({ gitar: gitarGateFn(gitarSource(w.fake), DEFAULT_GATES, clock) }),
      marked,
    );
    expect(second).toMatchObject({ state: "parked", reason: "gitar_timeout" });
    expect(w.fake.pulls[0]?.body).toContain(TEST_MIGRATION_MARKER);
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
    expect(
      readEvents(w.ctx.runDir).some((e) => e.kind === "gatekeeper.gitar_waits_for_newer"),
    ).toBe(true);

    const fresh = (body: string) => body;
    const source = gitarSource(w.fake, fresh);
    const newer: GitarSource = {
      ...source,
      issueComments: async () =>
        (await source.issueComments(1)).map((c) => ({ ...c, updatedAt: "2999-01-01T00:00:00Z" })),
    };
    const third = await gatekeep(
      w.build({ gitar: gitarGateFn(newer, DEFAULT_GATES, noWait), challenge: tmChallenge }),
      marked,
    );
    expect(third.state).toBe("merged");
    expect(w.fake.pulls[0]?.body?.split(`<!-- ${TEST_MIGRATION_MARKER} -->`)).toHaveLength(2);
  });

  it("after a crash that left the marker in the body, still waits for a verdict newer than GitHub's edit time", async () => {
    const w = world();
    const first = await gatekeep(
      w.build({ maxRounds: 1, merge: async () => ({ state: "parked", reason: "head_moved" }) }),
      input,
    );
    expect(first.state).toBe("parked");
    // The crashed run edited the body (marker present, edit time known to GitHub) but recorded nothing.
    const pull = w.fake.pulls[0];
    if (pull === undefined) throw new Error("no pull request");
    pull.body += `\n\n<!-- ${TEST_MIGRATION_MARKER} -->`;
    w.graphql.lastEditedAt = EDITED_AT;

    let t = 0;
    const clock = {
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
      initialDelayMs: 1,
      maxDelayMs: 600_000,
    };
    const marked = { ...input, challengeMode: "test-migration" as const };
    const second = await gatekeep(
      w.build({ gitar: gitarGateFn(gitarSource(w.fake), DEFAULT_GATES, clock) }),
      marked,
    );
    expect(second).toMatchObject({ state: "parked", reason: "gitar_timeout" });
    expect(pull.body.split(`<!-- ${TEST_MIGRATION_MARKER} -->`)).toHaveLength(2);
    const events = readEvents(w.ctx.runDir);
    expect(events.some((e) => e.kind === "gatekeeper.gitar_waits_for_newer")).toBe(true);
  });

  it("waits for GitHub to show the body edit, and fails when it never does", async () => {
    const w = world();
    await gatekeep(
      w.build({ maxRounds: 1, merge: async () => ({ state: "parked", reason: "head_moved" }) }),
      input,
    );
    w.graphql.lag = 2;
    const source = gitarSource(w.fake);
    const newer: GitarSource = {
      ...source,
      issueComments: async () =>
        (await source.issueComments(1)).map((c) => ({ ...c, updatedAt: NEWER })),
    };
    const marked = { ...input, challengeMode: "test-migration" as const };
    const ok = await gatekeep(
      w.build({
        editWaitMs: 1,
        gitar: gitarGateFn(newer, DEFAULT_GATES, noWait),
        challenge: tmChallenge,
      }),
      marked,
    );
    expect(ok.state).toBe("merged");

    const stuck = world();
    await gatekeep(
      stuck.build({
        maxRounds: 1,
        merge: async () => ({ state: "parked", reason: "head_moved" }),
      }),
      input,
    );
    stuck.graphql.lag = 100;
    await expect(gatekeep(stuck.build({ editWaitMs: 1 }), marked)).rejects.toThrow(
      "no lastEditedAt",
    );
    expect(readEvents(stuck.ctx.runDir).some((e) => e.kind === "gatekeeper.failed")).toBe(true);
  });

  it("does not mark a refused test-migration verdict when the input had no mode", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({
        challenge: async () => ({
          ok: false,
          refusals: [{ reason: "gitar_blocking", evidence: "x" }],
          checks: [],
          mode: "test-migration",
        }),
      }),
      input,
    );
    expect(report).toMatchObject({ state: "parked", reason: "challenge_mode_mismatch" });
    expect(w.fake.pulls[0]?.body).not.toContain(TEST_MIGRATION_MARKER);
  });

  it("keeps the base rules' exemptions in step with the marker", () => {
    const rules = join(import.meta.dirname, "../../../../target-templates/.gitar/rules");
    const rule = readFileSync(join(rules, "no-test-edits.md"), "utf8");
    expect(rule).toContain(`<!-- ${TEST_MIGRATION_MARKER} -->`);
    expect(rule).toContain("only adds new test files under `src/test/`");
  });

  it.each(["sonar", "gitar", "challenge", "releaseGate"] as const)(
    "fails the merge when the %s gate is removed",
    async (gate) => {
      const w = world();
      const report = await gatekeep(w.build({ [gate]: undefined }), input);
      expect(report.state).toBe("parked");
      expect(report.notRun.length).toBeGreaterThanOrEqual(2);
      expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
    },
  );

  it("does not merge when the merge saga is removed", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({ merge: async () => ({ state: "parked", reason: "saga_unavailable" }) }),
      input,
    );
    expect(report).toMatchObject({ state: "parked", reason: "saga_unavailable" });
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
  });

  it("refuses on a challenger refusal, a failed release gate or a failed Vortex", async () => {
    const a = world();
    const ref: Refusal = { reason: "build_failed", evidence: "mvn" };
    expect(
      (
        await gatekeep(
          a.build({ challenge: async () => ({ ok: false, refusals: [ref], checks: [] }) }),
          input,
        )
      ).state,
    ).toBe("refused");
    expect(a.refusals[0]).toEqual([ref]);
    const b = world();
    await gatekeep(
      b.build({ releaseGate: async () => ({ consolidated: false, stage: "rejected" }) }),
      input,
    );
    expect(b.refusals[0]?.[0]?.reason).toBe("release_gate_failed");
    const vortexOn = { ...DEFAULT_GATES, vortex: { enabled: true, disabledReason: "x" } };
    const c = world(vortexOn);
    await gatekeep(
      c.build({ vortex: async () => ({ status: "failed", detail: "unresolved" }) }),
      input,
    );
    expect(c.refusals[0]?.[0]?.reason).toBe("vortex_unresolved");
    const d = world(vortexOn);
    const r = await gatekeep(d.build(), input);
    expect(r.notRun).toEqual([{ name: "vortex", reason: "vortex not configured" }]);
    const e = world(vortexOn);
    const merged = await gatekeep(
      e.build({ vortex: async () => ({ status: "passed", detail: "ok" }) }),
      input,
    );
    expect(merged.state).toBe("merged");
  });

  it("parks on a gate time limit, never passing", async () => {
    const w = world();
    const report = await gatekeep(
      w.build({
        sonar: sonarGateFn(
          {
            waitFor: async () => ({ status: "parked", reason: "sonar_timeout", detail: "late" }),
          },
          DEFAULT_GATES,
        ),
      }),
      input,
    );
    expect(report).toMatchObject({ state: "parked", reason: "sonar_timeout" });
    expect(FilePrRemote.read(w.remoteFile).merges).toBe(0);
  });

  it("parks when the head keeps moving, and pushes templates first", async () => {
    const w = world();
    let pushedTemplates = 0;
    const report = await gatekeep(
      w.build({
        maxRounds: 1,
        pushTemplates: async () => {
          pushedTemplates++;
        },
        merge: async () => ({ state: "parked", reason: "head_moved" }),
      }),
      input,
    );
    expect(report).toMatchObject({ state: "parked", reason: "head_kept_moving" });
    expect(pushedTemplates).toBe(1);
    expect(renderReport([])).toContain("Did not run: none");
  });
});

/** A module worktree on disk, with a git runner that answers like `git diff` and `ls-files`. */
function worktree(diff: string, untracked: string, files: Record<string, string | Uint8Array>) {
  const dir = scratchDir("gatekeeper-worktree");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content, { mode: path.endsWith(".sh") ? 0o755 : 0o644 });
  }
  const calls: string[][] = [];
  const git = async ({ args }: { args: readonly string[] }) => {
    calls.push([...args]);
    return { stdout: args[0] === "diff" ? diff : untracked, stderr: "" };
  };
  return { dir, baseCommit: "c0", git, calls };
}

const stopAfterPr = { status: "parked" as const, reason: "sonar_timeout", detail: "stop here" };

describe("gatekeep: the patch is pushed before the pull request", () => {
  const patched = { ...input, branch: "sunset/core", pack: "java17" };

  function pushWorld() {
    const w = world();
    w.fake.trees.t0 = { "a.txt": "old", "b.txt": "gone" };
    const tree = worktree("M\0a.txt\0D\0b.txt\0", "tools/run.sh\0", {
      "a.txt": "new",
      "tools/run.sh": "#!/bin/sh\n",
    });
    const deps = w.build({
      worktree: tree,
      sonar: async () => stopAfterPr,
      gitar: async () => stopAfterPr,
    });
    return { w, tree, deps };
  }

  it("commits the worktree's changes on the branch, then opens the pull request from it", async () => {
    const { w, tree, deps } = pushWorld();
    const report = await gatekeep(deps, patched);
    expect(report.state).toBe("parked");
    expect(tree.calls).toEqual([
      ["diff", "--name-status", "--no-renames", "-z", "c0", "--"],
      ["ls-files", "--others", "--exclude-standard", "-z"],
    ]);
    const sha = w.fake.branches["sunset/core"] ?? "";
    const commit = w.fake.commits[sha];
    expect(commit?.parents).toEqual(["c0"]);
    expect(commit?.message.startsWith("Migrate core with java17\n\nsunset-shift:patch:")).toBe(
      true,
    );
    expect(w.fake.trees[commit?.tree ?? ""]).toEqual({
      "a.txt": "new",
      "tools/run.sh": "#!/bin/sh\n",
    });
    expect(w.fake.modes[commit?.tree ?? ""]?.["tools/run.sh"]).toBe("100755");
    expect(w.fake.pulls.map((p) => p.head)).toEqual([{ ref: "sunset/core", sha }]);
    const events = readEvents(w.ctx.runDir);
    const kinds = events.map((e) => e.kind);
    expect(kinds.indexOf("gatekeeper.patch_pushed")).toBeLessThan(
      kinds.indexOf("gatekeeper.pull_request"),
    );
    expect(events.find((e) => e.kind === "gatekeeper.patch_pushed")?.data).toEqual({
      branch: "sunset/core",
      sha,
      files: ["a.txt", "b.txt", "tools/run.sh"],
    });
  });

  it("pushes the same patch again on a moved base, based on the new commit", async () => {
    const { w, tree, deps } = pushWorld();
    await gatekeep(deps, patched);
    const first = w.fake.branches["sunset/core"] ?? "";
    // A person merged a test pull request: main moved from c0 to c1, and the module ran again there.
    w.fake.trees.t1 = { ...w.fake.trees.t0, "FooTest.java": "test" };
    w.fake.commits.c1 = { tree: "t1", parents: ["c0"], message: "merge tests" };
    w.fake.branches.main = "c1";
    const moved = w.build({
      worktree: { ...tree, baseCommit: "c1" },
      sonar: async () => stopAfterPr,
      gitar: async () => stopAfterPr,
    });
    await gatekeep(moved, patched);
    const head = w.fake.branches["sunset/core"] ?? "";
    expect(head).not.toBe(first);
    expect(w.fake.commits[head]?.parents).toEqual([first, "c1"]);
    expect(w.fake.trees[w.fake.commits[head]?.tree ?? ""]).toMatchObject({
      "FooTest.java": "test",
      "a.txt": "new",
    });
  });

  it("after a restart between the push and the pull request, opens one pull request on one commit", async () => {
    const { w, deps } = pushWorld();
    w.setKill((op) => op === "update_ref");
    await expect(gatekeep(deps, patched)).rejects.toThrow(KilledError);
    expect(w.fake.pulls).toEqual([]);
    w.setKill(() => false);
    await gatekeep(deps, patched);
    const marked = Object.values(w.fake.commits).filter((c) =>
      c.message.includes("sunset-shift:patch:"),
    );
    expect(marked).toHaveLength(1);
    expect(w.fake.writes.filter((op) => op === "create_commit")).toHaveLength(1);
    expect(w.fake.pulls).toHaveLength(1);
    expect(w.fake.pulls[0]?.head.sha).toBe(w.fake.branches["sunset/core"]);
  });

  it("after a restart between the commit and the ref move, leaves one commit on the branch and one pull request", async () => {
    const { w, deps } = pushWorld();
    w.setKill((op) => op === "create_commit");
    await expect(gatekeep(deps, patched)).rejects.toThrow(KilledError);
    expect(w.fake.branches["sunset/core"]).toBe("c0");
    w.setKill(() => false);
    await gatekeep(deps, patched);
    const head = w.fake.branches["sunset/core"] ?? "";
    // The first attempt's commit stays behind with no branch on it; the branch holds only the retry.
    expect(w.fake.writes.filter((op) => op === "create_commit")).toHaveLength(2);
    expect(w.fake.writes.filter((op) => op === "update_ref")).toHaveLength(1);
    expect(w.fake.commits[head]?.parents).toEqual(["c0"]);
    expect(w.fake.commits[head]?.message).toContain("sunset-shift:patch:");
    expect(w.fake.commits[head]).not.toHaveProperty("author");
    expect(w.fake.pulls).toHaveLength(1);
    expect(w.fake.pulls[0]?.head.sha).toBe(head);
  });

  it("refuses a binary file before any GitHub write, and the pipeline parks with its path", async () => {
    vi.stubEnv("SUNSET_HOME", scratchDir("gatekeeper-home"));
    const w = world();
    const tree = worktree("", "img/logo.png\0", {
      "img/logo.png": new Uint8Array([137, 80, 0, 7]),
    });
    const deps = w.build({ worktree: tree });
    await expect(gatekeep(deps, patched)).rejects.toThrow("binary file, img/logo.png");
    expect(w.fake.writes).toEqual([]);
    expect(readEvents(w.ctx.runDir).map((e) => e.kind)).toContain("gatekeeper.failed");

    const piped = fakeDeps({ gatekeep: (i) => gatekeep(deps, { ...i, branch: "sunset/core" }) });
    const outcome = await runModule(moduleInput("fork/repo", "core"), piped.deps);
    expect(outcome.state).toBe("parked");
    expect(outcome.reason).toContain("img/logo.png");
    expect(w.fake.writes).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("leaves untracked build output out of the pushed patch and does not park on it", async () => {
    const w = world();
    w.fake.trees.t0 = { "pom.xml": "<project/>" };
    const tree = worktree("M\0pom.xml\0", "target/classes/A.class\0", {
      "pom.xml": "<project><version>2</version></project>",
      "target/classes/A.class": new Uint8Array([202, 254, 186, 190, 0, 0, 0, 52]),
    });
    const deps = w.build({
      worktree: tree,
      sonar: async () => stopAfterPr,
      gitar: async () => stopAfterPr,
    });
    const report = await gatekeep(deps, patched);
    expect(report.state).toBe("parked");
    expect(report).toMatchObject({ reason: "sonar_timeout" });
    const sha = w.fake.branches["sunset/core"] ?? "";
    expect(w.fake.trees[w.fake.commits[sha]?.tree ?? ""]).toEqual({
      "pom.xml": "<project><version>2</version></project>",
    });
    const events = readEvents(w.ctx.runDir);
    expect(events.map((e) => e.kind)).not.toContain("gatekeeper.failed");
    expect(events.find((e) => e.kind === "gatekeeper.patch_pushed")?.data).toMatchObject({
      files: ["pom.xml"],
    });
  });

  it("applies the snapshot rule: any directory segment in SKIP_DIRS, never the file name", async () => {
    const tree = worktree(
      "M\0core/target/x.txt\0M\0target\0",
      "node_modules/a.js\0.sunset-tmp/t\0.sunset-m2/r.jar\0src/target.txt\0",
      { target: "file named target", "src/target.txt": "kept" },
    );
    const files = await readWorktreePatch(tree.git, tree.dir, "c0");
    expect(files.map((f) => f.path)).toEqual(["src/target.txt", "target"]);
  });

  it("keeps a source file in a target package and leaves a nested module's target/ out", async () => {
    const source = "core/src/main/java/com/acme/target/Foo.java";
    const tree = worktree("", `${source}\0core/target/classes/A.class\0`, {
      [source]: "package com.acme.target;\n",
    });
    const files = await readWorktreePatch(tree.git, tree.dir, "c0");
    expect(files.map((f) => f.path)).toEqual([source]);
  });

  it("reads deletions, untracked files and symlinks from the worktree", async () => {
    const tree = worktree("D\0old.txt\0M\0a.txt\0", "", { "a.txt": "x" });
    const { symlinkSync } = await import("node:fs");
    symlinkSync("a.txt", join(tree.dir, "link"));
    const files = await readWorktreePatch(tree.git, tree.dir, "c0");
    expect(files.map((f) => f.path)).toEqual(["a.txt", "old.txt"]);
    const linked = worktree("", "link\0", {});
    symlinkSync("elsewhere", join(linked.dir, "link"));
    expect(await readWorktreePatch(linked.git, linked.dir, "c0")).toMatchObject([
      { path: "link", symlink: true },
    ]);
    const w = world();
    const deps = w.build({ worktree: linked });
    await expect(gatekeep(deps, patched)).rejects.toThrow("symlink, link");
    const empty = worktree("", "", {});
    await expect(gatekeep(w.build({ worktree: empty }), patched)).rejects.toThrow(
      "holds no change",
    );
    expect(w.fake.writes).toEqual([]);
  });
});
