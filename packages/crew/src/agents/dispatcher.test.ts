import { join } from "node:path";
import {
  appendEvent,
  type BudgetStatus,
  type CrewEvent,
  compareCodeUnits,
  parseRoster,
} from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { collectFacts } from "@sunset-shift/report";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModuleEnd, ModuleOutcome } from "../pipeline.js";
import { runModule } from "../pipeline.js";
import {
  EPOCH,
  fakeDeps,
  fakeReport,
  mergedReport,
  moduleInput,
  refusedReport,
} from "../test-support/pipeline.js";
import {
  breakCycles,
  type DispatcherDeps,
  type DispatchInput,
  dependencyGate,
  doneEntryOf,
  loadCarryOver,
  loadDone,
  MAX_CARRY_NIGHTS,
  plan,
  previousCarryEpoch,
  recordDone,
  saveCarryOver,
} from "./dispatcher.js";

afterEach(() => vi.unstubAllEnvs());

const OK_BUDGET: BudgetStatus = { spentUsd: 0, reservedUsd: 0, capUsd: 10, level: "ok" };

const roster = (text: string) => parseRoster(text);
const ROSTER = roster(`repos:
  - repo: o/merged
    packs: [java17]
  - repo: o/refused
    packs: [java17]
  - repo: o/parked
    packs: [java17]
`);

function outcome(repo: string, module: string, extra: Partial<ModuleOutcome> = {}): ModuleOutcome {
  return {
    repo,
    module,
    state: "parked",
    reason: "x",
    carryOver: true,
    attempts: 0,
    refusals: [],
    environmentRetries: 0,
    ...extra,
  };
}

function setup(extra: Partial<DispatcherDeps> = {}) {
  const events: CrewEvent[] = [];
  const deps: DispatcherDeps = {
    emit: (e) => events.push(e),
    lessons: { lessons: async () => [] },
    approvals: { state: async () => "pending" },
    ...extra,
  };
  return { deps, events };
}

function input(extra: Partial<DispatchInput> = {}): DispatchInput {
  return {
    epoch: EPOCH,
    roster: ROSTER,
    reports: {
      "o/merged": fakeReport("o/merged", [{ id: "a" }], { testMethods: 100, coverage: [0.9] }),
      "o/refused": fakeReport("o/refused", [{ id: "b" }], { testMethods: 10 }),
      "o/parked": fakeReport("o/parked", [{ id: "c" }], { testMethods: 5, build: false }),
    },
    carryOver: [],
    budget: OK_BUDGET,
    maxModulesPerNight: 20,
    ...extra,
  };
}

