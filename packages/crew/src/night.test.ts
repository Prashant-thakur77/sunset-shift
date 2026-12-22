import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CrewEvent, openDurable } from "@sunset-shift/core";
import { resetToolJournalDefaultsForTests, scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carryOverFile, doneFile, loadCarryOver, loadDone, plan } from "./agents/dispatcher.js";
import { runNight } from "./night.js";
import { EPOCH, nightFixture, OK_BUDGET, REPOS } from "./test-support/night.js";

beforeEach(() => resetToolJournalDefaultsForTests());
afterEach(() => {
  vi.useRealTimers();
  resetToolJournalDefaultsForTests();
});

const finished = <T extends { status: string }>(r: T) => {
  if (r.status !== "finished") throw new Error("night did not finish");
  return r as Extract<T, { status: "finished" }>;
};

describe("runNight", () => {
  it("ends three fixture repositories as merged, refused and parked", async () => {
    const home = scratchDir("night");
    const events: CrewEvent[] = [];
    let clerked = "";
    const { options, deps } = nightFixture({
      home,
      events,
      clerk: async (epoch) => {
        clerked = epoch;
      },
    });
    const result = finished(await runNight(options, deps));
    expect(result.reason).toBe("no_work");
    expect(result.counts).toMatchObject({
      merged: 1,
      refused: 1,
      parked: 1,
      stopped: 0,
      notStarted: 0,
    });
    expect(clerked).toBe(EPOCH);
    expect(result.carryOverPath).toBe(carryOverFile(EPOCH, options.env));
    // The refused and the parked module are carried over.
    expect(
      loadCarryOver(EPOCH, options.env)
        .map((o) => o.repo)
        .sort(),
    ).toEqual(["o/parked", "o/refused"]);
    const kinds = events.map((e) => e.kind);
    expect(kinds).toContain("controller.night_ended");
    expect(kinds.filter((k) => k === "controller.submitted")).toHaveLength(3);
    // A second night in the same epoch reads the ended modules back and runs nothing.
    resetToolJournalDefaultsForTests();
    const calls: string[] = [];
    const again = nightFixture({ home, onModule: async (r) => void calls.push(r) });
    const second = finished(await runNight(again.options, again.deps));
    expect(calls).toEqual([]);
    expect(second.counts).toMatchObject({ merged: 1, refused: 1, parked: 1 });
  }, 60_000);

  it("records a merged module in the done ledger again after a restart", async () => {
    const home = scratchDir("night done");
    const first = nightFixture({ home });
    finished(await runNight(first.options, first.deps));
    const before = loadDone("o/merged", first.options.env);
    expect(before).toMatchObject([
      { module: "core", state: "merged", pack: "java17", epoch: EPOCH },
    ]);
    // The process died between the merge and the ledger write: the ledger is gone, the outcome stays.
    writeFileSync(doneFile("o/merged", first.options.env), '{"version":1,"entries":[]}');
    expect(loadDone("o/merged", first.options.env)).toEqual([]);
    resetToolJournalDefaultsForTests();
    const again = nightFixture({ home });
    finished(await runNight(again.options, again.deps));
    expect(loadDone("o/merged", again.options.env)).toEqual(before);
  }, 60_000);

  it("returns held when another live process holds the epoch", async () => {
    const home = scratchDir("night held");
    const { acquireEpochLease, leaseFile, sunsetHome } = await import("@sunset-shift/core");
    const { options, deps } = nightFixture({ home });
    // A lease taken by this process is live, so the controller (in this process) is refused.
    acquireEpochLease(leaseFile(sunsetHome(options.env)), EPOCH);
    const result = await runNight(options, deps);
    expect(result).toMatchObject({ status: "held", epoch: EPOCH });
  });

  it("parks a module whose dependency was refused, and runs the others", async () => {
    const home = scratchDir("night deps");
    const { options, deps } = nightFixture({
      home,
      repos: ["o/refused"],
      extraModules: {
        "o/refused": [{ id: "core" }, { id: "app", dependsOn: ["core"] }],
      },
    });
    const result = finished(await runNight(options, deps));
    const app = result.outcomes.find((o) => o.module === "app");
    expect(app).toMatchObject({
      state: "parked",
      reason: "dependency core refused",
      carryOver: true,
    });
  }, 60_000);

  it("runs a dependant after its dependency merged", async () => {
    const home = scratchDir("night deps ok");
    const order: string[] = [];
    const { options, deps } = nightFixture({
      home,
      repos: ["o/merged"],
      extraModules: { "o/merged": [{ id: "core" }, { id: "app", dependsOn: ["core"] }] },
    });
    const wrapped = {
      ...deps,
      moduleInput: (m: Parameters<typeof deps.moduleInput>[0]) => {
        order.push(m.module);
        return deps.moduleInput(m);
      },
    };
    const result = finished(await runNight(options, wrapped));
    expect(order).toEqual(["core", "app"]);
    expect(result.counts.merged).toBe(2);
  }, 60_000);

  it("parks modules of a dependency cycle instead of waiting for ever", async () => {
    const home = scratchDir("night cycle");
    const { options, deps } = nightFixture({
      home,
      repos: ["o/merged"],
      extraModules: {
        "o/merged": [
          { id: "a", dependsOn: ["b"] },
          { id: "b", dependsOn: ["a"] },
        ],
      },
    });
    const result = finished(await runNight(options, deps));
    expect(result.counts.parked).toBe(2);
    expect(result.outcomes[0]?.reason).toMatch(/^dependency [ab] waiting$/);
  }, 60_000);

  it("keeps one repository's failure from stopping another", async () => {
    const home = scratchDir("night fail");
    const { options, deps } = nightFixture({ home });
    const result = finished(
      await runNight(options, {
        ...deps,
        moduleInput: (m) => {
          if (m.repo === "o/merged") throw new Error("no worktree\nsecond line");
          return deps.moduleInput(m);
        },
      }),
    );
    expect(result.counts).toMatchObject({ parked: 2, refused: 1, merged: 0 });
    expect(result.outcomes.find((o) => o.repo === "o/merged")?.reason).toBe("error: no worktree");
  }, 60_000);

  it("ends with reason error after writing the carry-over when the controller fails", async () => {
    const home = scratchDir("night error");
    const events: CrewEvent[] = [];
    const { options, deps } = nightFixture({ home, events });
    let calls = 0;
    const result = finished(
      await runNight(options, {
        ...deps,
        budget: {
          status: () => {
            calls += 1;
            if (calls > 3) throw new Error("ledger gone");
            return OK_BUDGET;
          },
        },
      }),
    );
    expect(result.reason).toBe("error");
    expect(result.carryOverPath).toBeDefined();
    expect(events.some((e) => e.kind === "controller.failed")).toBe(true);
  }, 60_000);

  it("ends with reason error and no carry-over when the stores cannot open", async () => {
    const home = scratchDir("night stores");
    const { options, deps } = nightFixture({ home });
    const result = finished(
      await runNight(options, {
        ...deps,
        openDurable: async () => {
          throw new Error("disk full");
        },
      }),
    );
    expect(result).toMatchObject({ reason: "error", carryOverPath: undefined });
  });

  it("reports a failed Clerk and a failed lease without ending the night in a throw", async () => {
    const home = scratchDir("night clerk");
    const events: CrewEvent[] = [];
    const { options, deps } = nightFixture({
      home,
      events,
      clerk: async () => {
        throw new Error("smtp down");
      },
    });
    const result = finished(await runNight(options, deps));
    expect(result.reason).toBe("no_work");
    expect(events.some((e) => e.kind === "controller.failed" && e.data?.step === "clerk")).toBe(
      true,
    );
  }, 60_000);

  it("says once whether builds run in the file sandbox", async () => {
    const home = scratchDir("night sandbox");
    const events: CrewEvent[] = [];
    const { options, deps } = nightFixture({ home, events });
    finished(
      await runNight(options, {
        ...deps,
        sandbox: async () => ({ active: false, reason: "bwrap is not installed" }),
      }),
    );
    const said = events.filter((e) => e.kind === "build_sandbox");
    expect(said.map((e) => e.data)).toEqual([{ active: false, reason: "bwrap is not installed" }]);
    const plain = readFileSync(join(home, "runs", EPOCH, "night-shift.log"), "utf8");
    expect(plain).toContain("builds run without a file sandbox: bwrap is not installed");
  }, 60_000);

  it("ends before any work when SUNSET_REQUIRE_SANDBOX=1 and the sandbox is missing", async () => {
    const home = scratchDir("night sandbox required");
    const events: CrewEvent[] = [];
    const { options, deps } = nightFixture({ home, events });
    const result = finished(
      await runNight(
        { ...options, env: { SUNSET_HOME: home, SUNSET_REQUIRE_SANDBOX: "1" } },
        {
          ...deps,
          sandbox: async () => {
            throw new Error("probe crashed");
          },
        },
      ),
    );
    expect(result.reason).toBe("error");
    expect(result.outcomes).toEqual([]);
    expect(events.find((e) => e.kind === "build_sandbox")?.data).toEqual({
      active: false,
      reason: "probe crashed",
    });
    expect(events.some((e) => e.kind === "controller.planned")).toBe(false);
    expect(
      events.find((e) => e.kind === "controller.failed")?.data?.message as string | undefined,
    ).toContain("SUNSET_REQUIRE_SANDBOX");
  }, 60_000);

  it("goes on when the required sandbox is there", async () => {
    const home = scratchDir("night sandbox active");
    const events: CrewEvent[] = [];
    const { options, deps } = nightFixture({ home, events });
    const result = finished(
      await runNight(
        { ...options, env: { SUNSET_HOME: home, SUNSET_REQUIRE_SANDBOX: "1" } },
        { ...deps, sandbox: async () => ({ active: true, command: "/usr/bin/bwrap" }) },
      ),
    );
    expect(result.reason).toBe("no_work");
    expect(events.find((e) => e.kind === "build_sandbox")?.data).toEqual({ active: true });
  }, 60_000);

  it("filters repositories with options.repos", async () => {
    const home = scratchDir("night repos");
    const { options, deps } = nightFixture({ home });
    const result = finished(await runNight({ ...options, repos: ["o/merged"] }, deps));
    expect(result.outcomes.map((o) => o.repo)).toEqual(["o/merged"]);
  }, 60_000);
});

