import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertWorktreeInHome,
  type CommandRunner,
  compareCodeUnits,
  nightSpentUsd,
  openBudget,
  readEvents,
  SCRATCH_DIR,
  systemProgram,
} from "@sunset-shift/core";
import {
  CHILD_PROCESS_TEST_TIMEOUT_MS,
  KILL_TEST_TIMEOUT_MS,
  killAll,
  scratchDir,
  spawnTs,
  waitExit,
} from "@sunset-shift/core/test-support";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { gitEnv } from "../git/run.js";
import { isTaskTooLarge, MAX_TASK_BYTES } from "./profile.js";
import { supervisorUsers } from "./supervisor-pool.js";
import {
  isFinalOutcome,
  journalState,
  openSubagentSessionStore,
  parseOutcome,
  RESUME_PROMPT,
  runGit,
  runTirion,
  sessionJournalFile,
  subagentSessionFile,
  type TirionTask,
  type TirionWorkerContext,
  VORTEX_TRIES,
  vortexGate,
} from "./worker.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, "test-support", "fake-tirion.mjs");
const CHILD = join(HERE, "test-support", "tirion-child.ts");
const EPOCH = "2026-09-22";
const KEY = "acme/app:core:1";

beforeAll(() => chmodSync(FAKE, 0o755));
afterAll(() => killAll());
afterEach(() => vi.unstubAllEnvs());

interface Setup {
  dir: string;
  worktree: string;
  runDir: string;
  budgetDir: string;
}

async function setup(): Promise<Setup> {
  const dir = scratchDir("tirion");
  // The worktree of a test lives in `<dir>/worktrees`, so `<dir>` is the home (unstubbed afterEach).
  vi.stubEnv("SUNSET_HOME", dir);
  const worktree = join(dir, "worktrees", "work tree");
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, "a.txt"), "hello\n");
  await runGit(worktree, ["init", "-q"]);
  await runGit(worktree, ["add", "a.txt"]);
  await runGit(worktree, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  return { dir, worktree, runDir: join(dir, "runs", EPOCH), budgetDir: join(dir, "budget") };
}

function context(s: Setup, extra: Partial<TirionWorkerContext> = {}): TirionWorkerContext {
  return {
    epoch: EPOCH,
    runDir: s.runDir,
    budget: openBudget(s.budgetDir, EPOCH, { nightUsd: 10, repoUsd: 5 }),
    command: FAKE,
    vortex: { check: async () => ({ name: "tirion", status: "pass", message: "ready" }) },
    retryBaseMs: 1,
    sleep: async () => undefined,
    ...extra,
  };
}

function task(s: Setup, prompt: string, extra: Partial<TirionTask> = {}): TirionTask {
  return {
    repo: "acme/app",
    module: "core",
    attempt: 1,
    key: KEY,
    prompt,
    worktree: s.worktree,
    timeoutS: 60,
    maxUsd: 1,
    ...extra,
  };
}

interface Call {
  argv: string[];
  envNames: string[];
  env: Record<string, string>;
  pid: number;
}