describe("plan", () => {
  it("orders repositories by the formula, emits one score each, and the order is stable", async () => {
    const a = setup();
    const first = await plan(input(), a.deps);
    expect(first.scores.map((s) => s.repo)).toEqual(["o/merged", "o/refused", "o/parked"]);
    const scored = a.events.filter((e) => e.kind === "dispatcher.scored");
    expect(scored.map((e) => e.repo)).toEqual(["o/merged", "o/refused", "o/parked"]);
    expect(scored[0]?.data).toMatchObject({
      repo: "o/merged",
      testMethods: 100,
      modules: 1,
      coverage: 0.9,
      build: true,
      earlierRefusals: 0,
      earlierParks: 0,
      openApprovals: 0,
      testDensity: 1,
    });
    // readiness 0.4 + 0.27 + 0.3, risk 0.4 * 1/20
    expect(first.scores[0]?.score).toBeCloseTo(0.97 - 0.02, 6);
    const again = await plan(input(), setup().deps);
    expect(again.modules.map((m) => m.module)).toEqual(first.modules.map((m) => m.module));
    expect(again.scores).toEqual(first.scores);
  });

  it("breaks ties by repository name by code unit", async () => {
    const r = roster(
      "repos:\n  - repo: o/b\n    packs: [java17]\n  - repo: o/B\n    packs: [java17]\n  - repo: o/a\n    packs: [java17]\n",
    );
    const reports = Object.fromEntries(
      ["o/a", "o/b", "o/B"].map((n) => [n, fakeReport(n, [{ id: "m" }])]),
    );
    const result = await plan(input({ roster: r, reports }), setup().deps);
    expect(result.scores.map((s) => s.repo)).toEqual(["o/B", "o/a", "o/b"]);
  });

  it("puts earlier refusals, parks, lessons and open approvals into the risk", async () => {
    const { deps } = setup({
      lessons: {
        lessons: async () => [{ repo: "o/merged" } as never, { repo: "o/other" } as never],
      },
    });
    const carry = [
      outcome("o/merged", "a", { state: "refused", carryOver: true }),
      outcome("o/merged", "x", { awaiting: "approval", patchHash: "p" }),
    ];
    const result = await plan(input({ carryOver: carry }), deps);
    const score = result.scores.find((s) => s.repo === "o/merged");
    expect(score).toMatchObject({ earlierRefusals: 2, earlierParks: 1, openApprovals: 1 });
  });

  it("puts repositories with carried-over modules first, and holds an undecided approval", async () => {
    const carry = [outcome("o/parked", "c", { state: "parked", awaiting: "budget" })];
    const result = await plan(input({ carryOver: carry }), setup().deps);
    expect(result.scores[0]?.repo).toBe("o/parked");
    expect(result.modules[0]).toMatchObject({ repo: "o/parked", carried: { awaiting: "budget" } });

    const waiting = outcome("o/parked", "c", { awaiting: "approval", patchHash: "p" });
    const held = await plan(input({ carryOver: [waiting] }), setup().deps);
    expect(held.modules.map((m) => m.module)).not.toContain("c");
    expect(held.carriedOver).toEqual([waiting]);

    const decided = await plan(
      input({ carryOver: [waiting] }),
      setup({ approvals: { state: async () => "approved" } }).deps,
    );
    expect(decided.modules.map((m) => m.module)).toContain("c");
    const noPatch = await plan(
      input({ carryOver: [outcome("o/parked", "c", { awaiting: "approval" })] }),
      setup().deps,
    );
    expect(noPatch.modules.map((m) => m.module)).toContain("c");
  });

  it("leaves out skipModules with an event", async () => {
    const r = roster(
      "repos:\n  - repo: o/merged\n    packs: [java17]\n    skipModules: [legacy]\n",
    );
    const reports = {
      "o/merged": fakeReport("o/merged", [{ id: "legacy" }, { id: "a", dependsOn: ["legacy"] }]),
    };
    const { deps, events } = setup();
    const result = await plan(input({ roster: r, reports }), deps);
    expect(result.modules.map((m) => m.module)).toEqual(["a"]);
    expect(result.skipped).toEqual([{ repo: "o/merged", module: "legacy", reason: "skipModules" }]);
    expect(events.some((e) => e.kind === "dispatcher.skipped" && e.module === "legacy")).toBe(true);
    // A skipped dependency is nothing to migrate: the dependant is not blocked.
    expect(result.carriedOver).toEqual([]);
  });

  it("skips a repository without a Scout report", async () => {
    const result = await plan(input({ reports: {} }), setup().deps);
    expect(result.modules).toEqual([]);
    expect(result.skipped).toHaveLength(3);
  });

  it("holds at most maxModulesPerNight modules and carries the rest over", async () => {
    const result = await plan(input({ maxModulesPerNight: 2 }), setup().deps);
    expect(result.modules).toHaveLength(2);
    expect(result.carriedOver).toEqual([
      expect.objectContaining({ module: "c", reason: "night_limit", carryOver: true }),
    ]);
  });

  it("carries everything over past the budget's soft stop", async () => {
    const stop: BudgetStatus = { ...OK_BUDGET, level: "soft_stop" };
    const result = await plan(input({ budget: stop }), setup().deps);
    expect(result.modules).toEqual([]);
    expect(result.carriedOver).toHaveLength(3);
    expect(result.carriedOver[0]).toMatchObject({ awaiting: "budget", carryOver: true });
  });

  it("parks the dependants of a module carried over", async () => {
    const r = roster("repos:\n  - repo: o/merged\n    packs: [java17]\n");
    const reports = {
      "o/merged": fakeReport("o/merged", [
        { id: "a" },
        { id: "b", dependsOn: ["a"] },
        { id: "c", dependsOn: ["b"] },
      ]),
    };
    const result = await plan(input({ roster: r, reports, maxModulesPerNight: 0 }), setup().deps);
    expect(result.carriedOver.map((o) => [o.module, o.reason])).toEqual([
      ["a", "night_limit"],
      ["b", "dependency a parked"],
      ["c", "dependency b parked"],
    ]);
  });

  it("plans the modules of a cycle that is left, the later link not waited for", async () => {
    const r = roster("repos:\n  - repo: o/merged\n    packs: [java17]\n");
    const reports = {
      "o/merged": fakeReport("o/merged", [
        { id: "a", dependsOn: ["b"] },
        { id: "b", dependsOn: ["a"] },
      ]),
    };
    const { deps, events } = setup();
    const result = await plan(input({ roster: r, reports }), deps);
    expect(result.modules.map((m) => m.module).sort(compareCodeUnits)).toEqual(["a", "b"]);
    expect(result.modules.flatMap((m) => m.dependsOn)).toHaveLength(1);
    expect(events.filter((e) => e.kind === "dispatcher.cycle_link_dropped")).toHaveLength(1);
  });

  it("reads the last epoch's carry-over file by default", async () => {
    vi.stubEnv("SUNSET_HOME", scratchDir("dispatcher-carry"));
    saveCarryOver("2026-09-21", [outcome("o/parked", "c")]);
    const { deps, events } = setup();
    const result = await plan(input({ carryOver: undefined as never }), deps);
    expect(result.modules[0]).toMatchObject({ module: "c" });
    expect(events.find((e) => e.kind === "dispatcher.carry_over_read")?.data).toMatchObject({
      from: "2026-09-21",
      modules: 1,
    });
    const none = setup();
    const { carryOver: _drop, ...rest } = input();
    vi.stubEnv("SUNSET_HOME", scratchDir("dispatcher-empty"));
    const empty = await plan(rest, none.deps);
    expect(empty.carriedOver).toEqual([]);
  });

  it("drops a carried module that is not on the roster", async () => {
    const { deps, events } = setup();
    await plan(input({ carryOver: [outcome("o/gone", "z")] }), deps);
    expect(events.some((e) => e.kind === "dispatcher.dropped")).toBe(true);
  });
});

