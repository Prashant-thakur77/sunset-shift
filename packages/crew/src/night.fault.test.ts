import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { CrewEvent } from "@sunset-shift/core";
import { resetToolJournalDefaultsForTests, scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadCarryOver } from "./agents/dispatcher.js";
import type { MigratorResult } from "./agents/migrator.js";
import { type NightResult, runNight } from "./night.js";
import { EPOCH, type FixtureOptions, nightFixture } from "./test-support/night.js";
import { needsMigrator } from "./test-support/pipeline.js";

beforeEach(() => resetToolJournalDefaultsForTests());
afterEach(() => resetToolJournalDefaultsForTests());

const FAULTY = ["o/f1", "o/f2", "o/f3"] as const;

const diskFull = async (): Promise<void> => {
  throw new Error("disk full");
};

/** One process of the night; the tool journal defaults are reset as a new process has them. */
async function night(
  f: FixtureOptions,
  migrate?: (repo: string) => MigratorResult,
): Promise<NightResult> {
  resetToolJournalDefaultsForTests();
  const { options, deps } = nightFixture(f);
  if (migrate === undefined) return runNight(options, deps);
  const base = deps.pipeline;
  return runNight(options, {
    ...deps,
    pipeline: (durable) => {
      const p = base(durable);
      return {
        ...p,
        codemod: async (input) => {
          if (input.repo.startsWith("o/m")) return needsMigrator();
          if (p.codemod === undefined) throw new Error("no codemod");
          return p.codemod(input);
        },
        migrate: async (input) => migrate(input.repo),
      };
    },
  });
}

const outcomeFiles = (home: string): string[] => {
  const dir = join(home, "runs", EPOCH, "outcomes");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};

