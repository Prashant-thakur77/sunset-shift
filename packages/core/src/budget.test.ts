import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ModelProvider, ModelRequest } from "@future-agi/omega-core";
import { afterAll, describe, expect, it } from "vitest";
import {
  budgetedModelProvider,
  budgetFile,
  nightSpentUsd,
  openBudget,
  toMicros,
} from "./budget.js";
import { killAll, scratchDir, spawnTs, waitExit } from "./test-support/harness.js";

const caps = { nightUsd: 10, repoUsd: 6 };
const scope = (module: string, repo = "acme/app") => ({ repo, module });

afterAll(() => killAll());

describe("toMicros", () => {
  it("stores whole micro-dollars and rounds reservations up", () => {
    expect(toMicros(0.1)).toBe(100_000);
    expect(toMicros(1.0000001)).toBe(1_000_001);
    expect(toMicros(0)).toBe(0);
    expect(() => toMicros(-1)).toThrow("finite");
    expect(() => toMicros(Number.NaN)).toThrow("finite");
  });
});

describe("openBudget", () => {
  it("refuses caps that are not positive", () => {
    expect(() =>
      openBudget(scratchDir("budget"), "2026-09-22", { nightUsd: 0, repoUsd: 1 }),
    ).toThrow("nightUsd");
    expect(() => openBudget(scratchDir("budget"), "../x", caps)).toThrow("epoch");
  });

  it("reserves, settles and reports, and a repeated key changes nothing", async () => {
    const budget = openBudget(scratchDir("budget"), "2026-09-22", caps);
    const first = await budget.reserve("k1", scope("a"), 2);
    expect(first).toMatchObject({ key: "k1", maxUsd: 2, repo: "acme/app", module: "a" });
    expect(await budget.reserve("k1", scope("a"), 5)).toEqual(first);
    expect(budget.status()).toEqual({ spentUsd: 0, reservedUsd: 2, capUsd: 10, level: "ok" });
    await budget.settle("k1", 1.25, { inputTokens: 3 });
    await budget.settle("k1", 9, {});
    expect(budget.status()).toEqual({ spentUsd: 1.25, reservedUsd: 0, capUsd: 10, level: "ok" });
    await expect(budget.settle("missing", 1, {})).rejects.toThrow("no reservation");
    budget.close();
  });

  it("reports a repository's committed dollars, every module of it, and its cap", async () => {
    const budget = openBudget(scratchDir("budget"), "2026-09-22", caps);
    expect(budget.repoStatus?.("acme/app")).toEqual({ committedUsd: 0, capUsd: 6 });
    await budget.reserve("a1", scope("a"), 2);
    await budget.reserve("b1", scope("b"), 1.5);
    await budget.reserve("o1", scope("a", "acme/other"), 3);
    await budget.settle("a1", 0.5, {});
    expect(budget.repoStatus?.("acme/app")).toEqual({ committedUsd: 2, capUsd: 6 });
    budget.limitRepo?.("acme/app", 4);
    expect(budget.repoStatus?.("acme/app")).toEqual({ committedUsd: 2, capUsd: 4 });
    budget.close();
  });

  it("reports a repository as spent when its ledger cannot be read", () => {
    const dir = scratchDir("budget");
    mkdirSync(join(dir, "2026-09-22.sqlite"), { recursive: true });
    const budget = openBudget(dir, "2026-09-22", caps);
    expect(budget.repoStatus?.("acme/app")).toEqual({ committedUsd: 6, capUsd: 6 });
    budget.close();
  });

  it("refuses past the night cap, the repo cap, and new modules past 80%", async () => {
    const budget = openBudget(scratchDir("budget"), "2026-09-22", caps);
    expect(await budget.reserve("r1", scope("a"), 7)).toEqual({ refused: "repo_cap" });
    expect(await budget.reserve("r2", scope("a"), 5)).toHaveProperty("key", "r2");
    expect(await budget.reserve("r3", scope("b", "acme/other"), 6)).toEqual({
      refused: "night_cap",
    });
    expect(await budget.reserve("r4", scope("b", "acme/other"), 3.5)).toHaveProperty("key", "r4");
    expect(budget.status().level).toBe("soft_stop");
    // A new module may not start; one already started may still reserve.
    expect(await budget.reserve("r5", scope("c", "acme/third"), 0.1)).toEqual({
      refused: "soft_stop",
    });
    expect(await budget.reserve("r6", scope("a"), 0.5)).toHaveProperty("key", "r6");
    await budget.settle("r2", 5, {});
    await budget.settle("r4", 3.5, {});
    await budget.settle("r6", 1.5, {});
    expect(budget.status()).toMatchObject({ spentUsd: 10, level: "hard_stop" });
    expect(await budget.reserve("r7", scope("a"), 0.000001)).toEqual({ refused: "night_cap" });
    budget.close();
  });

  it("settles a dead process's reservation at its maximum unless its usage is found", async () => {
    const dir = scratchDir("budget");
    const child = await waitExit(
      spawnTs("reserve-child.ts", [dir, "2026-09-22", "10", "6", "dead", "1", "2", "hold"]),
    );
    expect(child.code, child.stderr).toBe(0);
    const reaped = openBudget(dir, "2026-09-22", caps);
    expect(reaped.status()).toMatchObject({ spentUsd: 2, reservedUsd: 0 });
    reaped.close();

    const other = scratchDir("budget");
    await waitExit(
      spawnTs("reserve-child.ts", [other, "2026-09-22", "10", "6", "dead", "1", "2", "hold"]),
    );
    const found = openBudget(other, "2026-09-22", caps, {
      findUsage: (reservation) => (reservation.key === "dead-0" ? 0.4 : undefined),
    });
    expect(found.status()).toMatchObject({ spentUsd: 0.4, reservedUsd: 0 });
    found.close();
  }, 60_000);

  const killed = async (dir: string) => {
    const child = await waitExit(
      spawnTs("reserve-child.ts", [dir, "2026-09-22", "10", "6", "dead", "1", "2", "hold"]),
    );
    expect(child.code, child.stderr).toBe(0);
  };
  const holderPid = (dir: string, key: string) => {
    const db = new DatabaseSync(budgetFile(dir, "2026-09-22"));
    const row = db.prepare("SELECT pid FROM reservations WHERE key = ?").get(key) as {
      pid: number;
    };
    db.close();
    return row.pid;
  };

  it("corrects a reservation reaped at its maximum when the real cost arrives", async () => {
    const dir = scratchDir("budget");
    await killed(dir);
    const budget = openBudget(dir, "2026-09-22", caps);
    expect(budget.status()).toMatchObject({ spentUsd: 2, reservedUsd: 0 });
    await budget.settle("dead-0", 0.5, { worker: "dead" });
    expect(budget.status()).toMatchObject({ spentUsd: 0.5, reservedUsd: 0 });
    await budget.settle("dead-0", 1.5, {});
    expect(budget.status()).toMatchObject({ spentUsd: 0.5, reservedUsd: 0 });
    budget.close();

    const other = scratchDir("budget");
    await killed(other);
    const found = openBudget(other, "2026-09-22", caps, { findUsage: () => 0.4 });
    expect(found.status().spentUsd).toBe(0.4);
    await found.settle("dead-0", 1, {});
    expect(found.status().spentUsd).toBe(0.4);
    found.close();
  }, 60_000);

  it("takes over an open reservation whose holder is dead", async () => {
    const dir = scratchDir("budget");
    await killed(dir);
    expect(holderPid(dir, "dead-0")).not.toBe(process.pid);
    const budget = openBudget(dir, "2026-09-22", caps);
    expect(await budget.reserve("dead-0", scope("dead"), 2)).toMatchObject({
      key: "dead-0",
      maxUsd: 2,
    });
    expect(holderPid(dir, "dead-0")).toBe(process.pid);
    expect(budget.status()).toMatchObject({ spentUsd: 0, reservedUsd: 2 });
    await budget.settle("dead-0", 1, {});
    expect(budget.status()).toMatchObject({ spentUsd: 1, reservedUsd: 0 });
    budget.close();
  }, 60_000);

  it("reopens a reservation reaped at its maximum without counting a second amount", async () => {
    const dir = scratchDir("budget");
    await killed(dir);
    const budget = openBudget(dir, "2026-09-22", caps);
    expect(budget.status()).toMatchObject({ spentUsd: 2, reservedUsd: 0 });
    expect(await budget.reserve("dead-0", scope("dead"), 2)).toMatchObject({ maxUsd: 2 });
    expect(budget.status()).toMatchObject({ spentUsd: 0, reservedUsd: 2 });
    expect(holderPid(dir, "dead-0")).toBe(process.pid);
    expect(nightSpentUsd(dir, "2026-09-22")).toBe(2);
    await budget.settle("dead-0", 0.75, {});
    const status = budget.status();
    expect(status.spentUsd + status.reservedUsd).toBeLessThanOrEqual(caps.repoUsd);
    expect(status.spentUsd).toBe(0.75);
    budget.close();
  }, 60_000);

  it("leaves a reservation reaped with found usage settled when reserved again", async () => {
    const dir = scratchDir("budget");
    await killed(dir);
    const budget = openBudget(dir, "2026-09-22", caps, { findUsage: () => 0.4 });
    expect(budget.status().spentUsd).toBe(0.4);
    await budget.reserve("dead-0", scope("dead"), 2);
    expect(budget.status()).toMatchObject({ spentUsd: 0.4, reservedUsd: 0 });
    budget.close();
  }, 60_000);

  it("refuses when the ledger cannot be read or written", async () => {
    const dir = scratchDir("budget");
    const file = budgetFile(dir, "2026-09-22");
    mkdirSync(file);
    const budget = openBudget(dir, "2026-09-22", caps);
    expect(await budget.reserve("k", scope("a"), 1)).toEqual({ refused: "ledger_unavailable" });
    expect(budget.status()).toEqual({
      spentUsd: 10,
      reservedUsd: 0,
      capUsd: 10,
      level: "hard_stop",
    });
    await expect(budget.settle("k", 1, {})).rejects.toThrow();
    budget.close();

    const readOnly = scratchDir("budget");
    const writable = openBudget(readOnly, "2026-09-22", caps);
    writable.status();
    writable.close();
    chmodSync(budgetFile(readOnly, "2026-09-22"), 0o444);
    chmodSync(readOnly, 0o555);
    const locked = openBudget(readOnly, "2026-09-22", caps);
    expect(await locked.reserve("k", scope("a"), 1)).toEqual({ refused: "ledger_unavailable" });
    locked.close();
    chmodSync(readOnly, 0o755);
  });

  it("is read by nightSpentUsd, spent and reserved together", async () => {
    const dir = scratchDir("budget");
    expect(nightSpentUsd(dir, "2026-09-22")).toBe(0);
    const budget = openBudget(dir, "2026-09-22", caps);
    await budget.reserve("a", scope("a"), 1.5);
    await budget.reserve("b", scope("b"), 1);
    await budget.settle("b", 0.25, {});
    budget.close();
    expect(nightSpentUsd(dir, "2026-09-22")).toBe(1.75);
    writeFileSync(join(dir, "2026-09-23.sqlite"), "not a database");
    expect(() => nightSpentUsd(dir, "2026-09-23")).toThrow();
  });

  it("keeps amounts as integers in the ledger", async () => {
    const dir = scratchDir("budget");
    const budget = openBudget(dir, "2026-09-22", caps);
    await budget.reserve("a", scope("a"), 0.1);
    await budget.settle("a", 0.2, {});
    budget.close();
    const db = new DatabaseSync(budgetFile(dir, "2026-09-22"));
    const row = db
      .prepare("SELECT typeof(max_micros) AS m, typeof(actual_micros) AS a FROM reservations")
      .get() as { m: string; a: string };
    db.close();
    expect(row).toEqual({ m: "integer", a: "integer" });
  });
});

