import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonValue } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { buildNightView, listEpochs } from "./night.js";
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

describe("listEpochs", () => {
  function night(runsDir: string, epoch: string, writtenAtS?: number): void {
    const dir = join(runsDir, epoch);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "manifest.json"), "{}");
    if (writtenAtS === undefined) return;
    const file = join(dir, "events.jsonl");
    writeFileSync(file, "");
    utimesSync(file, writtenAtS, writtenAtS);
  }

  it("puts the night written to last first, whatever its date", () => {
    const { runsDir } = makeScratch("2026-12-21");
    night(runsDir, "2026-12-21", 2_000_000_000);
    night(runsDir, "2026-12-28", 1_900_000_000);
    expect(listEpochs(runsDir)).toEqual(["2026-12-21", "2026-12-28"]);
  });

  it("puts folders without events.jsonl after every folder with one", () => {
    const { runsDir } = makeScratch("2026-12-21");
    night(runsDir, "2026-12-21", 2_000_000_000);
    night(runsDir, "2026-12-28", 1_900_000_000);
    night(runsDir, "2026-12-27");
    night(runsDir, "2026-12-30");
    mkdirSync(join(runsDir, "not-a-date"));
    writeFileSync(join(runsDir, "2026-12-31"), "");
    expect(listEpochs(runsDir)).toEqual(["2026-12-21", "2026-12-28", "2026-12-30", "2026-12-27"]);
  });

  it("keeps date order, newest first, for equal events times", () => {
    const { runsDir } = makeScratch("2026-12-20");
    night(runsDir, "2026-12-20", 2_000_000_000);
    night(runsDir, "2026-12-22", 2_000_000_000);
    night(runsDir, "2026-12-21", 2_000_000_000);
    expect(listEpochs(runsDir)).toEqual(["2026-12-22", "2026-12-21", "2026-12-20"]);
  });

  it("is empty when the runs folder is absent", () => {
    const { root } = makeScratch();
    expect(listEpochs(join(root, "missing"))).toEqual([]);
  });
});

