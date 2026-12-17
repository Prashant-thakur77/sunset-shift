import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { afterEach, describe, expect, it } from "vitest";
import { compareCodeUnits } from "./compare.js";
import { durablePaths } from "./durable.js";
import {
  type CrewContext,
  clearClaim,
  EffectClaims,
  effect,
  effectKey,
  effectsFile,
  holderAlive,
  processStart,
} from "./effect.js";
import { readEvents, readJsonLines } from "./events.js";
import { scratchDir } from "./test-support/harness.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

function context(dir = scratchDir("effect")): CrewContext {
  const paths = durablePaths(join(dir, "state"));
  const claims = new EffectClaims(paths.claims);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  open.push(claims, ledger);
  return { epoch: "e1", agent: "controller", runDir: join(dir, "run"), ledger, claims };
}

const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid ?? 999_999;

describe("effectKey", () => {
  it("is a stable sha256 hex that changes with any part", () => {
    const parts = { repo: "r", module: "m", patchHash: "h", action: "a" };
    expect(effectKey(parts)).toMatch(/^[0-9a-f]{64}$/);
    expect(effectKey(parts)).toBe(effectKey({ ...parts }));
    expect(effectKey({ ...parts, action: "b" })).not.toBe(effectKey(parts));
  });
});

describe("effect", () => {
  it("performs once, records it, then answers from the ledger", async () => {
    const ctx = context();
    let acts = 0;
    const spec = {
      key: "k1",
      action: "open_pr",
      reconcile: async () => undefined,
      act: async () => {
        acts += 1;
        return { pr: 7 };
      },
    };
    expect(await effect(ctx, spec)).toEqual({ result: { pr: 7 }, source: "performed" });
    expect(await effect(ctx, spec)).toEqual({ result: { pr: 7 }, source: "ledger" });
    expect(acts).toBe(1);
    expect(readJsonLines(effectsFile(ctx.runDir)).map((line) => line.key)).toEqual(["k1"]);
    expect(readEvents(ctx.runDir).map((event) => event.kind)).toEqual([
      "effect.performed",
      "effect.reused",
    ]);
    expect(readEvents(ctx.runDir)[1]?.data).toEqual({ key: "k1", action: "open_pr" });
  });

  it("does not act when the remote already has the write", async () => {
    const ctx = context();
    const outcome = await effect(ctx, {
      key: "k2",
      action: "comment",
      reconcile: async () => ({ id: "c1" }),
      act: async () => {
        throw new Error("must not act");
      },
    });
    expect(outcome).toEqual({ result: { id: "c1" }, source: "reconciled" });
    expect(readJsonLines(effectsFile(ctx.runDir))).toEqual([]);
    expect(
      (
        await effect(ctx, {
          key: "k2",
          action: "comment",
          reconcile: async () => undefined,
          act: async () => ({}),
        })
      ).source,
    ).toBe("ledger");
  });

  it("after a failed act, keeps asking within the visibility window before acting again", async () => {
    const ctx = context();
    await expect(
      effect(ctx, {
        key: "k3",
        action: "push",
        reconcile: async () => undefined,
        act: async () => {
          throw new Error("timeout");
        },
      }),
    ).rejects.toThrow("timeout");
    let asks = 0;
    const outcome = await effect(ctx, {
      key: "k3",
      action: "push",
      visibilityWindowMs: 2_000,
      pollIntervalMs: 20,
      reconcile: async () => {
        asks += 1;
        return asks >= 3 ? { ref: "b" } : undefined;
      },
      act: async () => ({ ref: "again" }),
    });
    expect(outcome).toEqual({ result: { ref: "b" }, source: "reconciled" });
    expect(asks).toBe(3);
  });

  it("acts again once the visibility window passes with nothing found", async () => {
    const ctx = context();
    await expect(
      effect(ctx, {
        key: "k4",
        action: "push",
        reconcile: async () => undefined,
        act: () => Promise.reject(new Error("x")),
      }),
    ).rejects.toThrow();
    const started = Date.now();
    const outcome = await effect(ctx, {
      key: "k4",
      action: "push",
      visibilityWindowMs: 150,
      pollIntervalMs: 50,
      reconcile: async () => undefined,
      act: async () => ({ ref: "b" }),
    });
    expect(outcome.source).toBe("performed");
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  });

  it("makes a second caller in the same process wait for the live holder", async () => {
    const ctx = context();
    let acts = 0;
    const spec = {
      key: "k5",
      action: "merge",
      reconcile: async () => undefined,
      act: async () => {
        acts += 1;
        await new Promise((done) => setTimeout(done, 100));
        return { merged: true };
      },
    };
    const outcomes = await Promise.all([effect(ctx, spec), effect(ctx, spec)]);
    expect(outcomes.map((o) => o.source).sort(compareCodeUnits)).toEqual(["ledger", "performed"]);
    expect(acts).toBe(1);
  });

  it("gives up waiting for a live holder after claimWaitMs", async () => {
    const ctx = context();
    expect(ctx.claims.tryAcquire("k6")).toBeDefined();
    await expect(
      effect(ctx, {
        key: "k6",
        action: "a",
        claimWaitMs: 50,
        reconcile: async () => undefined,
        act: async () => ({}),
      }),
    ).rejects.toThrow("claim still held by a live process");
  });

  it("names the holder, the wait and the manual clear for another host in the timeout error", async () => {
    const ctx = context();
    expect(ctx.claims.tryAcquire("k6b")).toBeDefined();
    const failure = effect(ctx, {
      key: "k6b",
      action: "a",
      claimWaitMs: 30,
      reconcile: async () => undefined,
      act: async () => ({}),
    });
    await expect(failure).rejects.toThrow(`pid ${process.pid} on host ${hostname()}`);
    await expect(failure).rejects.toThrow(/waited \d+ ms/);
    await expect(failure).rejects.toThrow("another host has to be cleared by hand");
  });

  it("gives the claim up when reconcile throws, so the next call goes ahead at once", async () => {
    const ctx = context();
    await expect(
      effect(ctx, {
        key: "k8",
        action: "a",
        reconcile: () => Promise.reject(new Error("remote unreachable")),
        act: async () => ({}),
      }),
    ).rejects.toThrow("remote unreachable");
    const started = Date.now();
    const outcome = await effect(ctx, {
      key: "k8",
      action: "a",
      claimWaitMs: 5_000,
      visibilityWindowMs: 5_000,
      reconcile: async () => undefined,
      act: async () => ({ ok: true }),
    });
    expect(outcome).toEqual({ result: { ok: true }, source: "performed" });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("keeps the claim interrupted when reconcile throws after an interrupted act", async () => {
    const ctx = context();
    await expect(
      effect(ctx, {
        key: "k9",
        action: "a",
        reconcile: async () => undefined,
        act: () => Promise.reject(new Error("timeout")),
      }),
    ).rejects.toThrow("timeout");
    await expect(
      effect(ctx, {
        key: "k9",
        action: "a",
        reconcile: () => Promise.reject(new Error("remote unreachable")),
        act: async () => ({}),
      }),
    ).rejects.toThrow("remote unreachable");
    expect(ctx.claims.tryAcquire("k9")?.interrupted).toBe(true);
  });

  it("gives the claim up when the append fails after an act, and the next call reconciles", async () => {
    const ctx = context();
    mkdirSync(effectsFile(ctx.runDir), { recursive: true });
    let acts = 0;
    let remote: { pr: number } | undefined;
    const spec = {
      key: "k10",
      action: "open_pr",
      claimWaitMs: 5_000,
      visibilityWindowMs: 2_000,
      pollIntervalMs: 20,
      reconcile: async () => remote,
      act: async () => {
        acts += 1;
        remote = { pr: 9 };
        return remote;
      },
    };
    await expect(effect(ctx, spec)).rejects.toThrow();
    const started = Date.now();
    expect(await effect(ctx, spec)).toEqual({ result: { pr: 9 }, source: "reconciled" });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(acts).toBe(1);
  });

  it("answers from the ledger when the holder finished while this caller held the claim", async () => {
    const ctx = context();
    ctx.ledger.commitOnce({
      societyId: "sunset-shift",
      workItemId: "k7",
      stage: "effect",
      leaseId: "l",
      workerPid: 1,
      resultHash: "h",
      payload: { result: { done: true } },
    });
    expect(
      await effect(ctx, {
        key: "k7",
        action: "a",
        reconcile: async () => undefined,
        act: async () => ({}),
      }),
    ).toEqual({
      result: { done: true },
      source: "ledger",
    });
    expect(readEvents(ctx.runDir).map((event) => event.kind)).toEqual(["effect.reused"]);
  });
});

describe("EffectClaims", () => {
  it("refuses a live holder and hands a dead holder's claim over as interrupted when it was acting", () => {
    const claims = context().claims;
    const first = claims.tryAcquire("a");
    expect(first).toEqual({ token: expect.any(String), interrupted: false });
    expect(claims.tryAcquire("a")).toBeUndefined();
    if (first === undefined) throw new Error("no claim");
    claims.markActing("a", first.token);
    claims.abandon("a", first.token);
    const second = claims.tryAcquire("a");
    expect(second?.interrupted).toBe(true);
    if (second === undefined) throw new Error("no claim");
    claims.release("a", second.token);
    expect(claims.tryAcquire("a")?.interrupted).toBe(false);
  });

  it("reports the holder of a key", () => {
    const claims = context().claims;
    expect(claims.holder("h")).toBeUndefined();
    claims.tryAcquire("h");
    expect(claims.holder("h")).toEqual({ pid: process.pid, host: hostname() });
  });
});

describe("clearClaim", () => {
  it("refuses a live holder on this host", () => {
    const dir = scratchDir("clear");
    const ctx = context(dir);
    ctx.claims.tryAcquire("c1");
    expect(() => clearClaim(durablePaths(join(dir, "state")).claims, "c1")).toThrow(
      `held by live pid ${process.pid}`,
    );
    expect(ctx.claims.tryAcquire("c1")).toBeUndefined();
  });

  it("clears a claim from another host and keeps that an act may have started", () => {
    const dir = scratchDir("clear");
    const ctx = context(dir);
    const file = durablePaths(join(dir, "state")).claims;
    expect(clearClaim(file, "absent")).toBe(false);
    ctx.claims.tryAcquire("c2");
    const other = new EffectClaims(file, `${hostname()}-other`);
    open.push(other);
    expect(other.tryAcquire("c3")).toBeDefined();
    const taken = other.tryAcquire("c4");
    if (taken === undefined) throw new Error("no claim");
    other.markActing("c4", taken.token);
    expect(ctx.claims.tryAcquire("c3")).toBeUndefined();
    expect(clearClaim(file, "c3")).toBe(true);
    expect(clearClaim(file, "c4")).toBe(true);
    expect(ctx.claims.tryAcquire("c3")?.interrupted).toBe(false);
    expect(ctx.claims.tryAcquire("c4")?.interrupted).toBe(true);
  });
});

describe("holderAlive", () => {
  const host = hostname();
  it("tells a live process from a dead or reused pid", () => {
    expect(holderAlive({ pid: process.pid, host, proc_start: processStart(process.pid) })).toBe(
      true,
    );
    expect(holderAlive({ pid: process.pid, host, proc_start: "" })).toBe(true);
    expect(holderAlive({ pid: deadPid(), host, proc_start: "" })).toBe(false);
    expect(holderAlive({ pid: 0, host, proc_start: "" })).toBe(false);
    if (processStart(process.pid) !== "") {
      expect(holderAlive({ pid: process.pid, host, proc_start: "1" })).toBe(false);
    }
  });

  it("counts a holder on another host as alive", () => {
    expect(holderAlive({ pid: deadPid(), host: `${host}-other`, proc_start: "" })).toBe(true);
  });

  it("reads no start time for a pid that does not exist", () => {
    expect(processStart(deadPid())).toBe("");
  });
});