function calls(s: Setup): Call[] {
  const file = join(s.dir, "fake-calls.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Call);
}

const done = (exitCode: number | null, stdout = "", stderr = "") => ({
  exitCode,
  stdout,
  stderr,
  timedOut: false,
});
const unreachable = (text: string) => done(1, "", text);
const notEnabled = done(1, "Vortex is not enabled for organization acme");

/** A runner that answers in turn, repeating the last answer. */
function sequence(answers: ReturnType<typeof done>[]) {
  let i = 0;
  return vi.fn<CommandRunner>(async () => {
    const answer = answers[Math.min(i, answers.length - 1)] ?? done(0);
    i++;
    return answer;
  });
}

/** `run`, for tests whose own `run` is a command runner. */
const runWorker = (prompt: string, extra: Partial<TirionWorkerContext> = {}) => run(prompt, extra);

async function run(prompt: string, extra: Partial<TirionWorkerContext> = {}) {
  const s = await setup();
  const ctx = context(s, extra);
  try {
    const outcome = await runTirion(ctx, task(s, prompt));
    return { s, outcome, events: readEvents(s.runDir), status: ctx.budget.status() };
  } finally {
    ctx.budget.close();
  }
}

describe("runTirion exit codes", { timeout: CHILD_PROCESS_TEST_TIMEOUT_MS }, () => {
  it("0 with a changed tree is patched, settled at the reported cost", async () => {
    const { s, outcome, events, status } = await run("patched");
    expect(outcome).toMatchObject({
      kind: "patched",
      exitCode: 0,
      costUsd: 0.040217,
      costEstimated: false,
      inputTokens: 42429,
      outputTokens: 537,
      stopNight: false,
    });
    expect(outcome.sessionId).toMatch(/^sess_fake/);
    expect(status.spentUsd).toBeCloseTo(0.040217, 6);
    const argv = calls(s)[0]?.argv ?? [];
    expect(argv.slice(0, 2)).toEqual(["--prompt", "patched"]);
    expect(argv).toContain("jsonl");
    expect(argv).toContain("fail-on-ask");
    expect(argv).not.toContain("--resume");
    const kinds = events.map((e) => e.kind);
    expect(kinds).toEqual(
      expect.arrayContaining([
        "tirion.received",
        "tirion.vortex_checked",
        "tirion.reserved",
        "tirion.started",
        "tirion.session",
        "tirion.exited",
        "tirion.settled",
        "tirion.finished",
      ]),
    );
    expect(journalState(s.runDir, KEY)).toMatchObject({
      finished: true,
      sessionId: outcome.sessionId,
    });
  });

  it("tolerates a torn last line and unknown line types", async () => {
    const { outcome } = await run("torn");
    expect(outcome.kind).toBe("patched");
  });

  it("0 with no change is failed with the reason", async () => {
    const { outcome } = await run("nochange");
    expect(outcome).toMatchObject({
      kind: "failed",
      evidence: "exit 0 with no change in the worktree",
    });
  });

  it("0 with invalid JSON is failed, and with no cost settles the full reservation as an estimate", async () => {
    const { outcome, status } = await run("badjson");
    expect(outcome.kind).toBe("failed");
    expect(outcome.evidence).toContain("no valid JSON");
    expect(outcome).toMatchObject({ costUsd: 1, costEstimated: true });
    expect(status.spentUsd).toBe(1);
  });

  it("a patched run without a cost is settled at the reservation", async () => {
    const { outcome } = await run("nocost");
    expect(outcome).toMatchObject({ kind: "patched", costUsd: 1, costEstimated: true });
  });

  it("1 is failed with the redacted tail of stderr", async () => {
    vi.stubEnv("GITHUB_TOKEN", "line one");
    const { outcome } = await run("fail");
    expect(outcome).toMatchObject({ kind: "failed", exitCode: 1, refused: false });
    expect(outcome.evidence).toContain("[redacted:GITHUB_TOKEN]");
    expect(outcome.evidence).toContain("[redacted]");
    expect(outcome.evidence).not.toContain("ghp_");
  });

  it("1 with Tirion's broken-stream error is its own kind, with the session and the cost", async () => {
    const { outcome, status } = await run("streambroken");
    expect(outcome).toMatchObject({
      kind: "failed",
      exitCode: 1,
      refused: false,
      streamBroken: true,
      sessionId: expect.stringMatching(/^sess_fake/),
      costUsd: 0.03,
    });
    expect(status.spentUsd).toBeCloseTo(0.03, 6);
    expect(isFinalOutcome(outcome)).toBe(false);
  });

  it("the same words in the answer of a run that ended well change nothing", async () => {
    const { outcome } = await run("streamtext");
    expect(outcome.kind).toBe("patched");
    expect(outcome.streamBroken).toBeUndefined();
  });

  it("1 after a refused tool call names the command", async () => {
    const { outcome } = await run("refused");
    expect(outcome).toMatchObject({
      kind: "failed",
      exitCode: 1,
      refused: true,
      refusedCommand: "cd sub; echo $(date)",
    });
    expect(outcome.evidence).toContain("tool shell; reason: This command needs your approval");
    expect(outcome.evidence).toContain("command: cd sub; echo $(date)");
  });

  it.each([
    ["usage", 2],
    ["notfound", 3],
  ])("%s (exit %i) is misconfigured and stops the night", async (prompt, code) => {
    const { outcome } = await run(prompt);
    expect(outcome).toMatchObject({ kind: "misconfigured", exitCode: code, stopNight: true });
  });

  it("75 retries with backoff, not as a new attempt, and resumes the session", async () => {
    const sleeps: number[] = [];
    const { s, outcome } = await run("flaky 2", {
      retryBaseMs: 10,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(outcome).toMatchObject({ kind: "patched", retries: 2 });
    expect(sleeps).toEqual([10, 20]);
    const all = calls(s);
    expect(all).toHaveLength(3);
    expect(all[1]?.argv.slice(0, 2)).toEqual(["--resume", "sess_fake000000000000"]);
  });

  it("75 more than three times gives up as retry", async () => {
    const { s, outcome } = await run("flaky 9");
    expect(outcome).toMatchObject({ kind: "retry", retries: 3, exitCode: 75 });
    expect(calls(s)).toHaveLength(4);
  });

  it("the recorded refused key is retry for credentials, cost 0, one run", async () => {
    const { s, outcome, status } = await run("account401");
    expect(outcome).toMatchObject({
      kind: "retry",
      exitCode: 1,
      retries: 0,
      costUsd: 0,
      costEstimated: false,
      sessionId: null,
      accountRefused: { cause: "credentials" },
    });
    expect(outcome.accountRefused?.detail).toContain("authentication_error");
    expect(outcome.accountRefused?.detail).not.toContain("req_X");
    expect(status.spentUsd).toBe(0);
    expect(calls(s)).toHaveLength(1);
  });

  it.each(["account402", "billing", "lowcredit"])("%s is a refusal for credit", async (p) => {
    const { s, outcome } = await run(p);
    expect(outcome).toMatchObject({ kind: "retry", accountRefused: { cause: "credit" } });
    expect(outcome.costEstimated).toBe(false);
    expect(calls(s)).toHaveLength(1);
  });

  it("the phrases in the model's text or a tool's output are not the account", async () => {
    const { outcome } = await run("modeltext");
    expect(outcome.kind).toBe("failed");
    expect(outcome.accountRefused).toBeUndefined();
  });

  it("an overloaded provider is retried, then unavailable", async () => {
    const { s, outcome } = await run("overloaded");
    expect(outcome).toMatchObject({ kind: "retry", accountRefused: { cause: "unavailable" } });
    expect(calls(s)).toHaveLength(4);
  });

  it("75 four times is unavailable, not estimated", async () => {
    const { outcome } = await run("flaky 9");
    expect(outcome).toMatchObject({
      kind: "retry",
      costEstimated: false,
      accountRefused: { cause: "unavailable" },
    });
  });

  it("130 is cancelled", async () => {
    const { outcome } = await run("sigint");
    expect(outcome).toMatchObject({ kind: "cancelled", exitCode: 130 });
  });

  it("143 is too_large and settles the cost Tirion reported", async () => {
    const { outcome } = await run("timeout");
    expect(outcome).toMatchObject({ kind: "too_large", exitCode: 143, costUsd: 0.014064 });
    expect(outcome.sessionId).toBe("sess_a1b2c3d4e5f60718");
  });

  it("sets the session cost cap to maxUsd and maps a cap stop to cost_cap", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "capstop", { maxUsd: 0.066667 }));
      expect(outcome).toMatchObject({ kind: "cost_cap", costUsd: 0.066, costEstimated: false });
      expect(outcome.evidence).toContain("cost_cap");
      expect(calls(s)[0]?.env.TIRION_SESSION_COST_CAP_USD).toBe("0.066667");
      expect(readEvents(s.runDir).map((e) => e.kind)).toContain("tirion.cost_cap");
      expect(ctx.budget.status().spentUsd).toBeCloseTo(0.066);
      expect(isFinalOutcome(outcome)).toBe(true);
    } finally {
      ctx.budget.close();
    }
  });

  it("0 with the cap text in stderr is a success, not a cap stop", async () => {
    const { outcome } = await run("capstderr0");
    expect(outcome).toMatchObject({ kind: "patched", exitCode: 0, costEstimated: false });
    expect(outcome.kind).not.toBe("cost_cap");
  });

  it("counts an estimated earlier settlement of a resumed session as fully spent", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      const t = task(s, "sigint", { maxUsd: 1 });
      const first = await runTirion(ctx, t);
      expect(first).toMatchObject({ kind: "cancelled", costUsd: 1, costEstimated: true });
      const second = await runTirion(ctx, t);
      expect(second).toMatchObject({ kind: "cost_cap", resumed: true, costUsd: 0 });
      expect(calls(s)).toHaveLength(1);
      expect(ctx.budget.status().spentUsd).toBeCloseTo(1, 6);
    } finally {
      ctx.budget.close();
    }
  });

  it("settles what a call spent before a cap stop reached between retries", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "retrycost 100000", { maxUsd: 0.1 }));
      expect(outcome).toMatchObject({
        kind: "cost_cap",
        costUsd: 0.1,
        costEstimated: false,
        retries: 1,
      });
      expect(calls(s)).toHaveLength(1);
      expect(ctx.budget.status().spentUsd).toBeCloseTo(0.1, 6);
      expect(journalState(s.runDir, KEY).lastFinished).toMatchObject({ costUsd: 0.1 });
    } finally {
      ctx.budget.close();
    }
  });

  it("gives a resumed session what is left plus its own spend, since Tirion counts the whole session", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      await runTirion(ctx, task(s, "cancelcost 380000", { maxUsd: 1 }));
      await runTirion(ctx, task(s, "cancelcost 380000", { maxUsd: 1 }));
      expect(calls(s).map((c) => c.env.TIRION_SESSION_COST_CAP_USD)).toEqual([
        "1.000000",
        "1.000000",
      ]);
      expect(readEvents(s.runDir).filter((e) => e.kind === "tirion.cost_cap")).toEqual([]);
    } finally {
      ctx.budget.close();
    }
  });

  it("gives a continued session of another key $1.00 after $0.38 spent, a fresh one $1.00", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      await runTirion(ctx, task(s, "patched", { maxUsd: 1, key: "fresh" }));
      await runTirion(
        ctx,
        task(s, "patched", {
          maxUsd: 1,
          key: "continued",
          resumeSession: { id: "sess_e2628fb56962a31b", spentUsd: 0.38 },
        }),
      );
      expect(calls(s).map((c) => c.env.TIRION_SESSION_COST_CAP_USD)).toEqual([
        "1.000000",
        "1.000000",
      ]);
    } finally {
      ctx.budget.close();
    }
  });

  it("gives a session with other spend on the task what is left plus its own spend", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      // 0.2 spent by the session, then 0.1 of another scope: 0.7 left, plus the session's 0.2.
      const outcome = await runTirion(ctx, task(s, "retrysplit 200000 100000", { maxUsd: 1 }));
      expect(outcome).toMatchObject({ kind: "patched", retries: 2 });
      expect(calls(s).map((c) => c.env.TIRION_SESSION_COST_CAP_USD)).toEqual([
        "1.000000",
        "1.000000",
        "0.900000",
      ]);
    } finally {
      ctx.budget.close();
    }
  });

  it("does not start Tirion again when the reservation is spent", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      await runTirion(ctx, task(s, "cancelcost 500000", { maxUsd: 0.5 }));
      const again = await runTirion(ctx, task(s, "cancelcost 500000", { maxUsd: 0.5 }));
      expect(again.kind).toBe("cost_cap");
      expect(calls(s)).toHaveLength(1);
    } finally {
      ctx.budget.close();
    }
  });

  it("another stream schema is misconfigured with a clear message", async () => {
    const { outcome } = await run("schema2");
    expect(outcome).toMatchObject({ kind: "misconfigured", stopNight: true });
    expect(outcome.evidence).toContain("schema_version 2");
  });
});