describe("retiring modules", () => {
  it("retires a module carried MAX_CARRY_NIGHTS times, keeps it out and lists it for the Clerk", async () => {
    const stuck = outcome("o/parked", "c", {
      state: "refused",
      reason: "test_count_dropped",
      nightsCarried: MAX_CARRY_NIGHTS,
    });
    const fresh = outcome("o/refused", "b", { nightsCarried: MAX_CARRY_NIGHTS - 1 });
    const dir = scratchDir("retire");
    const runsRoot = join(dir, "runs");
    const { deps, events } = setup({
      emit: (e) => {
        events.push(e);
        appendEvent(join(runsRoot, EPOCH), e);
      },
    });
    const result = await plan(input({ carryOver: [stuck, fresh] }), deps);
    expect(result.modules.map((m) => m.module)).toEqual(["b", "a"]);
    expect(result.retired).toEqual([{ ...stuck, carryOver: false, retired: true }]);
    expect(events.find((e) => e.kind === "dispatcher.retired")?.data).toEqual({
      state: "refused",
      reason: "test_count_dropped",
      nights: MAX_CARRY_NIGHTS,
    });
    const facts = collectFacts(EPOCH, {
      runsRoot,
      budgetDir: join(dir, "budget"),
      eolFile: join(dir, "eol.json"),
    });
    expect(facts.needsPerson[0]?.reason.value).toMatch(/^retired after 3 nights/);
    expect(facts.needsPerson[0]?.module.value).toBe("c");

    // Saved with the carried modules, it is not planned again on the next night.
    vi.stubEnv("SUNSET_HOME", dir);
    saveCarryOver(EPOCH, [...result.carriedOver, ...result.retired]);
    const next = await plan(
      input({ epoch: "2026-09-23", carryOver: loadCarryOver(EPOCH) }),
      setup().deps,
    );
    expect(next.modules.map((m) => m.module)).not.toContain("c");
    expect(next.retired).toHaveLength(1);
    expect(next.retired[0]?.module).toBe("c");
  });

  it("does not retire a module whose approval is not decided, and parks its dependant by dependency", async () => {
    const r = roster("repos:\n  - repo: o/merged\n    packs: [java17]\n");
    const reports = {
      "o/merged": fakeReport("o/merged", [{ id: "a" }, { id: "b", dependsOn: ["a"] }]),
    };
    const waiting = outcome("o/merged", "a", {
      awaiting: "approval",
      patchHash: "p",
      nightsCarried: MAX_CARRY_NIGHTS,
    });
    const result = await plan(input({ roster: r, reports, carryOver: [waiting] }), setup().deps);
    expect(result.retired).toEqual([]);
    expect(result.carriedOver.map((o) => [o.module, o.reason])).toEqual([
      ["a", "x"],
      ["b", "dependency a parked"],
    ]);
    const gate = dependencyGate(
      {
        repo: "o/a",
        module: "b",
        dependsOn: ["a"],
        carried: outcome("o/a", "b", { nightsCarried: 1 }),
      },
      new Map(),
    );
    expect(gate).toMatchObject({ run: false, outcome: { nightsCarried: 2 } });
  });
});