describe("the budget stop", () => {
  it("stops at the hard stop, carries the rest over, and the next epoch plans them first", async () => {
    const home = scratchDir("night budget");
    let spent = 0;
    const events: CrewEvent[] = [];
    const { options, deps } = nightFixture({
      home,
      events,
      budget: () => ({
        ...OK_BUDGET,
        level: spent >= 1 ? "hard_stop" : "ok",
      }),
      onModule: async () => {
        spent += 1;
      },
    });
    const result = finished(await runNight(options, deps));
    expect(result.reason).toBe("budget_stop");
    expect(result.counts.notStarted + result.counts.stopped).toBeGreaterThanOrEqual(1);
    const carried = loadCarryOver(EPOCH, options.env);
    const names = carried.map((o) => `${o.repo}`);
    expect(names.length).toBeGreaterThanOrEqual(2);
    // The next epoch's plan starts with them.
    const next = await plan(
      {
        epoch: "2026-09-23",
        roster: options.roster,
        reports: options.reports,
        budget: OK_BUDGET,
        maxModulesPerNight: 20,
      },
      {
        emit: () => undefined,
        lessons: { lessons: async () => [] },
        approvals: { state: async () => "none" },
        env: options.env ?? {},
      },
    );
    const first = next.modules[0];
    expect(first?.carried).toBeDefined();
    expect(carried.map((o) => o.repo)).toContain(first?.repo);
  }, 60_000);

  it("submits nothing new at the soft stop and ends with reason soft_stop", async () => {
    const home = scratchDir("night soft");
    let level: "ok" | "soft_stop" = "ok";
    const { options, deps } = nightFixture({
      home,
      budget: () => ({ ...OK_BUDGET, level }),
      onModule: async () => {
        level = "soft_stop";
      },
    });
    const result = finished(await runNight(options, deps));
    expect(result.reason).toBe("soft_stop");
    // The module that was running finished; the other two never started.
    expect(result.counts.notStarted).toBe(2);
    expect(result.outcomes).toHaveLength(1);
  }, 60_000);
});