describe("machine faults in a row", () => {
  it("stops with code 75 after three faults over three modules and leaves them runnable", async () => {
    const home = scratchDir("night-fault");
    const events: CrewEvent[] = [];
    let clerked = 0;
    const clerk = async () => {
      clerked += 1;
    };
    const first = await night({ home, repos: FAULTY, events, onModule: diskFull, clerk });
    expect(first).toMatchObject({ status: "restart", exitCode: 75 });
    if (first.status !== "restart") throw new Error("no restart");
    expect(first.fault).toMatchObject({ count: 3, message: "error: disk full", stop: 1 });
    expect([...first.fault.modules].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))).toEqual([
      "o/f1/core",
      "o/f2/core",
      "o/f3/core",
    ]);
    const kinds = events.map((e) => e.kind);
    expect(kinds).toContain("controller.fault_stop");
    expect(kinds).not.toContain("controller.night_ended");
    expect(kinds.filter((k) => k === "controller.fault_counted")).toHaveLength(3);
    expect(clerked).toBe(0);
    // Not ended, not written: the next process runs all three.
    expect(outcomeFiles(home)).toEqual([]);
    expect(loadCarryOver(EPOCH, { SUNSET_HOME: home })).toEqual([]);

    const again = await night({ home, repos: FAULTY, clerk });
    expect(again).toMatchObject({ status: "finished", reason: "no_work" });
    if (again.status !== "finished") throw new Error("not finished");
    expect(again.counts).toMatchObject({ merged: 3, parked: 0 });
    expect(clerked).toBe(1);
  }, 60_000);

  it("does not stop for two faults, one normal end and two faults", async () => {
    const home = scratchDir("night-fault");
    const events: CrewEvent[] = [];
    let call = 0;
    const result = await night({
      home,
      repos: ["o/f1", "o/f2", "o/f3", "o/f4", "o/ok"],
      events,
      onModule: async () => {
        call += 1;
        if (call !== 3) throw new Error("disk full");
      },
    });
    expect(result).toMatchObject({ status: "finished", reason: "no_work" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts).toMatchObject({ merged: 1, parked: 4 });
    expect(events.map((e) => e.kind)).not.toContain("controller.fault_stop");
    // The held faults are written when the row breaks and when the night ends.
    expect(outcomeFiles(home)).toHaveLength(5);
    expect(result.outcomes.filter((o) => o.machineFault === true)).toHaveLength(4);
  }, 60_000);

  it("ends the night with fault at the third stop with the same first line", async () => {
    const home = scratchDir("night-fault");
    const events: CrewEvent[] = [];
    let clerked = 0;
    const f: FixtureOptions = {
      home,
      repos: [...FAULTY, "o/merged"],
      events,
      onModule: async (repo) => {
        if (repo !== "o/merged") throw new Error("disk full\nat line 2");
      },
      clerk: async () => {
        clerked += 1;
      },
    };
    expect(await night(f)).toMatchObject({ status: "restart", fault: { stop: 1 } });
    expect(await night(f)).toMatchObject({ status: "restart", fault: { stop: 2 } });
    const last = await night(f);
    expect(last).toMatchObject({ status: "finished", reason: "fault" });
    if (last.status !== "finished") throw new Error("not finished");
    expect(clerked).toBe(1);
    const ended = events.find((e) => e.kind === "controller.night_ended");
    expect(ended?.data).toMatchObject({ reason: "fault", fault: "error: disk full" });
    expect(events.filter((e) => e.kind === "controller.fault_ended")).toHaveLength(1);
    const carried = loadCarryOver(EPOCH, { SUNSET_HOME: home });
    for (const repo of FAULTY) {
      expect(carried.find((o) => o.repo === repo)).toMatchObject({ carryOver: true });
    }
    // Everything not merged is carried over; what never started says why.
    for (const o of carried) expect(o.carryOver).toBe(true);
    for (const o of carried.filter((c) => c.reason.startsWith("not started"))) {
      expect(o.reason).toBe("not started: fault");
    }
    expect(last.counts.merged + carried.length).toBe(4);
  }, 120_000);

  it("never counts a refused patch, a cost cap or a failed capture", async () => {
    const home = scratchDir("night-fault");
    const events: CrewEvent[] = [];
    const result = await night(
      { home, repos: ["o/refused", "o/parked", "o/mcap"], events, nightly: { maxFaultsInRow: 1 } },
      () => ({
        state: "parked",
        reason: "attempt_limit: 3 of 3 attempts made",
        attempts: 3,
        environmentRetries: 0,
      }),
    );
    expect(result).toMatchObject({ status: "finished", reason: "no_work" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts).toMatchObject({ refused: 1, parked: 2 });
    const kinds = events.map((e) => e.kind);
    expect(kinds).not.toContain("controller.fault_counted");
    expect(kinds).not.toContain("controller.fault_stop");
  }, 60_000);

  it("counts a worker that failed before a session started", async () => {
    const home = scratchDir("night-fault");
    const result = await night(
      { home, repos: ["o/mworker"], nightly: { maxFaultsInRow: 1 } },
      () => ({
        state: "parked",
        reason:
          "environment: 2 environment retries, more than 1; the worker failed before a session: worker error: spawn tirion ENOENT",
        attempts: 0,
        environmentRetries: 2,
        machineFault: true,
      }),
    );
    expect(result).toMatchObject({
      status: "restart",
      exitCode: 75,
      fault: {
        count: 1,
        cause:
          "environment: <id> environment retries, more than <id>; the worker failed before a session: worker error: spawn tirion ENOENT",
      },
    });
  }, 60_000);

  it("does not stop for three faults in a row with three causes of their own", async () => {
    const home = scratchDir("night-fault");
    const events: CrewEvent[] = [];
    const causes: Record<string, string> = {
      "o/f1": "git checkout failed",
      "o/f2": "the forge answered 403 forbidden",
      "o/f3": "parser error in pom.xml",
    };
    const result = await night({
      home,
      repos: FAULTY,
      events,
      onModule: async (repo) => {
        throw new Error(causes[repo] ?? "unknown");
      },
    });
    expect(result).toMatchObject({ status: "finished", reason: "no_work" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts).toMatchObject({ parked: 3 });
    expect(result.outcomes.filter((o) => o.machineFault === true)).toHaveLength(3);
    expect(events.map((e) => e.kind)).not.toContain("controller.fault_stop");
    const counted = events.filter((e) => e.kind === "controller.fault_counted");
    expect(counted.map((e) => e.data?.count)).toEqual([1, 1, 1]);
    expect(outcomeFiles(home)).toHaveLength(3);
  }, 60_000);

  it("stops for one cause that differs only in repository and session id", async () => {
    const home = scratchDir("night-fault");
    const events: CrewEvent[] = [];
    let n = 0;
    const result = await night({
      home,
      repos: FAULTY,
      events,
      onModule: async (repo) => {
        n += 1;
        const name = repo.split("/")[1] ?? repo;
        throw new Error(`store key refused for ${name} in session ses-${n}c0ffee`);
      },
    });
    expect(result).toMatchObject({
      status: "restart",
      fault: {
        count: 3,
        message: "error: store key refused for f1 in session ses-1c0ffee",
        cause: "error: store key refused for <repo> in session <id>",
        stop: 1,
      },
    });
    const stop = events.find((e) => e.kind === "controller.fault_stop");
    expect(stop?.data).toMatchObject({
      cause: "error: store key refused for <repo> in session <id>",
    });
  }, 60_000);

  it("starts fresh modules before the ones a fault stop put back", async () => {
    const home = scratchDir("night-fault");
    const repos = [...FAULTY, "o/fresh"];
    const first = await night({ home, repos, onModule: diskFull });
    expect(first).toMatchObject({ status: "restart" });
    const order: string[] = [];
    const again = await night({
      home,
      repos,
      onModule: async (repo) => {
        order.push(repo);
      },
    });
    expect(again).toMatchObject({ status: "finished", reason: "no_work" });
    expect(order).toEqual(["o/fresh", "o/f1", "o/f2", "o/f3"]);
  }, 60_000);

  it("records and puts back a module that faults after the limit while others finish", async () => {
    const home = scratchDir("night-fault");
    const events: CrewEvent[] = [];
    const repos = ["o/f1", "o/f2", "o/fresh"];
    let f2Started: () => void = () => undefined;
    const f2Running = new Promise<void>((resolve) => {
      f2Started = resolve;
    });
    let f1Faulted: () => void = () => undefined;
    const f1Done = new Promise<void>((resolve) => {
      f1Faulted = resolve;
    });
    const first = await night({
      home,
      repos,
      events,
      nightly: { maxFaultsInRow: 1, parallelModules: 2 },
      onModule: async (repo) => {
        if (repo === "o/f1") {
          // Faults only once o/f2 runs beside it, so the limit is reached with o/f2 still running.
          await f2Running;
          f1Faulted();
          throw new Error("disk full");
        }
        if (repo === "o/f2") {
          f2Started();
          await f1Done;
          await new Promise((resolve) => setTimeout(resolve, 100));
          throw new Error("disk full");
        }
      },
    });
    expect(first).toMatchObject({ status: "restart", exitCode: 75 });
    if (first.status !== "restart") throw new Error("no restart");
    const sorted = (xs: readonly string[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(first.fault.count).toBe(2);
    expect(sorted(first.fault.modules)).toEqual(["o/f1/core", "o/f2/core"]);
    const stop = events.find((e) => e.kind === "controller.fault_stop");
    expect(stop?.data).toMatchObject({ count: 2 });
    const recorded = stop?.data?.modules;
    expect(Array.isArray(recorded) ? sorted(recorded.map(String)) : recorded).toEqual([
      "o/f1/core",
      "o/f2/core",
    ]);
    expect(outcomeFiles(home)).toEqual([]);

    const order: string[] = [];
    const again = await night({
      home,
      repos,
      nightly: { parallelModules: 1 },
      onModule: async (repo) => {
        order.push(repo);
      },
    });
    expect(again).toMatchObject({ status: "finished", reason: "no_work" });
    expect(order).toEqual(["o/fresh", "o/f1", "o/f2"]);
  }, 60_000);
});
