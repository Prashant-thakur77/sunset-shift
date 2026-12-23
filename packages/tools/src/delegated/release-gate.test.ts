import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type CommandRunner,
  type JsonObject,
  openBudget,
  readEvents,
  runCommand,
  systemProgram,
} from "@sunset-shift/core";
import { CHILD_PROCESS_TEST_TIMEOUT_MS, scratchDir } from "@sunset-shift/core/test-support";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { runGit, runTirion } from "../tirion/worker.js";
import {
  type DelegatedContext,
  omega,
  omegaChildEnv,
  omegaJson,
  omegaStores,
} from "./omega-cli.js";
import {
  type GateCheck,
  patchHash,
  ReleaseGateError,
  type ReleaseGateInput,
  releaseGate,
  validateGateInput,
} from "./release-gate.js";

const FAKE = fileURLToPath(new URL("../tirion/test-support/fake-tirion.mjs", import.meta.url));
const EPOCH = "2026-10-01";

beforeAll(() => chmodSync(FAKE, 0o755));

async function patchedWorktree(scenario = "patched"): Promise<{
  ctx: DelegatedContext;
  worktree: string;
  baseRef: string;
  sessionId: string;
}> {
  const dir = scratchDir("gate");
  const worktree = join(dir, "worktrees", "repo");
  // `src/main/java` for the `migrate-same-fail` scenario, which writes `Foo.java` there.
  await mkdir(join(worktree, "src", "main", "java"), { recursive: true });
  writeFileSync(join(worktree, "a.txt"), "hello\n");
  await runGit(worktree, ["init", "-q"]);
  await runGit(worktree, ["add", "a.txt"]);
  await runGit(worktree, [
    "-c",
    "user.name=T",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  const baseRef = (await runGit(worktree, ["rev-parse", "HEAD"])).trim();
  const runDir = join(dir, "runs", EPOCH);
  const budget = openBudget(join(dir, "budget"), EPOCH, { nightUsd: 5, repoUsd: 5 });
  try {
    const outcome = await runTirion(
      {
        epoch: EPOCH,
        runDir,
        budget,
        command: FAKE,
        vortex: { check: async () => ({ name: "tirion", status: "skipped", message: "none" }) },
      },
      {
        repo: "r",
        module: "m",
        attempt: 1,
        key: "r:m:1",
        prompt: scenario,
        worktree,
        timeoutS: 60,
        maxUsd: 1,
      },
    );
    if (scenario === "patched") expect(outcome.kind).toBe("patched");
    expect(outcome.subagentSessionId).toBeDefined();
    return {
      ctx: { epoch: EPOCH, runDir },
      worktree,
      baseRef,
      sessionId: outcome.subagentSessionId ?? "",
    };
  } finally {
    budget.close();
  }
}

const grep = (worktree: string, id: string, word: string): GateCheck => ({
  id,
  command: [systemProgram("grep"), "-q", word, "a.txt"],
  cwd: worktree,
  timeoutMs: 10_000,
});

/** `a.txt` still says hello and `Foo.java` is the one `migrate-same-fail` writes. */
const fooCheck = (worktree: string): GateCheck => ({
  id: "foo",
  command: [systemProgram("grep"), "-q", "same", join("src", "main", "java", "Foo.java")],
  cwd: worktree,
  timeoutMs: 10_000,
});

const valueAfter = (args: readonly string[], flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
};

/** The `delegated-work <sub>` of an omega call, wherever the CLI's own arguments end. */
const subcommand = (args: readonly string[]): string | undefined =>
  valueAfter(args, "delegated-work");

/**
 * The real omega CLI, with every call's arguments kept. With `sessionStatus`, the status the
 * `from-subagent` answer reports is replaced, as a session recorded with that status reads.
 */
function omegaSpy(sessionStatus?: string): { run: CommandRunner; review: () => readonly string[] } {
  const calls: (readonly string[])[] = [];
  const run: CommandRunner = async (file, args, options) => {
    calls.push(args);
    const result = await runCommand(file, args, options);
    if (sessionStatus === undefined || subcommand(args) !== "from-subagent") return result;
    const json = JSON.parse(result.stdout) as { record: { artifact: JsonObject } };
    json.record.artifact.status = sessionStatus;
    return { ...result, stdout: JSON.stringify(json) };
  };
  const review = (): readonly string[] => {
    const found = calls.filter((args) => subcommand(args) === "review");
    expect(found).toHaveLength(1);
    return found[0] ?? [];
  };
  return { run, review };
}

/** The status the session record of the store holds. */
async function sessionStatus(ctx: DelegatedContext, id: string): Promise<unknown> {
  const { json } = await omegaJson(ctx, [
    "delegated-work",
    "get",
    id,
    "--store",
    omegaStores(ctx).delegatedWork,
    "--json",
  ]);
  const record = json.record as { artifact?: { status?: unknown } } | undefined;
  return record?.artifact?.status;
}

describe("validateGateInput", () => {
  const ok: ReleaseGateInput = {
    worktree: "/w",
    baseRef: "abc",
    sessionId: "s",
    checks: [{ id: "c", command: ["/bin/true"], cwd: "/w", timeoutMs: 1000 }],
    lesson: "lesson:x",
  };
  it("accepts the documented shape and refuses everything else", () => {
    expect(() => validateGateInput(ok)).not.toThrow();
    expect(() => validateGateInput({ ...ok, checks: [] })).toThrow("at least one check");
    expect(() => validateGateInput({ ...ok, status: "passed" } as never)).toThrow(
      "unknown release gate keys: status",
    );
    const withStatus = { ...ok.checks[0], status: "passed" };
    expect(() => validateGateInput({ ...ok, checks: [withStatus] } as never)).toThrow(
      "unknown check keys: status",
    );
    expect(() => validateGateInput({ ...ok, lesson: " " })).toThrow("lesson");
    expect(() => validateGateInput({ ...ok, acceptFailedSession: true })).not.toThrow();
    expect(() => validateGateInput({ ...ok, acceptFailedSession: false })).not.toThrow();
    expect(() => validateGateInput({ ...ok, acceptFailedSession: "yes" } as never)).toThrow(
      "acceptFailedSession must be a boolean",
    );
    const check = ok.checks[0] as GateCheck;
    expect(() => validateGateInput({ ...ok, checks: [check, check] })).toThrow("twice");
    expect(() => validateGateInput({ ...ok, checks: [{ ...check, id: "" }] })).toThrow("check id");
    expect(() =>
      validateGateInput({ ...ok, checks: [{ ...check, command: [] }] as never }),
    ).toThrow("command");
    expect(() => validateGateInput({ ...ok, checks: [{ ...check, cwd: "" }] })).toThrow("cwd");
    expect(() => validateGateInput({ ...ok, checks: [{ ...check, timeoutMs: 0 }] })).toThrow(
      "timeoutMs",
    );
  });
  it("hashes what a capture holds", () => {
    expect(patchHash(undefined)).toBe(patchHash({}));
    expect(patchHash({ diff: "a" })).not.toBe(patchHash({ diff: "b" }));
  });
  it("gives omega only the allow-listed environment", () => {
    expect(Object.keys(omegaChildEnv("/h")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
      "GIT_CONFIG_NOSYSTEM",
      "HOME",
      "OMEGA_NO_UPDATE_CHECK",
      "PATH",
    ]);
  });
});

describe("releaseGate with the real omega CLI", {
  timeout: CHILD_PROCESS_TEST_TIMEOUT_MS * 2,
}, () => {
  it("reaches consolidated when every check passes", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree();
    const result = await releaseGate(ctx, {
      worktree,
      baseRef,
      sessionId,
      checks: [grep(worktree, "world", "world"), grep(worktree, "hello", "hello")],
      lesson: "lesson:fake-appends-a-line",
    });
    expect(result.stage).toBe("consolidated");
    expect(result.consolidated).toBe(true);
    expect(result.statuses).toEqual({ review: "approved", merge: "merged", rest: "ready" });
    expect(result.checks.map((c) => c.status)).toEqual(["passed", "passed"]);
    expect(result.patchHash).toMatch(/^[0-9a-f]{64}$/);
    const kinds = readEvents(ctx.runDir).map((e) => e.kind);
    expect(kinds).toContain("release_gate.consolidated");
  });

  it("can not reach consolidated with a failing check", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree();
    const result = await releaseGate(ctx, {
      worktree,
      baseRef,
      sessionId,
      checks: [grep(worktree, "world", "world"), grep(worktree, "missing", "nowhere-in-file")],
      lesson: "lesson:x",
    });
    expect(result.consolidated).toBe(false);
    expect(result.stage).toBe("rejected");
    expect(result.statuses.review).toBe("changes_requested");
    expect(result.checks[1]).toMatchObject({ status: "failed", exitCode: 1 });
    // A timeout is a failure too.
    const slow: GateCheck = {
      id: "slow",
      command: [systemProgram("sleep"), "5"],
      cwd: worktree,
      timeoutMs: 100,
    };
    const timed = await releaseGate(ctx, {
      worktree,
      baseRef,
      sessionId,
      checks: [slow],
      lesson: "lesson:x",
    });
    expect(timed.consolidated).toBe(false);
    expect(timed.checks[0]).toMatchObject({ status: "failed", timedOut: true });
  });

  it("keeps the redacted tail of a failed check in its event", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree();
    const secret = "s3cr3t-token-value-123";
    const env = { ...(ctx.env ?? {}), GITHUB_TOKEN: secret };
    const long = `${"x".repeat(3000)}end ${secret}`;
    const runCheck: CommandRunner = async () => ({
      exitCode: 1,
      stdout: long,
      stderr: "",
      timedOut: false,
    });
    await releaseGate(
      { ...ctx, env, runCheck },
      { worktree, baseRef, sessionId, checks: [grep(worktree, "w", "world")], lesson: "lesson:x" },
    );
    const failed = readEvents(ctx.runDir).find((e) => e.kind === "release_gate.check_failed");
    const tail = String((failed?.data as JsonObject | undefined)?.outputTail);
    expect(tail.length).toBeLessThanOrEqual(2000);
    expect(tail).toContain("end ");
    expect(tail).not.toContain(secret);
  });

  it("approves a failed session's patch that passed every check when asked", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree("migrate-same-fail");
    const spy = omegaSpy();
    const result = await releaseGate(
      { ...ctx, run: spy.run },
      {
        worktree,
        baseRef,
        sessionId,
        checks: [grep(worktree, "hello", "hello"), fooCheck(worktree)],
        lesson: "lesson:x",
        acceptFailedSession: true,
      },
    );
    expect(result.stage).toBe("consolidated");
    expect(result.consolidated).toBe(true);
    expect(result.statuses.review).toBe("approved");
    const review = spy.review();
    expect(valueAfter(review, "--status")).toBe("approved");
    expect(review).toContain(
      "info: the worker session ended as failed; approved by the crew because all 2 checks passed",
    );
    expect(await sessionStatus(ctx, result.records.session)).toBe("failed");
    const accepted = readEvents(ctx.runDir).find(
      (e) => e.kind === "release_gate.failed_session_accepted",
    );
    expect(accepted?.data).toEqual({
      sessionRecordId: result.records.session,
      checks: ["hello", "foo"],
    });
  });

  it("reads the session from the store of the earlier night that wrote it", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree();
    const laterRunDir = join(dirname(ctx.runDir), "2026-10-02");
    await mkdir(laterRunDir, { recursive: true });
    const later = { ...ctx, runDir: laterRunDir };
    const spy = omegaSpy();
    const result = await releaseGate(
      { ...later, run: spy.run },
      { worktree, baseRef, sessionId, checks: [grep(worktree, "h", "hello")], lesson: "lesson:x" },
    );
    expect(result.stage).toBe("consolidated");
    const found = readEvents(laterRunDir).find(
      (e) => e.kind === "release_gate.session_from_earlier_night",
    );
    expect(found?.data).toEqual({ sessionId, epoch: EPOCH });
  });

  it("passes a private copy of the older store to omega and removes it, also on failure", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree();
    const home = dirname(dirname(dirname(ctx.runDir)));
    vi.stubEnv("SUNSET_HOME", home);
    const laterRunDir = join(dirname(ctx.runDir), "2026-10-02");
    await mkdir(laterRunDir, { recursive: true });
    const used: string[] = [];
    const spy: CommandRunner = async (file, args, options) => {
      const at = args.indexOf("--subagent-session-store");
      const path = at < 0 ? undefined : args[at + 1];
      if (path !== undefined) {
        used.push(path);
        expect(existsSync(path)).toBe(true);
        if (failing) return { ...(await runCommand(file, ["--nonexistent-flag"], options)) };
      }
      return runCommand(file, args, options);
    };
    let failing = false;
    const input = {
      worktree,
      baseRef,
      sessionId,
      checks: [grep(worktree, "h", "hello")],
      lesson: "lesson:x",
    };
    const later = { ...ctx, runDir: laterRunDir, run: spy };
    await releaseGate(later, input);
    const first = used[0] ?? "";
    expect(first).not.toBe(join(ctx.runDir, "tirion-subagent-sessions.json"));
    expect(first.startsWith(`${ctx.runDir}${sep}`)).toBe(false);
    expect(existsSync(first)).toBe(false);
    failing = true;
    await expect(releaseGate(later, input)).rejects.toThrow();
    const second = used[1] ?? "";
    expect(second).not.toBe("");
    expect(existsSync(second)).toBe(false);
  });

  it("keeps a failed session's patch with a failed check from consolidating", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree("migrate-same-fail");
    const spy = omegaSpy();
    const result = await releaseGate(
      { ...ctx, run: spy.run },
      {
        worktree,
        baseRef,
        sessionId,
        checks: [fooCheck(worktree), grep(worktree, "missing", "nowhere-in-file")],
        lesson: "lesson:x",
        acceptFailedSession: true,
      },
    );
    expect(result.consolidated).toBe(false);
    expect(result.statuses.review).toBe("changes_requested");
    expect(spy.review()).not.toContain("--status");
    expect(readEvents(ctx.runDir).map((e) => e.kind)).not.toContain(
      "release_gate.failed_session_accepted",
    );
  });

  it("keeps a failed session's patch from consolidating without the option", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree("migrate-same-fail");
    const spy = omegaSpy();
    const result = await releaseGate(
      { ...ctx, run: spy.run },
      { worktree, baseRef, sessionId, checks: [fooCheck(worktree)], lesson: "lesson:x" },
    );
    expect(result.consolidated).toBe(false);
    expect(result.statuses.review).toBe("changes_requested");
    expect(spy.review()).not.toContain("--status");
  });

  it("does not approve a session recorded as timed_out", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree("migrate-same-fail");
    // The session store holds `failed`; the gate is shown `timed_out`, as a timed-out session reads.
    const spy = omegaSpy("timed_out");
    const result = await releaseGate(
      { ...ctx, run: spy.run },
      {
        worktree,
        baseRef,
        sessionId,
        checks: [fooCheck(worktree)],
        lesson: "lesson:x",
        acceptFailedSession: true,
      },
    );
    expect(result.consolidated).toBe(false);
    expect(spy.review()).not.toContain("--status");
    const recorded = readEvents(ctx.runDir).filter(
      (e) => e.kind === "release_gate.session_recorded",
    );
    expect(recorded.at(-1)?.data).toMatchObject({ status: "timed_out" });
  });

  it("is not asked to accept a failed session by the admission trial", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./admit-trial.ts", import.meta.url)),
      "utf8",
    );
    expect(source).toContain("releaseGate(ctx, {");
    expect(source).not.toContain("acceptFailedSession:");
  });

  it("fails when a check changes the patch", async () => {
    const { ctx, worktree, baseRef, sessionId } = await patchedWorktree();
    const touch: GateCheck = {
      id: "writer",
      command: [systemProgram("touch"), "new-file.txt"],
      cwd: worktree,
      timeoutMs: 10_000,
    };
    await expect(
      releaseGate(ctx, { worktree, baseRef, sessionId, checks: [touch], lesson: "lesson:x" }),
    ).rejects.toThrow(ReleaseGateError);
    expect(readEvents(ctx.runDir).map((e) => e.kind)).toContain("release_gate.patch_changed");
    await expect(
      releaseGate(ctx, { worktree, baseRef, sessionId, checks: [], lesson: "lesson:x" }),
    ).rejects.toThrow("at least one check");
  });

  it("names a CLI failure without JSON", async () => {
    const dir = scratchDir("omega-fail");
    const ctx: DelegatedContext = { epoch: EPOCH, runDir: dir };
    await expect(omegaJson(ctx, ["delegated-work", "get", "nope", "--json"])).rejects.toThrow(
      "omega delegated-work get",
    );
    const r = await omega(ctx, ["delegated-work", "get", "nope"]);
    expect(r.exitCode).not.toBe(0);
    expect(omegaStores(ctx).home).toBe(join(dir, "omega", "home"));
  });
});
