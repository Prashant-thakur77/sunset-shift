import { chmodSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openBudget, readEvents, systemProgram } from "@sunset-shift/core";
import { CHILD_PROCESS_TEST_TIMEOUT_MS, scratchDir } from "@sunset-shift/core/test-support";
import { beforeAll, describe, expect, it } from "vitest";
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

async function patchedWorktree(): Promise<{
  ctx: DelegatedContext;
  worktree: string;
  baseRef: string;
  sessionId: string;
}> {
  const dir = scratchDir("gate");
  const worktree = join(dir, "worktrees", "repo");
  await mkdir(worktree, { recursive: true });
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
        prompt: "patched",
        worktree,
        timeoutS: 60,
        maxUsd: 1,
      },
    );
    expect(outcome.kind).toBe("patched");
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