describe("runTirion budget across runs of one session", {
  timeout: CHILD_PROCESS_TEST_TIMEOUT_MS,
}, () => {
  it("settles only the unsettled part of a resumed session and refuses at the cap", async () => {
    const s = await setup();
    const ctx = context(s, {
      budget: openBudget(s.budgetDir, EPOCH, { nightUsd: 1.2, repoUsd: 5 }),
    });
    try {
      const t = task(s, "cancelcost 300000", { maxUsd: 0.8 });
      const first = await runTirion(ctx, t);
      expect(first).toMatchObject({ kind: "cancelled", costUsd: 0.3 });
      expect(ctx.budget.status().spentUsd).toBeCloseTo(0.3, 6);

      // The resumed run reports the whole session: 1.2 in all, 0.9 of it new.
      writeFileSync(join(s.dir, "fake-resume-cost"), "1200000");
      const second = await runTirion(ctx, t);
      expect(second).toMatchObject({ kind: "cancelled", resumed: true });
      expect(second.sessionId).toBe(first.sessionId);
      expect(second.costUsd).toBeCloseTo(0.9, 6);
      expect(ctx.budget.status().spentUsd).toBeCloseTo(1.2, 6);
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBeCloseTo(1.2, 6);
      expect(journalState(s.runDir, KEY).finishedRuns).toBe(2);

      const calls3 = calls(s).length;
      const third = await runTirion(ctx, t);
      expect(third.kind).toBe("budget_refused");
      expect(calls(s)).toHaveLength(calls3);
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBeCloseTo(1.2, 6);
    } finally {
      ctx.budget.close();
    }
  });

  it("never settles below zero when the session reports less than was settled", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      const t = task(s, "cancelcost 300000");
      await runTirion(ctx, t);
      writeFileSync(join(s.dir, "fake-resume-cost"), "100000");
      const second = await runTirion(ctx, t);
      expect(second.costUsd).toBe(0);
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBeCloseTo(0.3, 6);
    } finally {
      ctx.budget.close();
    }
  });
});

