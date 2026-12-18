import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openBudget, readEvents } from "@sunset-shift/core";
import { CHILD_PROCESS_TEST_TIMEOUT_MS, scratchDir } from "@sunset-shift/core/test-support";
import { beforeAll, describe, expect, it } from "vitest";
import { runGit } from "../tirion/worker.js";
import {
  AdmissionError,
  admissionIdentity,
  admitTirion,
  requireAdmitted,
  savedAdmission,
  tirionAdmissionArgs,
} from "./admission.js";
import { runAdmitTrial, tirionVersion, trialChecks } from "./admit-trial.js";
import { type DelegatedContext, omegaStores } from "./omega-cli.js";

const WORKER = fileURLToPath(new URL("./test-support/fake-worker.mjs", import.meta.url));
const FAKE_TIRION = fileURLToPath(
  new URL("../tirion/test-support/fake-tirion.mjs", import.meta.url),
);
const EPOCH = "2026-10-03";

beforeAll(() => {
  chmodSync(WORKER, 0o755);
  chmodSync(FAKE_TIRION, 0o755);
});

async function setup(exitCode: number) {
  const dir = scratchDir("admit");
  const worktree = join(dir, "worktrees", "repo");
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(dir, "worktrees", "exit-code"), String(exitCode));
  writeFileSync(join(worktree, "a.txt"), "hello\n");
  await runGit(worktree, ["init", "-q"]);
  const ctx: DelegatedContext = { epoch: EPOCH, runDir: join(dir, "runs", EPOCH) };
  const budget = openBudget(join(dir, "budget"), EPOCH, { nightUsd: 10, repoUsd: 10 });
  const options = {
    tirionCommand: WORKER,
    tirionVersion: "9.9.9",
    promptTemplate: "Migrate {module}",
    trialWorktree: worktree,
    budget,
    scope: { repo: "r", module: "admission" },
    maxUsd: 1,
    timeoutS: 30,
  };
  return { dir, ctx, budget, options };
}

describe("admissionIdentity", () => {
  it("changes with the version, model, template and arguments", () => {
    const base = { tirionVersion: "1", promptTemplate: "t", profileArgs: ["a"] };
    const id = admissionIdentity(base);
    expect(admissionIdentity({ ...base })).toBe(id);
    expect(admissionIdentity({ ...base, tirionVersion: "2" })).not.toBe(id);
    expect(admissionIdentity({ ...base, configSet: "m" })).not.toBe(id);
    expect(admissionIdentity({ ...base, promptTemplate: "u" })).not.toBe(id);
    expect(admissionIdentity({ ...base, profileArgs: ["b"] })).not.toBe(id);
    expect(tirionAdmissionArgs(5, "m")).toContain("--config-set");
  });
});