describe("the end of the night", () => {
  it("stops at the end time on a fake clock", async () => {
    const home = scratchDir("night end");
    let at = Date.parse("2026-09-22T23:00:00Z");
    const { options, deps } = nightFixture({
      home,
      now: () => new Date(at),
      onModule: async () => {
        // The first module finishes after the window ended.
        at = Date.parse("2026-09-23T05:00:01Z");
      },
    });
    const result = finished(await runNight(options, deps));
    expect(result.reason).toBe("window_end");
    expect(result.counts.notStarted + result.counts.stopped).toBeGreaterThanOrEqual(2);
    const carried = loadCarryOver(EPOCH, options.env);
    expect(carried.length).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it("waits for the start time unless compressed, and still ends at the end time", async () => {
    const home = scratchDir("night start");
    let at = Date.parse("2026-09-22T21:00:00Z");
    let sleeps = 0;
    const { options, deps } = nightFixture({ home, now: () => new Date(at) });
    const started = finished(
      await runNight(
        { ...options, compressed: false },
        {
          ...deps,
          now: () => {
            // Each look at the clock moves it on, so the wait ends without real time passing.
            sleeps += 1;
            at += 30 * 60_000;
            return new Date(at);
          },
        },
      ),
    );
    expect(sleeps).toBeGreaterThan(3);
    expect(["no_work", "window_end"]).toContain(started.reason);
  }, 60_000);
});

describe("the heartbeat", () => {
  it("emits at the injected interval, with the modules in progress, and clears the timer", async () => {
    const home = scratchDir("night beat");
    const events: CrewEvent[] = [];
    const clear = vi.spyOn(globalThis, "clearInterval");
    const { options, deps } = nightFixture({
      home,
      events,
      onModule: async (repo) => {
        if (repo === "o/merged") await new Promise((done) => setTimeout(done, 400));
      },
    });
    const result = finished(await runNight(options, { ...deps, heartbeatMs: 50 }));
    const beats = events.filter((e) => e.kind === "controller.heartbeat");
    expect(beats.length).toBeGreaterThanOrEqual(3);
    expect(beats[0]?.data).toMatchObject({ spentUsd: 0 });
    const seen = beats.flatMap((e) => (e.data?.inProgress as { module: string }[]) ?? []);
    expect(seen.map((m) => m.module)).toContain("o/merged/core");
    expect(clear).toHaveBeenCalled();
    const count = events.filter((e) => e.kind === "controller.heartbeat").length;
    await new Promise((done) => setTimeout(done, 200));
    expect(events.filter((e) => e.kind === "controller.heartbeat")).toHaveLength(count);
    expect(result.reason).toBe("no_work");
    clear.mockRestore();
  }, 60_000);

  it("clears the timer when the night is held", async () => {
    const home = scratchDir("night beat held");
    const { acquireEpochLease, leaseFile, sunsetHome } = await import("@sunset-shift/core");
    const { options, deps } = nightFixture({ home });
    acquireEpochLease(leaseFile(sunsetHome(options.env)), EPOCH);
    const set = vi.spyOn(globalThis, "setInterval");
    await runNight(options, deps);
    expect(set).not.toHaveBeenCalled();
    set.mockRestore();
  });
});

void REPOS;
void openDurable;
void readFileSync;
void join;