describe("runTirion guards", { timeout: CHILD_PROCESS_TEST_TIMEOUT_MS }, () => {
  it("passes the worker none of the crew's secrets", async () => {
    for (const name of ["SONAR_TOKEN", "GITHUB_TOKEN", "FI_SECRET_KEY", "SLACK_SIGNING_SECRET"]) {
      vi.stubEnv(name, `secret-${name}`);
    }
    vi.stubEnv("TIRION_VORTEX_ORGANIZATION", "acme");
    vi.stubEnv("JAVA17_HOME", "/opt/jdk17");
    const { s, outcome } = await run("env");
    expect(outcome.kind).toBe("patched");
    const first = calls(s)[0];
    const env = first?.env ?? {};
    const names = first?.envNames ?? [];
    console.log("worker environment:", [...names].sort(compareCodeUnits));
    for (const name of ["SONAR_TOKEN", "GITHUB_TOKEN", "FI_SECRET_KEY", "SLACK_SIGNING_SECRET"]) {
      expect(names).not.toContain(name);
    }
    expect(Object.keys(env).every((n) => names.includes(n))).toBe(true);
    expect(JSON.stringify(env)).not.toContain("secret-");
    expect(env.TIRION_VORTEX_ORGANIZATION).toBe("acme");
    expect(env.JAVA17_HOME).toBe("/opt/jdk17");
    expect(env.PATH).toBeDefined();
  });

  it("refuses a task over 100 KB as the module's too_large, not misconfigured, without running Tirion", async () => {
    const { s, outcome, events } = await run(`patched ${"x".repeat(MAX_TASK_BYTES)}`);
    expect(outcome).toMatchObject({ kind: "too_large", stopNight: false, costUsd: 0 });
    expect(isTaskTooLarge(outcome.evidence)).toBe(true);
    expect(events.map((e) => e.kind)).toContain("tirion.task_too_large");
    expect(calls(s)).toHaveLength(0);
  });

  it("removes the scratch folder when the session has ended", async () => {
    const s = await setup();
    const lib = join(s.worktree, SCRATCH_DIR, "agent", "x");
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, "Lib.class"), "lib");
    const ctx = context(s);
    try {
      await runTirion(ctx, task(s, "patched"));
    } finally {
      ctx.budget.close();
    }
    expect(existsSync(join(s.worktree, SCRATCH_DIR))).toBe(false);
    const kinds = readEvents(s.runDir).map((e) => e.kind);
    expect(kinds.indexOf("tirion.scratch_removed")).toBeGreaterThan(
      kinds.indexOf("tirion.started"),
    );
    expect(kinds.indexOf("tirion.scratch_removed")).toBeLessThan(kinds.indexOf("tirion.finished"));
  });

  it("does not start the night when Vortex is not ready", async () => {
    const { s, outcome, events } = await run("patched", {
      vortex: { check: async () => ({ name: "tirion", status: "fail", message: "exited 1" }) },
    });
    expect(outcome).toMatchObject({ kind: "misconfigured", stopNight: true });
    expect(calls(s)).toHaveLength(0);
    expect(events.at(-1)?.kind).toBe("tirion.finished");
  });

  it("asks Vortex again after a failure, and one failure then a warning gives a normal night", async () => {
    const run = sequence([unreachable("could not reach sonarcloud.io"), notEnabled]);
    const sleep = vi.fn(async (_ms: number) => undefined);
    const gate = vortexGate(run, {}, 1_000, { sleep });
    const { outcome, events } = await runWorker("patched", { vortex: gate });
    expect(outcome.kind).toBe("patched");
    expect(sleep.mock.calls).toEqual([[5_000]]);
    expect(events.filter((e) => e.kind === "tirion.vortex_retry")).toHaveLength(1);
    expect(events.find((e) => e.kind === "tirion.vortex_checked")?.data).toMatchObject({
      status: "warn",
    });
  });

  it("retries the module when Vortex could not be asked three times, and the next module asks again", async () => {
    const secret = "vortex-secret-value-1234";
    const env = { SONAR_TOKEN: secret };
    const run = sequence([
      unreachable("could not check"),
      unreachable("connect ETIMEDOUT"),
      unreachable(`could not reach host with ${secret}\nnext: run it again`),
      done(0, "ready"),
    ]);
    const sleep = vi.fn(async (_ms: number) => undefined);
    const gate = vortexGate(run, env, 1_000, { sleep });
    const first = await runWorker("patched", { vortex: gate });
    expect(first.outcome).toMatchObject({ kind: "retry", stopNight: false, sessionId: null });
    expect(first.outcome.evidence).toMatch(/^worker error: Vortex could not be asked: /);
    expect(first.outcome.evidence).toContain("could not reach host with [redacted:SONAR_TOKEN]");
    expect(JSON.stringify(first.events)).not.toContain(secret);
    expect(calls(first.s)).toHaveLength(0);
    expect(sleep.mock.calls).toEqual([[5_000], [20_000]]);
    expect(first.events.filter((e) => e.kind === "tirion.vortex_retry")).toHaveLength(2);
    expect(first.events.find((e) => e.kind === "tirion.vortex_checked")?.data).toMatchObject({
      status: "fail",
      cause: "unreachable",
      reason: "could not reach host with [redacted:SONAR_TOKEN]",
    });
    const second = await runWorker("patched", { vortex: gate });
    expect(second.outcome.kind).toBe("patched");
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("stops the night with no second try when Vortex is off in the settings", async () => {
    const run = sequence([done(1, "Vortex is off in the settings\nnext: tirion vortex enable")]);
    const sleep = vi.fn(async (_ms: number) => undefined);
    const { outcome } = await runWorker("patched", {
      vortex: vortexGate(run, {}, 1_000, { sleep }),
    });
    expect(outcome).toMatchObject({ kind: "misconfigured", stopNight: true });
    expect(outcome.evidence).toContain("Vortex is off in the settings");
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("reports a refused budget", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "patched", { maxUsd: 50 }));
      expect(outcome.kind).toBe("budget_refused");
      expect(calls(s)).toHaveLength(0);
    } finally {
      ctx.budget.close();
    }
  });

  it("runs git without hooks or an fsmonitor command from the worktree's config", async () => {
    const s = await setup();
    const marker = join(s.dir, "fsmonitor-ran");
    const script = join(s.dir, "fsmonitor.sh");
    writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(script, 0o755);
    await runGit(s.worktree, ["config", "core.fsmonitor", script]);
    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "patched"));
      expect(outcome.kind).toBe("patched");
    } finally {
      ctx.budget.close();
    }
    expect(existsSync(marker)).toBe(false);
    // The worktree's config still names the command; what git sees through runGit does not.
    await runGit(s.worktree, ["config", "core.hooksPath", join(s.dir, "hooks")]);
    expect((await runGit(s.worktree, ["config", "--get", "core.fsmonitor"])).trim()).toBe("false");
    expect((await runGit(s.worktree, ["config", "--get", "core.hooksPath"])).trim()).toBe(
      "/dev/null",
    );
    // Read the file itself, without runGit's overrides. One tiny read: 60 s and 1 MiB are ample.
    const stored = execFileSync(
      systemProgram("git"),
      ["config", "--file", join(s.worktree, ".git", "config"), "--get", "core.fsmonitor"],
      { timeout: 60_000, maxBuffer: 1024 * 1024, encoding: "utf8" },
    );
    expect(stored.trim()).toBe(script);
  });

  it("gives git only PATH and HOME from the crew, no prompts and no system config", () => {
    const fixed = "/usr/bin:/usr/local/bin:/opt/homebrew/bin:/bin";
    expect(gitEnv({ PATH: "/evil", HOME: "/h", GITHUB_TOKEN: "x", GIT_DIR: "/evil" })).toEqual({
      PATH: fixed,
      HOME: "/h",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
    });
    expect(gitEnv({})).toEqual({
      PATH: fixed,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
    });
  });

  it("answers a finished task from the journal without running Tirion again", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      const first = await runTirion(ctx, task(s, "patched"));
      const second = await runTirion(ctx, task(s, "patched"));
      expect(second).toEqual(first);
      expect(calls(s)).toHaveLength(1);
      expect(readEvents(s.runDir).map((e) => e.kind)).toContain("tirion.reused");
      expect(ctx.budget.status().spentUsd).toBeCloseTo(0.040217, 6);
    } finally {
      ctx.budget.close();
    }
  });

  it("runs a cancelled task again, resuming its session with a short reminder", async () => {
    const s = await setup();
    const ctx = context(s);
    try {
      // A priced cancel: an estimated one would leave nothing of the cap for the resumed run.
      const first = await runTirion(ctx, task(s, "cancelcost 300000"));
      expect(first.kind).toBe("cancelled");
      const second = await runTirion(ctx, task(s, "cancelcost 300000"));
      expect(second).toMatchObject({ kind: "patched", resumed: true, sessionId: first.sessionId });
      const last = calls(s).at(-1)?.argv ?? [];
      expect(last.slice(0, 4)).toEqual(["--resume", first.sessionId, "--prompt", RESUME_PROMPT]);
      expect(readEvents(s.runDir).map((e) => e.kind)).not.toContain("tirion.reused");
    } finally {
      ctx.budget.close();
    }
  });

  it("turns a worker error into a failed outcome with an event", async () => {
    const { outcome, events } = await run("patched", {
      git: async () => {
        throw new Error("git is gone");
      },
    });
    expect(outcome).toMatchObject({ kind: "failed", costEstimated: false, costUsd: 0 });
    expect(outcome.evidence).toContain("git is gone");
    expect(events.map((e) => e.kind)).toContain("tirion.error");
  });

  it("journals a finished record that is not final when the worker fails", async () => {
    const s = await setup();
    const ctx = context(s, {
      git: async () => {
        throw new Error("git is gone");
      },
    });
    try {
      const outcome = await runTirion(ctx, task(s, "patched"));
      expect(outcome.kind).toBe("failed");
      const state = journalState(s.runDir, KEY);
      expect(state.finishedRuns).toBe(1);
      expect(state.lastFinished).toMatchObject({ costUsd: 0, costEstimated: false });
      expect(state.outcome !== null && isFinalOutcome(state.outcome)).toBe(false);
      expect(ctx.budget.status()).toMatchObject({ reservedUsd: 0 });
      expect(ctx.budget.status().spentUsd).toBe(0);
    } finally {
      ctx.budget.close();
    }
  });

  it("charges nothing for ten calls that fail before launch, then the reported cost", async () => {
    const s = await setup();
    let broken = true;
    const ctx = context(s, {
      git: async (cwd, args) => {
        if (broken) throw new Error("git is gone");
        return runGit(cwd, args);
      },
    });
    try {
      for (let i = 0; i < 10; i++) {
        const outcome = await runTirion(ctx, task(s, "patched"));
        expect(outcome).toMatchObject({ kind: "failed", costUsd: 0, costEstimated: false });
      }
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBe(0);
      expect(calls(s)).toHaveLength(0);
      expect(journalState(s.runDir, KEY).finishedRuns).toBe(10);
      broken = false;
      const good = await runTirion(ctx, task(s, "cancelcost 300000"));
      expect(good.costUsd).toBeCloseTo(0.3, 6);
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBeCloseTo(0.3, 6);
    } finally {
      ctx.budget.close();
    }
  });

  it("charges the reservation once for an error after launch", async () => {
    const s = await setup();
    const ctx = context(s, {
      git: async (cwd, args) => {
        if (args[0] === "status") throw new Error("git died");
        return runGit(cwd, args);
      },
    });
    try {
      const outcome = await runTirion(ctx, task(s, "patched"));
      expect(outcome).toMatchObject({ kind: "failed", costUsd: 1, costEstimated: true });
      expect(outcome.sessionId).not.toBeNull();
      expect(calls(s)).toHaveLength(1);
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBeCloseTo(1, 6);
    } finally {
      ctx.budget.close();
    }
  });

  it("settles 0, not estimated, as retry when a launched run fails before a session id", async () => {
    const s = await setup();
    // The store key file others can read is refused when the session store is opened, after launch.
    vi.stubEnv("OMEGA_STORE_KEY", "");
    writeFileSync(join(s.dir, "omega-store.key"), `${"a".repeat(44)}\n`, { mode: 0o644 });
    chmodSync(join(s.dir, "omega-store.key"), 0o644);
    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "patched"));
      expect(outcome).toMatchObject({
        kind: "retry",
        sessionId: null,
        costUsd: 0,
        costEstimated: false,
      });
      expect(outcome.evidence).toContain("must have mode 0600");
      expect(calls(s)).toHaveLength(0);
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBe(0);
      expect(ctx.budget.status()).toMatchObject({ reservedUsd: 0 });
      const kinds = readEvents(s.runDir).map((e) => e.kind);
      expect(kinds).toContain("tirion.no_session");
      expect(kinds).toContain("tirion.settled");
      const state = journalState(s.runDir, KEY);
      expect(state.outcome !== null && isFinalOutcome(state.outcome)).toBe(false);
    } finally {
      ctx.budget.close();
    }
  });

  describe("worktree below SUNSET_HOME", () => {
    async function crashedBeforeSession(s: Setup, home: string) {
      mkdirSync(s.runDir, { recursive: true });
      appendFileSync(
        sessionJournalFile(s.runDir),
        `${JSON.stringify({ key: KEY, state: "starting", baseHead: "x", ts: "2026-09-22T00:00:00Z" })}\n`,
      );
      writeFileSync(join(s.worktree, "junk.txt"), "half-done\n");
      const git = vi.fn(async () => "");
      const ctx = context(s, { git, env: { ...process.env, SUNSET_HOME: home } });
      return { ctx, git };
    }

    it("refuses to reset or clean a worktree outside it", async () => {
      const s = await setup();
      const home = join(s.dir, "home");
      mkdirSync(join(home, "worktrees"), { recursive: true });
      const { ctx, git } = await crashedBeforeSession(s, home);
      try {
        const outcome = await runTirion(ctx, task(s, "patched"));
        expect(outcome).toMatchObject({
          kind: "misconfigured",
          stopNight: false,
          costUsd: 0,
          costEstimated: false,
        });
        expect(outcome.evidence).toContain("not below SUNSET_HOME");
        expect(git).not.toHaveBeenCalled();
        const again = await runTirion(ctx, task(s, "patched"));
        expect(again.kind).toBe("misconfigured");
        expect(nightSpentUsd(s.budgetDir, EPOCH)).toBe(0);
        expect(journalState(s.runDir, KEY).finishedRuns).toBe(1);
        expect(existsSync(join(s.worktree, "junk.txt"))).toBe(true);
        expect(readEvents(s.runDir).map((e) => e.kind)).toContain("tirion.worktree_refused");
        expect(calls(s)).toHaveLength(0);
      } finally {
        ctx.budget.close();
      }
    });

    it("compares real paths: a link inside it to a worktree outside it is refused", async () => {
      const s = await setup();
      const home = join(s.dir, "home");
      mkdirSync(join(home, "worktrees"), { recursive: true });
      const link = join(home, "worktrees", "link");
      symlinkSync(s.worktree, link);
      expect(() => assertWorktreeInHome(link, { SUNSET_HOME: home })).toThrow(/not below/);
    });

    it("accepts a worktree inside it and refuses the home itself or a missing path", async () => {
      const s = await setup();
      const inside = join(s.dir, "worktrees", "w");
      mkdirSync(inside, { recursive: true });
      expect(() => assertWorktreeInHome(inside, { SUNSET_HOME: s.dir })).not.toThrow();
      // The home itself, a sibling of `worktrees` and the area itself are refused.
      expect(() => assertWorktreeInHome(s.dir, { SUNSET_HOME: s.dir })).toThrow(/not below/);
      mkdirSync(join(s.dir, "other"));
      expect(() => assertWorktreeInHome(join(s.dir, "other"), { SUNSET_HOME: s.dir })).toThrow(
        /not below/,
      );
      expect(() => assertWorktreeInHome(join(s.dir, "worktrees"), { SUNSET_HOME: s.dir })).toThrow(
        /not below/,
      );
      expect(() => assertWorktreeInHome(join(s.dir, "nope"), { SUNSET_HOME: s.dir })).toThrow(
        /cannot be resolved/,
      );
    });
  });
});

