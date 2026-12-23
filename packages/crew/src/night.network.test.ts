import type { CrewEvent, NetworkLook } from "@sunset-shift/core";
import { networkWatch } from "@sunset-shift/core";
import { resetToolJournalDefaultsForTests, scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type NightDeps, type NightResult, runNight } from "./night.js";
import { type FixtureOptions, nightFixture } from "./test-support/night.js";

beforeEach(() => resetToolJournalDefaultsForTests());
afterEach(() => resetToolJournalDefaultsForTests());

const REPOS = ["o/f1", "o/f2", "o/f3"] as const;
const DOWN: NetworkLook = { up: false, unreachable: ["GitHub", "SonarQube Cloud"] };
const UP: NetworkLook = { up: true, unreachable: [] };

/** A watch that answers the looks in order, then the last answer for ever. */
function scripted(answers: readonly boolean[], onLook?: (n: number) => void) {
  let n = 0;
  const watch = {
    look: async (): Promise<NetworkLook> => {
      n += 1;
      onLook?.(n);
      const up = answers[Math.min(n, answers.length) - 1] ?? true;
      return up ? UP : DOWN;
    },
  };
  return { watch, looks: () => n };
}

async function night(f: FixtureOptions, extra: Partial<NightDeps>): Promise<NightResult> {
  resetToolJournalDefaultsForTests();
  const { options, deps } = nightFixture({ nightly: { parallelModules: 3 }, ...f });
  return runNight(options, { ...deps, networkLookMs: 20, ...extra });
}

/** Each module throws a machine fault on its first `times` runs. */
function faultsFirst(times = 1, together = REPOS.length) {
  const runs = new Map<string, number>();
  let arrived = 0;
  let release: () => void = () => {};
  const allStarted = new Promise<void>((resolve) => {
    release = resolve;
  });
  return async (repo: string): Promise<void> => {
    const n = (runs.get(repo) ?? 0) + 1;
    runs.set(repo, n);
    // The first run of each module waits until `together` modules have started; later runs do not.
    if (n === 1) {
      arrived += 1;
      if (arrived >= together) release();
      await allStarted;
    }
    if (n <= times) throw new Error("connect ECONNRESET");
  };
}

const kinds = (events: readonly CrewEvent[], kind: string) => events.filter((e) => e.kind === kind);

describe("a night waits for the network", () => {
  it("puts back three running modules while the network is gone, then ends them normally", async () => {
    const home = scratchDir("night-network");
    const events: CrewEvent[] = [];
    // The start looks once (up); the first fault looks (down); then two looks down, then up.
    const { watch } = scripted([true, false, false, false, true]);
    const result = await night(
      { home, repos: REPOS, events, onModule: faultsFirst() },
      { network: watch },
    );
    expect(result).toMatchObject({ status: "finished", reason: "no_work" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts).toMatchObject({ merged: 3, parked: 0 });
    expect(kinds(events, "controller.fault_stop")).toHaveLength(0);
    expect(kinds(events, "controller.fault_counted")).toHaveLength(0);
    expect(kinds(events, "controller.network_lost")).toHaveLength(1);
    expect(kinds(events, "controller.network_back")).toHaveLength(1);
    expect(kinds(events, "controller.network_put_back")).toHaveLength(3);
    // The new runs count their crash retries from 1 again.
    const again = kinds(events, "controller.resubmitted").filter((e) => e.data?.network === true);
    expect(again).toHaveLength(3);
  }, 60_000);

  it("changes nothing when one service still answers", async () => {
    const home = scratchDir("night-network");
    const events: CrewEvent[] = [];
    const watch = networkWatch({
      probe: async (url) => !url.includes("sonarcloud"),
    });
    const result = await night(
      {
        home,
        repos: REPOS,
        events,
        onModule: async () => {
          throw new Error("disk full");
        },
      },
      { network: watch },
    );
    expect(result).toMatchObject({ status: "restart", exitCode: 75 });
    expect(kinds(events, "controller.network_lost")).toHaveLength(0);
    expect(kinds(events, "controller.fault_counted")).toHaveLength(3);
  }, 60_000);

  it("waits for the network before the first module", async () => {
    const home = scratchDir("night-network");
    const events: CrewEvent[] = [];
    const { watch } = scripted([false, false, true]);
    const result = await night({ home, repos: REPOS, events }, { network: watch });
    expect(result).toMatchObject({ status: "finished", reason: "no_work" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts.merged).toBe(3);
    const order = events.map((e) => e.kind);
    expect(order.indexOf("controller.network_back")).toBeLessThan(
      order.indexOf("controller.planned"),
    );
    expect(kinds(events, "controller.network_lost")).toHaveLength(1);
  }, 60_000);

  it("ends with the window while it waits, and says in the heartbeat that it waits", async () => {
    const home = scratchDir("night-network");
    const events: CrewEvent[] = [];
    let late = false;
    const { watch } = scripted([true, false], (n) => {
      if (n >= 4) late = true;
    });
    const result = await night(
      {
        home,
        repos: REPOS,
        events,
        onModule: faultsFirst(),
        now: () => new Date(late ? "2026-09-23T06:00:00Z" : "2026-09-22T23:00:00Z"),
      },
      { network: watch, heartbeatMs: 15 },
    );
    expect(result).toMatchObject({ status: "finished", reason: "window_end" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(result.counts.merged).toBe(0);
    expect(kinds(events, "controller.fault_stop")).toHaveLength(0);
    expect(kinds(events, "controller.network_back")).toHaveLength(0);
    const waiting = kinds(events, "controller.heartbeat").filter(
      (e) => e.data?.waitingFor === "network",
    );
    expect(waiting.length).toBeGreaterThan(0);
  }, 60_000);

  it("counts a module's fault as today after three put-backs for the network", async () => {
    const home = scratchDir("night-network");
    const events: CrewEvent[] = [];
    // Up at the start, then down at every fault and up at the next look.
    const { watch } = scripted([true, false, true, false, true, false, true]);
    const result = await night(
      {
        home,
        repos: ["o/f1"],
        events,
        onModule: async () => {
          throw new Error("connect ECONNRESET");
        },
      },
      { network: watch },
    );
    expect(result).toMatchObject({ status: "finished" });
    if (result.status !== "finished") throw new Error("not finished");
    expect(kinds(events, "controller.network_put_back")).toHaveLength(3);
    expect(kinds(events, "controller.network_lost")).toHaveLength(3);
    expect(kinds(events, "controller.fault_counted")).toHaveLength(1);
    expect(result.counts.parked).toBe(1);
  }, 60_000);

  it("stops at once at a stop signal during the wait, and a new process goes on waiting", async () => {
    const home = scratchDir("night-network");
    const events: CrewEvent[] = [];
    const stop = new AbortController();
    const { watch } = scripted([true, false], (n) => {
      if (n >= 3) stop.abort();
    });
    const first = await night(
      { home, repos: REPOS, events, onModule: faultsFirst() },
      { network: watch, stop: stop.signal },
    );
    expect(first).toMatchObject({ status: "finished", reason: "stopped" });
    expect(kinds(events, "controller.network_lost")).toHaveLength(1);
    expect(kinds(events, "controller.network_back")).toHaveLength(0);

    // Started again during the outage: no second lost event, one back event when it returns.
    const later: CrewEvent[] = [];
    const { watch: back } = scripted([false, true]);
    await night({ home, repos: REPOS, events: later }, { network: back });
    expect(kinds(later, "controller.network_lost")).toHaveLength(0);
    expect(kinds(later, "controller.network_back")).toHaveLength(1);
  }, 60_000);
});