describe("admitTirion with the real omega CLI", {
  timeout: CHILD_PROCESS_TEST_TIMEOUT_MS * 2,
}, () => {
  it("admits a worker that passes every gate, reuses the kit, and admits again on a change", async () => {
    const { ctx, budget, options } = await setup(0);
    try {
      const first = await admitTirion(ctx, options);
      expect(first.gates.map((g) => g.id)).toEqual([
        "manifest",
        "lane_policy",
        "redaction",
        "delegated_work_execution",
        "worker_pool_receipt",
        "worker_pool_eval",
        "no_forbidden_substrings",
      ]);
      expect(first.kit.ready).toBe(true);
      expect(first.reused).toBe(false);
      expect(() => requireAdmitted(first)).not.toThrow();
      // No cost could be read: the whole reservation is charged.
      expect(budget.status().spentUsd).toBeCloseTo(1);

      const again = await admitTirion(ctx, options);
      expect(again.reused).toBe(true);
      const changed = await admitTirion(ctx, { ...options, configSet: "other-model" });
      expect(changed.reused).toBe(false);
      const kinds = readEvents(ctx.runDir).map((e) => e.kind);
      expect(kinds).toContain("admission.admitted");
      expect(kinds).toContain("admission.reused");
      expect(savedAdmission(omegaStores(ctx).dir, "other")).toEqual({
        reason: "the identity changed",
      });
    } finally {
      budget.close();
    }
  });

  it("does not admit a worker that fails a gate, and names the gate", async () => {
    const { ctx, budget, options } = await setup(3);
    try {
      const admission = await admitTirion(ctx, options);
      expect(admission.kit.ready).toBe(false);
      let caught: unknown;
      try {
        requireAdmitted(admission);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AdmissionError);
      const error = caught as AdmissionError;
      expect(error.failedGates).toEqual(["worker_pool_receipt", "worker_pool_eval"]);
      expect(error.message).toContain("worker_pool_receipt");
      expect(readEvents(ctx.runDir).map((e) => e.kind)).toContain("admission.refused");
      // A kit that is not ready is never reused.
      expect(savedAdmission(omegaStores(ctx).dir, admission.identity)).toEqual({
        reason: "the saved kit is not ready",
      });
    } finally {
      budget.close();
    }
  });

  it("settles the trial at the cost its session record gives, and caps it at its reservation", async () => {
    const { dir, ctx, budget, options } = await setup(0);
    try {
      writeFileSync(join(dir, "worktrees", "cost-micros"), "225065");
      await admitTirion(ctx, { ...options, maxUsd: 0.4 });
      expect(budget.status().spentUsd).toBeCloseTo(0.225065);
      expect(readFileSync(join(dir, "worktrees", "cap-seen"), "utf8")).toBe("0.400000");
      const settled = readEvents(ctx.runDir).find((e) => e.kind === "admission.settled");
      expect(settled?.data).toMatchObject({ costUsd: 0.225065, costEstimated: false });
    } finally {
      budget.close();
    }
  });

  it("falls back to the reservation, and says so, when no cost can be read", async () => {
    const { ctx, budget, options } = await setup(0);
    try {
      await admitTirion(ctx, { ...options, maxUsd: 0.4 });
      expect(budget.status().spentUsd).toBeCloseTo(0.4);
      const settled = readEvents(ctx.runDir).find((e) => e.kind === "admission.settled");
      expect(settled?.data).toMatchObject({ costUsd: 0.4, costEstimated: true });
      expect(JSON.stringify(settled?.data)).toContain("no cost could be read");
    } finally {
      budget.close();
    }
  });

  it("refuses the trial when the budget does", async () => {
    const { ctx, budget, options } = await setup(0);
    try {
      await expect(admitTirion(ctx, { ...options, maxUsd: 100 })).rejects.toThrow(
        "refused by the budget",
      );
    } finally {
      budget.close();
    }
  });

  it("reserves again for a second admission with the same identity and is refused when the caps are used", async () => {
    const { ctx, budget, options } = await setup(3);
    try {
      // Not ready, so the kit is never reused and the second call runs a new trial.
      await admitTirion(ctx, { ...options, maxUsd: 6 });
      expect(budget.status().spentUsd).toBeCloseTo(6);
      await expect(admitTirion(ctx, { ...options, maxUsd: 6 })).rejects.toThrow(
        "refused by the budget",
      );
    } finally {
      budget.close();
    }
  });

  it("does not reserve twice after a crash between the reservation and the trial", async () => {
    const { ctx, budget, options } = await setup(0);
    try {
      const identity = admissionIdentity({
        tirionVersion: options.tirionVersion,
        promptTemplate: options.promptTemplate,
        profileArgs: tirionAdmissionArgs(options.timeoutS),
      });
      const dir = omegaStores(ctx).dir;
      mkdirSync(dir, { recursive: true });
      // The state a crashed run left: attempt 1 started and reserved, never settled.
      writeFileSync(
        join(dir, "tirion-admission-attempts.json"),
        JSON.stringify({ attempts: { [identity]: 1 }, settled: [] }),
      );
      const held = await budget.reserve(`admission:${identity}#1`, options.scope, 1);
      expect("refused" in held).toBe(false);
      await admitTirion(ctx, options);
      expect(budget.status().spentUsd).toBeCloseTo(1);
    } finally {
      budget.close();
    }
  });

  it("takes a trial patch from admission to consolidated", async () => {
    const result = await runAdmitTrial({
      base: scratchDir("admit-trial"),
      nightUsd: 4,
      repoUsd: 4,
      tirionCommand: WORKER,
      timeoutS: 30,
    });
    expect(result.admission.kit.ready).toBe(true);
    expect(result.stage).toBe("consolidated");
    expect(result.gate?.consolidated).toBe(true);
  });

  it("reads the version and builds real checks", async () => {
    expect(await tirionVersion(WORKER)).toBe("tirion 9.9.9-fake");
    await expect(tirionVersion(join(scratchDir("nover"), "absent"))).rejects.toThrow("--version");
    expect(trialChecks("/w").map((c) => c.id)).toEqual(["world-line", "hello-line"]);
  });
});