describe("carry-over files", () => {
  it("writes only carried modules and reads them back", () => {
    const dir = scratchDir("carry");
    vi.stubEnv("SUNSET_HOME", dir);
    const keep = outcome("o/a", "m", { awaiting: "budget", patchHash: "p" });
    const file = saveCarryOver("2026-09-21", [keep, outcome("o/a", "n", { carryOver: false })]);
    expect(file).toBe(join(dir, "state", "carry-over", "2026-09-21.json"));
    expect(loadCarryOver("2026-09-21")).toEqual([keep]);
    expect(loadCarryOver("2026-01-01")).toEqual([]);
    expect(previousCarryEpoch("2026-09-22")).toBe("2026-09-21");
    expect(previousCarryEpoch("2026-09-21")).toBeUndefined();
  });

  it("reads a damaged file as empty, and ignores rows that are not outcomes", async () => {
    const dir = scratchDir("carry-bad");
    vi.stubEnv("SUNSET_HOME", dir);
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(join(dir, "state", "carry-over"), { recursive: true });
    writeFileSync(join(dir, "state", "carry-over", "2026-09-20.json"), "{not json");
    expect(loadCarryOver("2026-09-20")).toEqual([]);
    writeFileSync(
      join(dir, "state", "carry-over", "2026-09-19.json"),
      JSON.stringify({ outcomes: [1, { repo: "a" }, outcome("o/a", "m")] }),
    );
    expect(loadCarryOver("2026-09-19")).toHaveLength(1);
    writeFileSync(join(dir, "state", "carry-over", "2026-09-18.json"), JSON.stringify({}));
    expect(loadCarryOver("2026-09-18")).toEqual([]);
  });
});

describe("breakCycles", () => {
  it("drops only links to a later module of the same cycle", () => {
    const modules = [
      { repo: "o/a", module: "x", dependsOn: ["z"] },
      { repo: "o/a", module: "y", dependsOn: ["x"] },
      { repo: "o/a", module: "z", dependsOn: ["y", "x"] },
      { repo: "o/a", module: "w", dependsOn: ["z", "gone"] },
      { repo: "o/b", module: "x", dependsOn: ["y"] },
    ];
    const { modules: out, dropped } = breakCycles(modules);
    expect(dropped).toEqual([{ repo: "o/a", module: "x", dependency: "z" }]);
    expect(out.map((m) => m.dependsOn)).toEqual([[], ["x"], ["y", "x"], ["z", "gone"], ["y"]]);
    // Unchanged modules are passed on as they are.
    expect(out[1]).toBe(modules[1]);
    // A module that really failed still parks a dependant through the links that stay.
    const ended = new Map([["x", "refused" as const]]);
    const y = { repo: "o/a", module: "y", dependsOn: out[1]?.dependsOn ?? [] };
    expect(dependencyGate(y, ended)).toMatchObject({ run: false });
  });
});