describe("the modules of a night", () => {
  it("makes no module of worktree events and counts dispatcher.done-only modules apart", async () => {
    const s = makeScratch();
    const repo = "sunset-shift-fleet/xsync";
    const worktree = "sunset-shift-fleet_xsync-9bd2085aa2";
    writeEvents(s.runDir, [
      ev("module_queued", 0, repo, "com.antkorwin:xsync"),
      ev("worktree_created", 1, worktree, "com.antkorwin:xsync:characterize"),
      ev("worktree_reused", 2, worktree, "com.antkorwin:xsync:characterize"),
      ev("worktree_kept", 3, worktree, "com.antkorwin:xsync:characterize"),
      ev("step_started", 3, worktree, "com.antkorwin:xsync:characterize"),
      ev("dispatcher.done", 4, "sunset-shift-fleet/jot", "com.contrastsecurity:jot", {
        state: "skipped",
      }),
      ev("dispatcher.done", 4, repo, "com.antkorwin:xsync", { state: "queued" }),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.modules.map((m) => `${m.repo}/${m.module}`)).toEqual([
      "sunset-shift-fleet/xsync/com.antkorwin:xsync",
    ]);
    expect(view.finishedEarlier).toBe(1);
    expect(view.counts.notStarted).toBe(1);
    expect(Object.values(view.counts).reduce((a, b) => a + b, 0)).toBe(1);
    expect(view.burnDown[0]?.left).toBe(1);
  });
});

describe("stations and pull requests to merge", () => {
  it("gives each module its station and lists a test pull request awaiting a person", async () => {
    const s = makeScratch();
    const repo = "sunset-shift-fleet/cryptid-java";
    writeEvents(s.runDir, [
      ev("module_queued", 0, repo, "cryptid:cryptid-core"),
      ev("module_started", 1, repo, "cryptid:cryptid-core", undefined, 1),
      ev("characterize_started", 2, repo, "cryptid:cryptid-core"),
      ev("module_parked", 3, repo, "cryptid:cryptid-core", {
        reason: "awaiting merge of test pull request 1",
        awaiting: "merge",
      }),
      ev("module_queued", 0, repo, "cryptid:cryptid-web"),
      ev("gatekeeper.pull_request", 4, repo, "cryptid:cryptid-web", { prNumber: 7 }),
      ev("gatekeeper.check.sonar", 5, repo, "cryptid:cryptid-web", { status: "failed" }),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    const byName = new Map(view.modules.map((m) => [m.module, m]));
    expect(byName.get("cryptid:cryptid-core")?.station).toBe(1);
    expect(byName.get("cryptid:cryptid-web")?.station).toBe(5);
    expect(byName.get("cryptid:cryptid-core")?.cause).toBe(
      "A pull request waits for you to merge it",
    );
    expect(view.merges).toEqual([
      {
        repo,
        module: "cryptid:cryptid-core",
        pullRequest: "1",
        url: "https://github.com/sunset-shift-fleet/cryptid-java/pull/1",
      },
    ]);
  });
});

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

function beat(offset: number, inProgress: JsonValue) {
  return ev("controller.heartbeat", offset, undefined, undefined, {
    inProgress,
    spentUsd: 1,
    timeLeftMs: 1000,
  });
}

describe("crew event kinds", () => {
  it("shows the first entry that names a known module", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("module_started", 1, "acme", "web", undefined, 1),
      beat(5, [
        { module: "acme/unknown", step: "skipped" },
        { module: "acme/web", step: "x" },
        { module: "acme/api", step: "y" },
      ]),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.inProgress).toMatchObject({ repo: "acme", module: "web", step: "x" });
  });

  it("resolves an owner/name repo with a nested module path", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("module_started", 1, "acme/shop", "services/web", undefined, 1),
      beat(5, [{ module: "acme/shop/services/web", step: "codemod" }]),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.inProgress).toMatchObject({
      repo: "acme/shop",
      module: "services/web",
      step: "codemod",
    });
  });

  it("resolves a heartbeat that comes before the module's first event", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      beat(1, [{ module: "acme/shop/services/web", step: "codemod" }]),
      ev("module_started", 2, "acme/shop", "services/web", undefined, 1),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.inProgress).toMatchObject({
      repo: "acme/shop",
      module: "services/web",
      step: "codemod",
    });
  });

  it("takes a null step when absent", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("module_started", 1, "acme", "web", undefined, 1),
      beat(5, [null, 3, { module: 4 }, { module: "a/b/c" }, { module: "acme/web" }]),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.inProgress).toMatchObject({ repo: "acme", module: "web", step: null });
  });

  it("shows none for an empty or malformed inProgress", async () => {
    for (const bad of [
      [],
      "x",
      null,
      {},
      [{ module: "nosplit" }],
      [{ module: "a/" }],
      [{ module: "acme/nope" }],
    ]) {
      const s = makeScratch();
      writeEvents(s.runDir, [ev("module_started", 1, "acme", "web", undefined, 1), beat(5, bad)]);
      const view = await buildNightView(EPOCH, sources(s));
      expect(view.inProgress).toBeNull();
    }
    const s = makeScratch();
    writeEvents(s.runDir, [ev("controller.heartbeat", 5, undefined, undefined, undefined)]);
    expect((await buildNightView(EPOCH, sources(s))).inProgress).toBeNull();
  });

  it("clears the module in progress when the night ends", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("module_started", 1, "acme", "web", undefined, 1),
      beat(5, [{ module: "acme/web", step: "x" }]),
      ev("controller.night_ended", 9, undefined, undefined, { reason: "done" }),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.inProgress).toBeNull();
    expect(view.finished).toBe(true);
  });

  it("takes the cap of a running night from controller.planned", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("controller.planned", 0, undefined, undefined, { capUsd: 250 }),
      ev("module_started", 1, "acme", "web", undefined, 1),
    ]);
    const view = await buildNightView(EPOCH, { ...sources(s), capUsd: 20 });
    expect(view.budget.capUsd).toBe(250);
    expect(view.budget.capFrom).toBe("night");
  });

  it("keeps the configured cap when no event holds one", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("controller.planned", 0),
      ev("module_started", 1, "acme", "web", undefined, 1),
    ]);
    const view = await buildNightView(EPOCH, { ...sources(s), capUsd: 20 });
    expect(view.budget.capUsd).toBe(20);
    expect(view.budget.capFrom).toBe("config");
  });

  it("ranks night_ended over budget_checked over controller.planned", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("controller.planned", 0, undefined, undefined, { capUsd: 250 }),
      ev("budget_checked", 2, undefined, undefined, { capUsd: 120 }),
    ]);
    expect((await buildNightView(EPOCH, { ...sources(s), capUsd: 20 })).budget.capUsd).toBe(120);
    writeEvents(s.runDir, [
      ev("controller.planned", 0, undefined, undefined, { capUsd: 250 }),
      ev("budget_checked", 2, undefined, undefined, { capUsd: 120 }),
      ev("controller.night_ended", 9, undefined, undefined, { reason: "done", capUsd: 90 }),
    ]);
    expect((await buildNightView(EPOCH, { ...sources(s), capUsd: 20 })).budget.capUsd).toBe(90);
  });

  it("counts resubmitted and already_submitted events as resumes", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("controller.resubmitted", 1, "acme", "a"),
      ev("controller.resubmitted", 2, "acme", "b"),
      ev("controller.already_submitted", 3, "acme", "c"),
      ev("step_resumed", 4, "acme", "d"),
    ]);
    const view = await buildNightView(EPOCH, sources(s));
    expect(view.durability.stepsResumed).toBe(3);
  });

  it("reads a events.jsonl written the way the crew writes it", async () => {
    const s = makeScratch();
    const lines = [
      ev("module_started", 1, "acme", "web", undefined, 1),
      ev("module_started", 2, "acme", "api", undefined, 1),
      ev("module_started", 3, "acme", "db", undefined, 1),
      ev("controller.resubmitted", 4, "acme", "db"),
      ev("controller.already_submitted", 5, "acme", "api"),
      ev("module_merged", 10, "acme", "api", { pullRequest: "https://example.test/pr/2" }),
      ev("module_refused", 11, "acme", "db", { reason: "tests failed" }),
      beat(12, [{ module: "acme/web", step: "module_started" }]),
    ];
    writeFileSync(
      join(s.runDir, "events.jsonl"),
      lines.map((e) => `${JSON.stringify(e)}\n`).join(""),
    );
    const view = await buildNightView(EPOCH, sources(s));
    const state = (m: string) => view.modules.find((x) => x.module === m)?.state;
    expect(state("api")).toBe("merged");
    expect(state("db")).toBe("refused");
    expect(state("web")).toBe("running");
    expect(view.inProgress).toMatchObject({ repo: "acme", module: "web", step: "module_started" });
    expect(view.durability.stepsResumed).toBe(2);
    expect(view.finished).toBe(false);
  });
});
