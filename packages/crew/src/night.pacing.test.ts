import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, type BudgetStatus, type CrewEvent } from "@sunset-shift/core";
import { resetToolJournalDefaultsForTests, scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { paceAllowance, runNight } from "./night.js";
import { EPOCH, nightFixture } from "./test-support/night.js";

beforeEach(() => resetToolJournalDefaultsForTests());
afterEach(() => resetToolJournalDefaultsForTests());

const HOUR = 3_600_000;
const START = Date.parse("2026-09-22T22:00:00Z");

const finished = <T extends { status: string }>(r: T) => {
  if (r.status !== "finished") throw new Error("night did not finish");
  return r as Extract<T, { status: "finished" }>;
};

const status = (spentUsd: number, level: BudgetStatus["level"] = "ok"): BudgetStatus => ({
  spentUsd,
  reservedUsd: 0,
  capUsd: 100,
  level,
});

/** A fake clock that a timer moves forward by `stepMs` per tick while `moving()` holds. */
function fakeClock(stepMs: number, moving: () => boolean, startMs: number = START) {
  let t = startMs;
  const timer = setInterval(() => {
    if (moving()) t += stepMs;
  }, 10);
  return { now: () => new Date(t), stop: () => clearInterval(timer) };
}

async function night(opts: {
  spent: number;
  level?: BudgetStatus["level"];
  stepMs: number;
  pace: boolean | undefined;
  events: CrewEvent[];
  home?: string;
  stopMovingAfter?: string;
  startMovingAfter?: string;
  startMs?: number;
  repos?: string[];
  extraModules?: Record<string, { id: string; dependsOn?: string[] }[]>;
}) {
  const home = opts.home ?? scratchDir("night pacing");
  const clock = fakeClock(
    opts.stepMs,
    () =>
      (opts.startMovingAfter === undefined ||
        opts.events.some((e) => e.kind === opts.startMovingAfter)) &&
      (opts.stopMovingAfter === undefined ||
        !opts.events.some((e) => e.kind === opts.stopMovingAfter)),
    opts.startMs,
  );
  const { options, deps } = nightFixture({
    home,
    events: opts.events,
    now: clock.now,
    ...(opts.repos === undefined ? {} : { repos: opts.repos }),
    ...(opts.extraModules === undefined ? {} : { extraModules: opts.extraModules }),
    // The plan reads the budget too, and plans nothing at a soft stop; the level applies once planned.
    budget: () =>
      status(
        opts.spent,
        opts.events.some((e) => e.kind === "controller.planned") ? opts.level : "ok",
      ),
    nightly: opts.pace === undefined ? {} : { paceBudget: opts.pace },
  });
  options.budget = { nightUsd: 100, repoUsd: 1 };
  try {
    return finished(await runNight(options, deps));
  } finally {
    clock.stop();
  }
}

const count = (events: CrewEvent[], kind: string) => events.filter((e) => e.kind === kind).length;

describe("paceAllowance", () => {
  const base = {
    windowStartMs: 0,
    windowEndMs: 10 * HOUR,
    capUsd: 100,
    headroomUsd: 2,
  };

  it("allows the headroom at the start and the soft-stop share later", () => {
    expect(paceAllowance({ ...base, nowMs: 0, committedUsd: 1 })).toMatchObject({
      allowedUsd: 2,
      blocked: false,
    });
    // headroom 2 + (80 - 2) * 0.5
    expect(paceAllowance({ ...base, nowMs: 5 * HOUR, committedUsd: 52 })).toMatchObject({
      allowedUsd: 41,
      blocked: true,
    });
  });

  it("computes the time the allowance covers what is committed", () => {
    // 2 + 78 * 0.3 = 25.4: the allowance covers it at 3 hours.
    const held = paceAllowance({ ...base, nowMs: HOUR, committedUsd: 25.4 });
    expect(held.blocked).toBe(true);
    expect(held.resumeAtMs).toBeCloseTo(3 * HOUR, 0);
  });

  it("paces from the headroom to the soft-stop line over a cap of 2 and headroom of 0.3", () => {
    const small = { windowStartMs: 0, windowEndMs: 7 * HOUR, capUsd: 2, headroomUsd: 0.3 };
    const at = (nowMs: number) => paceAllowance({ ...small, nowMs, committedUsd: 0 }).allowedUsd;
    expect(at(0)).toBeCloseTo(0.3, 9);
    expect(at(3.5 * HOUR)).toBeCloseTo(0.95, 9);
    expect(at(7 * HOUR)).toBeCloseTo(1.6, 9);
    const mid = paceAllowance({ ...small, nowMs: 0, committedUsd: 0.95 });
    expect(mid.resumeAtMs).toBeCloseTo(3.5 * HOUR, 0);
  });

  it("holds no work back when the headroom is above the soft-stop line", () => {
    const high = { windowStartMs: 0, windowEndMs: 7 * HOUR, capUsd: 2, headroomUsd: 2 };
    for (const nowMs of [0, 3.5 * HOUR, 7 * HOUR]) {
      expect(paceAllowance({ ...high, nowMs, committedUsd: 0 }).allowedUsd).toBeCloseTo(2, 9);
    }
    expect(paceAllowance({ ...high, nowMs: 3.5 * HOUR, committedUsd: 1.99 }).blocked).toBe(false);
  });

  it("clamps before the window, after it, and for an empty window", () => {
    expect(paceAllowance({ ...base, nowMs: -HOUR, committedUsd: 0 }).allowedUsd).toBe(2);
    expect(paceAllowance({ ...base, nowMs: 20 * HOUR, committedUsd: 0 }).allowedUsd).toBe(80);
    const empty = paceAllowance({ ...base, windowEndMs: 0, nowMs: 5, committedUsd: 500 });
    expect(empty.allowedUsd).toBe(80);
    expect(empty.resumeAtMs).toBe(5);
    expect(paceAllowance({ ...base, capUsd: 0, nowMs: 0, committedUsd: 3 }).blocked).toBe(true);
  });
});

describe("runNight with paceBudget", () => {
  it("holds work above the allowance, then starts it with one event pair", async () => {
    const events: CrewEvent[] = [];
    const result = await night({
      spent: 20,
      stepMs: 20 * 60_000,
      pace: true,
      events,
      stopMovingAfter: "budget_unpaced",
    });
    expect(result.reason).toBe("no_work");
    expect(result.counts.merged + result.counts.refused + result.counts.parked).toBe(3);
    expect(count(events, "budget_paced")).toBe(1);
    expect(count(events, "budget_unpaced")).toBe(1);
    const paced = events.find((e) => e.kind === "budget_paced");
    // The window starts at the run's first record, so the allowance is at least the headroom.
    expect(paced?.data?.spentUsd).toBe(20);
    expect(Number(paced?.data?.allowedUsd)).toBeGreaterThanOrEqual(1);
    expect(typeof paced?.data?.resumeAt).toBe("string");
    const kinds = events.map((e) => e.kind);
    expect(kinds.indexOf("budget_paced")).toBeLessThan(kinds.indexOf("controller.submitted"));
  }, 60_000);

  it("paces on the share of the window gone, so a hold at mid-window differs from the cap share", async () => {
    // Window 22:00-05:00 (7 h), a night_started at its start, clock at 3.5 h in (f = 0.5).
    // Cap 100 with the soft-stop line at 80 and headroom 1 (repoUsd):
    //   new: headroom + (80 - headroom) × f = 1 + 79 × 0.5 = 40.5
    //   old: cap × f + headroom             = 100 × 0.5 + 1 = 51
    // Spent 45 is held under the new formula (45 ≥ 40.5) and passes under the old one (45 < 51).
    const home = scratchDir("night pacing mid-window");
    mkdirSync(join(home, "runs", EPOCH), { recursive: true });
    appendEvent(
      join(home, "runs", EPOCH),
      {
        ts: new Date(START).toISOString(),
        epoch: EPOCH,
        agent: "controller",
        kind: "night_started",
      },
      { SUNSET_HOME: home },
    );
    const events: CrewEvent[] = [];
    const pacedAt = START + 3.5 * HOUR;
    // The clock stands still at 3.5 h until the hold is logged, then moves on so the hold ends.
    const result = await night({
      spent: 45,
      stepMs: 20 * 60_000,
      pace: true,
      events,
      home,
      startMs: pacedAt,
      startMovingAfter: "budget_paced",
      stopMovingAfter: "budget_unpaced",
    });
    expect(result.reason).not.toBe("soft_stop");
    expect(count(events, "budget_paced")).toBe(1);
    const paced = events.find((e) => e.kind === "budget_paced");
    expect(paced?.ts).toBe(new Date(pacedAt).toISOString());
    expect(paced?.data?.spentUsd).toBe(45);
    expect(Number(paced?.data?.allowedUsd)).toBeCloseTo(40.5, 9);
  }, 60_000);

  it("starts work at once below the allowance", async () => {
    const events: CrewEvent[] = [];
    const result = await night({ spent: 0, stepMs: 0, pace: true, events });
    expect(result.reason).toBe("no_work");
    expect(count(events, "budget_paced")).toBe(0);
  }, 60_000);

  it("still ends a held night at the window end", async () => {
    const events: CrewEvent[] = [];
    const result = await night({ spent: 200, stepMs: HOUR, pace: true, events });
    expect(result.reason).toBe("window_end");
    expect(result.counts.notStarted).toBe(3);
    expect(count(events, "budget_paced")).toBe(1);
    expect(count(events, "budget_unpaced")).toBe(0);
  }, 60_000);

  it("lets the soft stop win over pacing", async () => {
    const events: CrewEvent[] = [];
    const result = await night({ spent: 85, level: "soft_stop", stepMs: 0, pace: true, events });
    expect(result.reason).toBe("soft_stop");
    expect(count(events, "budget_paced")).toBe(0);
  }, 60_000);

  it.each([false, undefined])(
    "behaves as before when paceBudget is %s",
    async (pace) => {
      const events: CrewEvent[] = [];
      const result = await night({ spent: 20, stepMs: 0, pace, events });
      expect(result.reason).toBe("no_work");
      expect(count(events, "budget_paced")).toBe(0);
    },
    60_000,
  );

  it("holds again after a restart without a second budget_paced for the same hold", async () => {
    const home = scratchDir("night pacing restart");
    mkdirSync(join(home, "runs", EPOCH), { recursive: true });
    appendEvent(
      join(home, "runs", EPOCH),
      {
        ts: new Date(START).toISOString(),
        epoch: EPOCH,
        agent: "controller",
        kind: "budget_paced",
        data: { spentUsd: 200, allowedUsd: 1, resumeAt: new Date(START).toISOString() },
      },
      { SUNSET_HOME: home },
    );
    const events: CrewEvent[] = [];
    const result = await night({ spent: 200, stepMs: HOUR, pace: true, events, home });
    expect(result.reason).toBe("window_end");
    expect(count(events, "budget_paced")).toBe(0);
  }, 60_000);

  it("keeps the original start of a compressed window after a restart", async () => {
    const home = scratchDir("night pacing compressed restart");
    mkdirSync(join(home, "runs", EPOCH), { recursive: true });
    appendEvent(
      join(home, "runs", EPOCH),
      {
        ts: new Date(START).toISOString(),
        epoch: EPOCH,
        agent: "controller",
        kind: "night_started",
      },
      { SUNSET_HOME: home },
    );
    const events: CrewEvent[] = [];
    // Restarted four hours into a seven-hour window: the share covers the 20 USD committed. From a
    // window that restarted at zero it would hold.
    const result = await night({
      spent: 20,
      stepMs: 0,
      pace: true,
      events,
      home,
      startMs: START + 4 * HOUR,
    });
    expect(result.reason).toBe("no_work");
    expect(count(events, "budget_paced")).toBe(0);
  }, 60_000);

  it("parks a dependency cycle while pacing holds a ready module, then starts the module", async () => {
    const events: CrewEvent[] = [];
    const result = await night({
      spent: 20,
      stepMs: 20 * 60_000,
      pace: true,
      events,
      repos: ["o/cycle"],
      extraModules: {
        "o/cycle": [{ id: "a", dependsOn: ["b"] }, { id: "b", dependsOn: ["a"] }, { id: "c" }],
      },
      stopMovingAfter: "budget_unpaced",
    });
    expect(result.reason).toBe("no_work");
    expect(result.counts.merged + result.counts.refused + result.counts.parked).toBe(3);
    const parked = events.filter(
      (e) => e.kind === "module_parked" && (e.module === "a" || e.module === "b"),
    );
    expect(parked).toHaveLength(2);
    expect(parked.every((e) => String(e.data?.reason).startsWith("dependency "))).toBe(true);
    const lastParked = events.findLastIndex(
      (e) => e.kind === "module_parked" && (e.module === "a" || e.module === "b"),
    );
    const submitted = events.findIndex(
      (e) => e.kind === "controller.submitted" && e.module === "c",
    );
    expect(lastParked).toBeLessThan(submitted);
    expect(count(events, "budget_paced")).toBe(1);
    expect(count(events, "budget_unpaced")).toBe(1);
  }, 60_000);

  it("ends a hold left open by a restart once pacing holds nothing back", async () => {
    const home = scratchDir("night pacing open hold");
    mkdirSync(join(home, "runs", EPOCH), { recursive: true });
    appendEvent(
      join(home, "runs", EPOCH),
      {
        ts: new Date(START).toISOString(),
        epoch: EPOCH,
        agent: "controller",
        kind: "budget_paced",
        data: { spentUsd: 20, allowedUsd: 1, resumeAt: new Date(START).toISOString() },
      },
      { SUNSET_HOME: home },
    );
    const events: CrewEvent[] = [];
    // Pacing is off after the restart, so nothing is held and the open hold ends at once.
    const result = await night({ spent: 20, stepMs: 0, pace: undefined, events, home });
    expect(result.reason).toBe("no_work");
    expect(count(events, "budget_unpaced")).toBe(1);
    expect(count(events, "budget_paced")).toBe(0);
  }, 60_000);
});