describe("dependencyGate", () => {
  const m = { repo: "o/a", module: "b", dependsOn: ["z", "a"] };
  it("lets a module start when its dependencies merged or had nothing to migrate", () => {
    const ended = new Map<string, ModuleEnd>([
      ["a", "merged"],
      ["z", "skipped"],
    ]);
    expect(dependencyGate(m, ended)).toEqual({ run: true });
  });

  it.each(["refused", "parked"] as const)("parks the dependant of a %s module", (state) => {
    const gate = dependencyGate(m, new Map<string, ModuleEnd>([["a", state]]));
    expect(gate).toMatchObject({
      run: false,
      outcome: { state: "parked", reason: `dependency a ${state}`, carryOver: true },
    });
  });

  it("waits for a dependency that has not ended", () => {
    const gate = dependencyGate(m, new Map());
    expect(gate).toMatchObject({ run: false, outcome: { reason: "dependency a waiting" } });
  });
});

describe("a night over three fixture repositories", () => {
  it("ends one merged, one refused and one parked, and a throwing agent stops no other repository", async () => {
    const { deps: pd } = fakeDeps();
    const { deps: dispatch } = setup();
    const night = await plan(input(), dispatch);
    const modules = night.modules;
    expect(modules.map((m) => m.repo)).toEqual(["o/merged", "o/refused", "o/parked"]);

    const ended = new Map<string, Map<string, ModuleEnd>>();
    const results: ModuleOutcome[] = [];
    for (const m of modules) {
      const behaviour = {
        ...pd,
        gatekeep: async () =>
          m.repo === "o/refused"
            ? refusedReport([{ reason: "test_count_dropped", evidence: "3 fewer" }])
            : mergedReport(),
        budget: {
          status: () => ({
            ...OK_BUDGET,
            level: m.repo === "o/parked" ? ("soft_stop" as const) : ("ok" as const),
          }),
        },
      };
      const gate = dependencyGate(m, ended.get(m.repo) ?? new Map());
      expect(gate.run).toBe(true);
      const result = await runModule(moduleInput(m.repo, m.module), behaviour);
      results.push(result);
      ended.set(m.repo, new Map([[m.module, result.state]]));
    }
    expect(results.map((r) => r.state)).toEqual(["merged", "refused", "parked"]);
    expect(results[2]).toMatchObject({ awaiting: "budget", carryOver: true });

    const dir = scratchDir("night");
    vi.stubEnv("SUNSET_HOME", dir);
    saveCarryOver(EPOCH, results);
    // Parked and refused modules are both carried over.
    expect(loadCarryOver(EPOCH).map((o) => o.module)).toEqual(["b", "c"]);

    // A dependency that was refused parks its dependant.
    const dependant = { repo: "o/refused", module: "d", dependsOn: ["b"] };
    expect(dependencyGate(dependant, ended.get("o/refused") ?? new Map())).toMatchObject({
      run: false,
      outcome: { reason: "dependency b refused", carryOver: true },
    });

    // An agent that throws parks its module; the next repository still runs.
    const boom = { ...pd, codemod: async () => Promise.reject(new Error("maven died")) };
    const first = await runModule(moduleInput("o/merged", "a"), boom);
    const second = await runModule(moduleInput("o/refused", "b"), pd);
    expect(first).toMatchObject({ state: "parked", reason: "error: maven died" });
    expect(second.state).toBe("merged");
  });
});

