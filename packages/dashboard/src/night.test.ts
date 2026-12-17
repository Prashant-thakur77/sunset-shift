import { beforeAll, describe, expect, it } from "vitest";
import { buildNightView } from "./night.js";
import {
  EOL_FILE,
  EPOCH,
  ev,
  makeScratch,
  type Scratch,
  writeEvents,
} from "./test-support/fixtures.js";

beforeAll(() => {
  process.env.OMEGA_STORE_KEY = "ab".repeat(32);
});

function sources(s: Scratch) {
  return {
    runsDir: s.runsDir,
    budgetDir: s.budgetDir,
    eolFile: EOL_FILE,
    approvalStore: s.approvalStore,
    capUsd: 25,
  };
}

describe("the burn-down", () => {
  it("counts a module that ends twice once, at its last terminal time", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("module_queued", 0, "acme/shop", "core"),
      ev("module_queued", 0, "acme/shop", "web"),
      ev("module_queued", 0, "acme/shop", "db"),
      ev("module_refused", 10, "acme/shop", "core", undefined, 1),
      ev("module_merged", 20, "acme/shop", "core", undefined, 2),
      ev("module_merged", 30, "acme/shop", "web"),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.burnDown.map((p) => p.left)).toEqual([3, 2, 1]);
    expect(view.burnDown.at(-1)?.left).toBe(
      view.modules.filter((m) => m.state !== "merged" && m.state !== "refused").length,
    );
    expect(view.burnDown.every((p) => p.left >= 0)).toBe(true);
    const times = view.burnDown.map((p) => p.ts);
    expect(times).toEqual(times.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it("counts a refused module as left while its retry runs", async () => {
    const s = makeScratch();
    const base = [
      ev("module_queued", 0, "acme/shop", "core"),
      ev("module_queued", 0, "acme/shop", "web"),
      ev("module_refused", 10, "acme/shop", "core", undefined, 1),
      ev("module_started", 15, "acme/shop", "core", undefined, 2),
    ];
    writeEvents(s.runDir, base);
    const running = await buildNightView(EPOCH, sources(s));
    expect(running.burnDown.at(-1)?.left).toBe(2);
    writeEvents(s.runDir, [...base, ev("module_merged", 20, "acme/shop", "core", undefined, 2)]);
    const done = await buildNightView(EPOCH, sources(s));
    expect(done.burnDown.map((p) => p.left)).toEqual([2, 1]);
  });

  it("never goes below zero", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("module_merged", 5, "acme/shop", "a"),
      ev("module_merged", 6, "acme/shop", "a"),
      ev("module_refused", 7, "acme/shop", "a"),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.burnDown.map((p) => p.left)).toEqual([1, 0]);
  });
});