describe("four parallel processes reserving against one cap", () => {
  it("never exceed it", async () => {
    const dir = scratchDir("budget-parallel");
    const startAt = String(Date.now() + 1_500);
    const exits = await Promise.all(
      ["w0", "w1", "w2", "w3"].map((id, i) =>
        waitExit(
          spawnTs("reserve-child.ts", [
            dir,
            "2026-09-22",
            "5",
            "5",
            id,
            "40",
            "0.17",
            i % 2 ? "settle" : "hold",
            startAt,
          ]),
        ),
      ),
    );
    let accepted = 0;
    for (const exit of exits) {
      expect(exit.code, exit.stderr).toBe(0);
      accepted += (JSON.parse(exit.stdout.trim()) as { accepted: number }).accepted;
    }
    expect(accepted).toBeGreaterThan(0);
    const budget = openBudget(dir, "2026-09-22", { nightUsd: 5, repoUsd: 5 });
    const status = budget.status();
    budget.close();
    expect(status.spentUsd + status.reservedUsd).toBeLessThanOrEqual(5);
  }, 60_000);
});

describe("budgetedModelProvider", () => {
  const provider: ModelProvider = {
    id: "acme:mini",
    supports: ["text"],
    honorsMaxOutputTokens: true,
    hardBudget: { estimateInputTokens: () => 100 },
    generate: async () => ({ content: "ok", usage: { inputTokens: 10, outputTokens: 5 } }),
  } as ModelProvider;
  const request = { messages: [{ role: "user", content: "hello" }] } as unknown as ModelRequest;
  const priceTable = { "acme:mini": { inputPerMillionUsd: 3, outputPerMillionUsd: 15 } };

  it("settles Omega model calls into the same ledger", async () => {
    const budget = openBudget(scratchDir("budget"), "2026-09-22", caps);
    const { ledger, provider: wrapped } = budgetedModelProvider(budget, provider, scope("a"), {
      priceTable,
    });
    expect(wrapped.id).toBe("acme:mini");
    const reservation = await ledger.reserve(provider, request);
    expect(budget.status().reservedUsd).toBeGreaterThan(0);
    const settlement = await ledger.settle(reservation, "completed", {
      inputTokens: 10,
      outputTokens: 5,
    });
    const status = budget.status();
    expect(status.reservedUsd).toBe(0);
    expect(status.spentUsd).toBeCloseTo(settlement.chargedSpend.usd, 6);
    budget.close();
  });

  it("refuses a model call the ledger refuses", async () => {
    const budget = openBudget(scratchDir("budget"), "2026-09-22", { nightUsd: 1, repoUsd: 1 });
    await budget.reserve("held", scope("a"), 0.9999);
    const { ledger } = budgetedModelProvider(budget, provider, scope("a"), { priceTable });
    await expect(ledger.reserve(provider, request)).rejects.toThrow("budget refused");
    budget.close();
  });
});