describe("done ledger", () => {
  const one = (packs: string) => roster(`repos:\n  - repo: o/x\n    packs: [${packs}]\n`);
  const modules = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));
  const run = (env: Record<string, string>, extra: Partial<DispatchInput>, deps = setup()) =>
    plan(
      input({
        roster: one("java17"),
        reports: { "o/x": fakeReport("o/x", modules(1)) },
        ...extra,
      }),
      { ...deps.deps, env },
    );

  it("leaves a merged module out on the next night and starts its dependant", async () => {
    const env = { SUNSET_HOME: scratchDir("done") };
    const reports = {
      "o/x": fakeReport("o/x", [{ id: "lib" }, { id: "app", dependsOn: ["lib"] }]),
    };
    recordDone(
      { repo: "o/x", module: "lib", pack: "java17", state: "merged", epoch: "2026-09-21" },
      env,
    );
    const s = setup();
    const result = await run(env, { reports, epoch: "2026-09-22", carryOver: [] }, s);
    expect(result.modules.map((m) => m.module)).toEqual(["app"]);
    expect(result.carriedOver).toEqual([]);
    expect(result.done).toEqual([{ repo: "o/x", module: "lib", state: "merged" }]);
    expect(s.events.filter((e) => e.kind === "dispatcher.done").map((e) => e.module)).toEqual([
      "lib",
    ]);
  });

  it("gives every module a turn over enough nights under the night limit", async () => {
    const env = { SUNSET_HOME: scratchDir("done") };
    const reports = { "o/x": fakeReport("o/x", modules(5)) };
    const seen: string[] = [];
    for (let night = 1; night <= 3; night++) {
      const epoch = `2026-09-0${night}`;
      const result = await run(env, { reports, epoch, maxModulesPerNight: 2, carryOver: [] });
      expect(result.modules.length).toBeLessThanOrEqual(2);
      for (const m of result.modules) {
        seen.push(m.module);
        const entry = doneEntryOf(epoch, "java17", {
          ...outcome("o/x", m.module),
          state: "merged",
          carryOver: false,
        });
        if (entry !== undefined) recordDone(entry, env);
      }
    }
    expect(seen).toEqual(["m0", "m1", "m2", "m3", "m4"]);
  });

  it("plans again an old skipped entry without the marker, never a merged one", async () => {
    const env = { SUNSET_HOME: scratchDir("done") };
    const reports = { "o/x": fakeReport("o/x", [{ id: "lib" }, { id: "app" }]) };
    // Written before the patch was measured against the base commit: no marker.
    recordDone(
      { repo: "o/x", module: "app", pack: "java17", state: "skipped", epoch: "2026-12-21" },
      env,
    );
    recordDone(
      { repo: "o/x", module: "lib", pack: "java17", state: "merged", epoch: "2026-12-21" },
      env,
    );
    const s = setup();
    const result = await run(env, { reports, epoch: "2026-12-22", carryOver: [] }, s);
    expect(result.modules.map((m) => m.module)).toEqual(["app"]);
    expect(result.done).toEqual([{ repo: "o/x", module: "lib", state: "merged" }]);
    expect(
      s.events.filter((e) => e.kind === "dispatcher.done_remeasured").map((e) => e.module),
    ).toEqual(["app"]);
  });

  it("keeps a skipped module with the marker out of the plan", async () => {
    const env = { SUNSET_HOME: scratchDir("done") };
    const entry = doneEntryOf("2026-12-22", "java17", {
      ...outcome("o/x", "m0"),
      state: "skipped",
      reason: "unchanged: the patch is empty",
      carryOver: false,
    });
    expect(entry?.measuredAgainst).toBe("base");
    if (entry !== undefined) recordDone(entry, env);
    const result = await run(env, { epoch: "2026-12-23", carryOver: [] });
    expect(result.modules.map((m) => m.module)).toEqual([]);
    expect(result.done).toEqual([{ repo: "o/x", module: "m0", state: "skipped" }]);
  });

  it("plans a module done for one pack under another pack", async () => {
    const env = { SUNSET_HOME: scratchDir("done") };
    recordDone(
      { repo: "o/x", module: "m0", pack: "java17", state: "merged", epoch: "2026-09-21" },
      env,
    );
    const result = await run(env, { roster: one("junit5"), epoch: "2026-09-22", carryOver: [] });
    expect(result.modules.map((m) => m.module)).toEqual(["m0"]);
    expect(result.done).toEqual([]);
  });

  it("keeps a repeated entry once and takes only merged or skipped outcomes", () => {
    const env = { SUNSET_HOME: scratchDir("done") };
    const merged = { ...outcome("o/x", "m0"), state: "merged" as const, pullRequest: 7 };
    const entry = doneEntryOf("2026-09-21", "java17", merged);
    expect(entry).toMatchObject({ state: "merged", pullRequest: 7, pack: "java17" });
    if (entry === undefined) throw new Error("no entry");
    recordDone(entry, env);
    recordDone(entry, env);
    expect(loadDone("o/x", env)).toHaveLength(1);
    expect(doneEntryOf("e", "p", outcome("o/x", "m0"))).toBeUndefined();
  });
});