describe("parseOutcome", () => {
  const good = {
    kind: "failed",
    exitCode: 1,
    sessionId: "sess_1",
    evidence: "e",
    refused: true,
    refusedCommand: "ls",
    stopNight: false,
    costUsd: 0.5,
    costEstimated: false,
    retries: 0,
    resumed: false,
  };

  it("reads a whole outcome back", () => {
    expect(parseOutcome(good)).toEqual(good);
    expect(parseOutcome({ ...good, exitCode: null, sessionId: null })).toMatchObject({
      exitCode: null,
    });
  });

  it.each([
    ["no object", "patched"],
    ["an array", []],
    ["an unknown kind", { ...good, kind: "maybe" }],
    ["a text exit code", { ...good, exitCode: "1" }],
    ["a numeric session", { ...good, sessionId: 3 }],
    ["a numeric command", { ...good, refusedCommand: 3 }],
    ["no cost", { ...good, costUsd: undefined }],
  ])("refuses %s", (_what, value) => {
    expect(parseOutcome(value as never)).toBeNull();
  });
});

describe("vortexGate", () => {
  const runner = (stdout: string, exitCode: number) => {
    const fn = vi.fn<CommandRunner>(async () => ({
      exitCode,
      stdout,
      stderr: "",
      timedOut: false,
    }));
    return fn;
  };

  it("runs `tirion vortex status` once per night", async () => {
    const run = runner("ready", 0);
    const gate = vortexGate(run, {});
    expect((await gate.check()).status).toBe("pass");
    await gate.check();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.slice(0, 2)).toEqual(["tirion", ["vortex", "status"]]);
  });

  it("reuses preflight's decision: not enabled is a warning, other errors fail", async () => {
    const warn = vortexGate(runner("Vortex is not enabled for organization acme", 1), {});
    expect((await warn.check()).status).toBe("warn");
    const fail = vortexGate(runner("boom", 1), {}, 1_000, { sleep: async () => undefined });
    expect((await fail.check()).status).toBe("fail");
  });

  it("shares one round between callers that ask at the same time", async () => {
    let release: () => void = () => undefined;
    const gate_ = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = vi.fn<CommandRunner>(async () => {
      await gate_;
      return { exitCode: 0, stdout: "ready", stderr: "", timedOut: false };
    });
    const gate = vortexGate(run, {});
    const both = Promise.all([gate.check(), gate.check()]);
    release();
    expect((await both).map((r) => r.status)).toEqual(["pass", "pass"]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("gives a failed round to its callers and keeps nothing", async () => {
    const run = vi.fn<CommandRunner>(async () => ({
      exitCode: null,
      stdout: "",
      stderr: "",
      timedOut: true,
    }));
    const gate = vortexGate(run, {}, 1_000, { sleep: async () => undefined });
    const both = await Promise.all([gate.check(), gate.check()]);
    expect(both.map((r) => r.cause)).toEqual(["unreachable", "unreachable"]);
    expect(run).toHaveBeenCalledTimes(3);
    await gate.check();
    expect(run).toHaveBeenCalledTimes(6);
  });

  it("treats a runner that throws as a check that could not be asked", async () => {
    const run = vi.fn<CommandRunner>(async () => {
      throw new Error("spawn EAGAIN");
    });
    const gate = vortexGate(run, {}, 1_000, { tries: 1 });
    expect(await gate.check()).toMatchObject({ status: "fail", cause: "unreachable" });
  });

  it("asks the Tirion of TIRION_BIN, and asks a program that cannot start only once", async () => {
    const run = runner("", 0);
    run.mockResolvedValue({
      exitCode: null,
      stdout: "",
      stderr: "",
      timedOut: false,
      spawnError: true,
    });
    const sleep = vi.fn(async () => undefined);
    const gate = vortexGate(run, { TIRION_BIN: "/opt/tirion/bin/tirion" }, 1_000, { sleep });
    const r = await gate.check();
    expect(r).toMatchObject({ status: "fail", cause: "misconfigured" });
    expect(r.message).toContain("/opt/tirion/bin/tirion was tried");
    expect(r.message).toContain("TIRION_BIN");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toBe("/opt/tirion/bin/tirion");
    expect(sleep).not.toHaveBeenCalled();
  });

  it("asks again after a run ended by a signal, which is no wrong setting", async () => {
    const run = vi.fn<CommandRunner>(async () => ({
      exitCode: null,
      stdout: "",
      stderr: "",
      timedOut: false,
      signal: "SIGKILL",
    }));
    const sleep = vi.fn(async () => undefined);
    const emitted: unknown[] = [];
    const gate = vortexGate(run, {}, 1_000, { sleep });
    const r = await gate.check((type, data) => emitted.push([type, data]));
    expect(r).toMatchObject({ status: "fail", cause: "unreachable" });
    expect(r.message).toContain("killed by SIGKILL");
    expect(run).toHaveBeenCalledTimes(VORTEX_TRIES);
    expect(sleep).toHaveBeenCalledTimes(VORTEX_TRIES - 1);
    expect(emitted).toHaveLength(VORTEX_TRIES - 1);
  });
});

describe("crash and resume", { timeout: KILL_TEST_TIMEOUT_MS }, () => {
  async function waitFor(check: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (!check()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async function killDuring(
    s: Setup,
    scenario: string,
    ready: () => boolean,
    pause?: string,
  ): Promise<void> {
    const child = spawnTs(CHILD, [
      s.runDir,
      s.budgetDir,
      s.worktree,
      scenario,
      FAKE,
      ...(pause === undefined ? [] : [pause]),
    ]);
    await waitFor(ready, scenario);
    child.kill("SIGKILL");
    await waitExit(child);
    // The orphaned fake would stop by itself; stop it now.
    for (const call of calls(s)) {
      try {
        process.kill(call.pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  }

  it("a kill after the session id was reported resumes that session", async () => {
    const s = await setup();
    await killDuring(s, "hang-after-header", () => journalState(s.runDir, KEY).sessionId !== null);
    const sessionId = journalState(s.runDir, KEY).sessionId;
    expect(sessionId).toMatch(/^sess_fake/);

    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "patched"));
      expect(outcome).toMatchObject({ kind: "patched", resumed: true, sessionId });
      const last = calls(s).at(-1)?.argv ?? [];
      expect(last.slice(0, 4)).toEqual(["--resume", sessionId, "--prompt", RESUME_PROMPT]);
      expect(last).not.toContain("patched");
      expect(last).toContain(s.worktree);
    } finally {
      ctx.budget.close();
    }
  });

  it.each(["before-settle", "after-return"])(
    "a kill %s, after the finished line, is answered from the journal and settled",
    async (pause) => {
      const s = await setup();
      await killDuring(
        s,
        "patched",
        () => existsSync(join(s.dir, "runs", `paused-${pause}`)),
        pause,
      );
      expect(journalState(s.runDir, KEY).outcome).toMatchObject({ kind: "patched" });
      expect(calls(s)).toHaveLength(1);

      const ctx = context(s);
      try {
        const outcome = await runTirion(ctx, task(s, "patched"));
        expect(outcome).toMatchObject({ kind: "patched", exitCode: 0, costUsd: 0.040217 });
        expect(calls(s)).toHaveLength(1);
        const kinds = readEvents(s.runDir).map((e) => e.kind);
        expect(kinds).toContain("tirion.reused");
        expect(kinds).not.toContain("tirion.worktree_cleaned");
        expect(ctx.budget.status()).toMatchObject({ reservedUsd: 0 });
        expect(ctx.budget.status().spentUsd).toBeCloseTo(0.040217, 6);
        expect(readFileSync(join(s.worktree, "a.txt"), "utf8")).toContain("world");
      } finally {
        ctx.budget.close();
      }
    },
  );

  it("a kill between a non-final finished line and its settlement is settled by the next call", async () => {
    const s = await setup();
    await killDuring(
      s,
      "cancelcost 50000",
      () => existsSync(join(s.dir, "runs", "paused-before-settle")),
      "before-settle",
    );
    const state = journalState(s.runDir, KEY);
    expect(state).toMatchObject({ finishedRuns: 1 });
    expect(state.outcome).toMatchObject({ kind: "cancelled", costUsd: 0.05 });

    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "cancelcost 50000"));
      expect(outcome).toMatchObject({ kind: "patched", resumed: true });
      expect(ctx.budget.status()).toMatchObject({ reservedUsd: 0 });
      // The night is charged the reported cost of the session, once.
      expect(ctx.budget.status().spentUsd).toBeCloseTo(0.05, 6);
      expect(nightSpentUsd(s.budgetDir, EPOCH)).toBeCloseTo(0.05, 6);
    } finally {
      ctx.budget.close();
    }
  });

  /** Journals a run that started and was killed before Tirion named its session. */
  const killedBeforeSession = (s: Setup) => {
    mkdirSync(s.runDir, { recursive: true });
    appendFileSync(
      sessionJournalFile(s.runDir),
      `${JSON.stringify({ key: KEY, state: "starting", baseHead: null, ts: new Date().toISOString() })}\n`,
    );
  };

  it("after a kill before the session id, skips the reset where HEAD has no commit and still cleans", async () => {
    const dir = scratchDir("tirion");
    vi.stubEnv("SUNSET_HOME", dir);
    const worktree = join(dir, "worktrees", "unborn");
    mkdirSync(worktree, { recursive: true });
    await runGit(worktree, ["init", "-q"]);
    const s: Setup = {
      dir,
      worktree,
      runDir: join(dir, "runs", EPOCH),
      budgetDir: join(dir, "budget"),
    };
    killedBeforeSession(s);
    writeFileSync(join(worktree, "junk.txt"), "left by the killed run\n");
    const gitCalls: string[][] = [];
    const ctx = context(s, {
      git: async (cwd, args) => {
        gitCalls.push([...args]);
        return runGit(cwd, args);
      },
    });
    try {
      const outcome = await runTirion(ctx, task(s, "nochange"));
      expect(outcome).toMatchObject({ kind: "failed", resumed: false });
      expect(existsSync(join(worktree, "junk.txt"))).toBe(false);
      expect(gitCalls.some((a) => a[0] === "reset")).toBe(false);
      expect(gitCalls).toContainEqual(["clean", "-ffdx"]);
      const cleaned = readEvents(s.runDir).find((e) => e.kind === "tirion.worktree_cleaned");
      expect(cleaned?.data).toMatchObject({ reset: false });
    } finally {
      ctx.budget.close();
    }
  });

  /** A worktree in `SUNSET_HOME` whose repository has no commit yet (an unborn `HEAD`). */
  const unbornSetup = async (): Promise<Setup> => {
    const dir = scratchDir("tirion");
    vi.stubEnv("SUNSET_HOME", dir);
    const worktree = join(dir, "worktrees", "unborn");
    mkdirSync(worktree, { recursive: true });
    await runGit(worktree, ["init", "-q"]);
    return { dir, worktree, runDir: join(dir, "runs", EPOCH), budgetDir: join(dir, "budget") };
  };

  it("after a restart, a commit made since a recorded unborn HEAD counts as a change", async () => {
    const s = await unbornSetup();
    killedBeforeSession(s);
    // The killed run committed before it ended.
    writeFileSync(join(s.worktree, "b.txt"), "committed by the killed run\n");
    await runGit(s.worktree, ["add", "b.txt"]);
    await runGit(s.worktree, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "work",
    ]);
    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "nochange"));
      expect(outcome).toMatchObject({ kind: "patched" });
      expect(journalState(s.runDir, KEY).baseHead).toBeNull();
    } finally {
      ctx.budget.close();
    }
  });

  it("after a restart, a still unborn HEAD without changes is unchanged", async () => {
    const s = await unbornSetup();
    killedBeforeSession(s);
    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "nochange"));
      expect(outcome).toMatchObject({
        kind: "failed",
        evidence: "exit 0 with no change in the worktree",
      });
      expect(journalState(s.runDir, KEY).baseHead).toBeNull();
    } finally {
      ctx.budget.close();
    }
  });

  it("an old journal without a recorded base reads HEAD as before", () => {
    const s: Setup = {
      dir: "",
      worktree: "",
      runDir: join(scratchDir("tirion"), "runs", EPOCH),
      budgetDir: "",
    };
    mkdirSync(s.runDir, { recursive: true });
    appendFileSync(
      sessionJournalFile(s.runDir),
      `${JSON.stringify({ key: KEY, state: "starting", ts: "2026-09-22T00:00:00Z" })}\n`,
    );
    expect(journalState(s.runDir, KEY).baseHead).toBeUndefined();
    appendFileSync(
      sessionJournalFile(s.runDir),
      `${JSON.stringify({ key: KEY, state: "starting", baseHead: "abc", ts: "2026-09-22T00:00:01Z" })}\n`,
    );
    expect(journalState(s.runDir, KEY).baseHead).toBe("abc");
  });

  it("after a kill before the session id, still resets a worktree with a commit and reports a git failure", async () => {
    const s = await setup();
    killedBeforeSession(s);
    writeFileSync(join(s.worktree, "a.txt"), "changed by the killed run\n");
    const ok = context(s);
    try {
      await runTirion(ok, task(s, "nochange"));
      expect(readFileSync(join(s.worktree, "a.txt"), "utf8")).toBe("hello\n");
      const cleaned = readEvents(s.runDir).find((e) => e.kind === "tirion.worktree_cleaned");
      expect(cleaned?.data).toMatchObject({ reset: true });
    } finally {
      ok.budget.close();
    }

    const t = await setup();
    killedBeforeSession(t);
    const broken = context(t, {
      git: async (cwd, args) => {
        if (args[0] === "reset") throw new Error("git reset failed: index locked");
        return runGit(cwd, args);
      },
    });
    try {
      const outcome = await runTirion(broken, task(t, "nochange"));
      expect(outcome.evidence).toContain("git reset failed: index locked");
      expect(calls(t)).toHaveLength(0);
      const events = readEvents(t.runDir);
      expect(events.map((e) => e.kind)).toContain("tirion.error");
      expect(events.map((e) => e.kind)).not.toContain("tirion.worktree_cleaned");
    } finally {
      broken.budget.close();
    }
  });

  it("a kill before the session id was reported starts fresh in a clean worktree", async () => {
    const s = await setup();
    await killDuring(s, "hang-before-header", () => existsSync(join(s.worktree, "junk.txt")));
    expect(journalState(s.runDir, KEY)).toMatchObject({ started: true, sessionId: null });

    const ctx = context(s);
    try {
      const outcome = await runTirion(ctx, task(s, "nochange"));
      // The fresh run changes nothing, so the junk of the killed run must be gone.
      expect(outcome).toMatchObject({ kind: "failed", resumed: false });
      expect(existsSync(join(s.worktree, "junk.txt"))).toBe(false);
      expect(readFileSync(join(s.worktree, "a.txt"), "utf8")).toBe("hello\n");
      expect(calls(s).at(-1)?.argv).not.toContain("--resume");
      expect(readEvents(s.runDir).map((e) => e.kind)).toContain("tirion.worktree_cleaned");
    } finally {
      ctx.budget.close();
    }
  });
});

/** A second committed worktree next to the first one of `s`. */
async function secondWorktree(s: Setup, name: string): Promise<string> {
  const worktree = join(s.dir, "worktrees", name);
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, "a.txt"), "hello\n");
  await runGit(worktree, ["init", "-q"]);
  await runGit(worktree, ["add", "a.txt"]);
  await runGit(worktree, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  return worktree;
}

describe("runTirion with modules in parallel", { timeout: CHILD_PROCESS_TEST_TIMEOUT_MS }, () => {
  it("two runs at once on one run directory both finish, each session with its own result", async () => {
    const s = await setup();
    const other = await secondWorktree(s, "other");
    const ctx = context(s);
    try {
      const [one, two] = await Promise.all([
        runTirion(ctx, task(s, "patched")),
        runTirion(
          ctx,
          task(s, "patched", { module: "api", key: "acme/app:api:1", worktree: other }),
        ),
      ]);
      expect(one.kind).toBe("patched");
      expect(two.kind).toBe("patched");
      const sessions = await openSubagentSessionStore(s.runDir).list();
      const byModule = new Map(sessions.map((r) => [r.metadata?.module, r]));
      expect(byModule.get("core")?.status).toBe("succeeded");
      expect(byModule.get("api")?.status).toBe("succeeded");
      expect(byModule.get("core")?.result?.exitCode).toBe(0);
      expect(byModule.get("api")?.result?.exitCode).toBe(0);
      expect(byModule.get("core")?.id).not.toBe(byModule.get("api")?.id);
      expect(supervisorUsers(subagentSessionFile(s.runDir))).toBe(0);
    } finally {
      ctx.budget.close();
    }
  });

  it("two run directories at once both finish", async () => {
    const s = await setup();
    const other = await secondWorktree(s, "other");
    const ctx = context(s);
    const otherRunDir = join(s.dir, "runs", "2026-09-23");
    try {
      const [one, two] = await Promise.all([
        runTirion(ctx, task(s, "patched")),
        runTirion(
          { ...ctx, runDir: otherRunDir },
          task(s, "patched", { module: "api", key: "acme/app:api:1", worktree: other }),
        ),
      ]);
      expect([one.kind, two.kind]).toEqual(["patched", "patched"]);
      expect(await openSubagentSessionStore(otherRunDir).list()).toHaveLength(1);
    } finally {
      ctx.budget.close();
    }
  });

  it("a run that fails still releases its use of the supervisor", async () => {
    const { s, outcome, events } = await run("badjson");
    expect(outcome.kind).toBe("failed");
    expect(supervisorUsers(subagentSessionFile(s.runDir))).toBe(0);
    expect(events.filter((e) => e.kind === "tirion.sessions_swept")).toHaveLength(1);
  });
});
