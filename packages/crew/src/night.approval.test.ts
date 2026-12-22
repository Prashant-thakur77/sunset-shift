import { join } from "node:path";
import type { CrewEvent } from "@sunset-shift/core";
import {
  killAll,
  resetToolJournalDefaultsForTests,
  scratchDir,
  spawnTs,
  waitExit,
} from "@sunset-shift/core/test-support";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { countEffects } from "../../../scripts/count-effects.js";
import { loadCarryOver } from "./agents/dispatcher.js";
import { type NightResult, runNight } from "./night.js";
import { approvalNight, decideApprovals, EPOCH, remoteKeys } from "./test-support/night.js";

const CHILD = join(import.meta.dirname, "test-support/night-approval-child.ts");
const START = Date.parse(`${EPOCH}T23:00:00Z`);

beforeEach(() => resetToolJournalDefaultsForTests());
afterEach(() => resetToolJournalDefaultsForTests());
afterAll(killAll);

const finished = (r: NightResult) => {
  if (r.status !== "finished") throw new Error("night did not finish");
  return r;
};

const merges = (home: string) => remoteKeys(home).filter((k) => k.startsWith("merge:"));

/**
 * The fake clock of a night: every 10 ms of real time it moves `stepMs` on. With `decide`, a person
 * answers the pending approvals `afterMs` of that clock after the first request.
 */
function clock(
  home: string,
  events: CrewEvent[],
  stepMs: number,
  decide?: { state: "approved" | "denied"; afterMs: number },
) {
  let t = START;
  let requestedAt: number | undefined;
  const timer = setInterval(() => {
    t += stepMs;
    if (decide === undefined) return;
    if (requestedAt === undefined && events.some((e) => e.kind === "approval_requested")) {
      requestedAt = t;
    }
    if (requestedAt !== undefined && t - requestedAt >= decide.afterMs) {
      decideApprovals(home, decide.state);
    }
  }, 10);
  return { now: () => new Date(t), stop: () => clearInterval(timer) };
}

const kinds = (events: CrewEvent[], kind: string) => events.filter((e) => e.kind === kind);

describe("an approval decided during the night", () => {
  it("merges the module in the same night, once, and counts it once", async () => {
    const home = scratchDir("night approval approved");
    const events: CrewEvent[] = [];
    const c = clock(home, events, 10_000, { state: "approved", afterMs: 60_000 });
    try {
      const { options, deps } = approvalNight({
        home,
        repos: ["o/merged"],
        events,
        now: c.now,
        waitApprovals: true,
      });
      const result = finished(await runNight(options, deps));
      expect(result.reason).toBe("no_work");
      expect(result.counts).toMatchObject({ merged: 1, parked: 0, notStarted: 0 });
      expect(result.outcomes).toHaveLength(1);
      expect(merges(home)).toEqual(["merge:o/merged/core"]);
      const seen = kinds(events, "controller.approval_seen");
      expect(seen).toHaveLength(1);
      expect(seen[0]?.data).toMatchObject({ decision: "approved", attempt: 2 });
      expect(loadCarryOver(EPOCH, options.env)).toEqual([]);
      // One request to the person; the run that went on with the decision filed none.
      expect(kinds(events, "approval_requested")).toHaveLength(1);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("refuses the module when a person denies it, and does not carry it over", async () => {
    const home = scratchDir("night approval denied");
    const events: CrewEvent[] = [];
    const c = clock(home, events, 10_000, { state: "denied", afterMs: 60_000 });
    try {
      const { options, deps } = approvalNight({
        home,
        repos: ["o/merged"],
        events,
        now: c.now,
        waitApprovals: true,
      });
      const result = finished(await runNight(options, deps));
      expect(result.counts).toMatchObject({ merged: 0, refused: 1, parked: 0 });
      expect(result.outcomes[0]).toMatchObject({ state: "refused", carryOver: false });
      expect(merges(home)).toEqual([]);
      expect(kinds(events, "controller.approval_seen")[0]?.data).toMatchObject({
        decision: "denied",
      });
      expect(loadCarryOver(EPOCH, options.env)).toEqual([]);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("ends the wait when a person merged the pull request on GitHub, one read per look", async () => {
    const home = scratchDir("night approval merged by person");
    const events: CrewEvent[] = [];
    const c = clock(home, events, 10_000);
    try {
      const { options, deps } = approvalNight({
        home,
        repos: ["o/merged"],
        events,
        now: c.now,
        waitApprovals: true,
      });
      const review = async () => ({ prNumber: 7, headSha: "sha" });
      const approvals = { ...deps.approvals, review };
      let looks = 0;
      const inner = deps.pipeline;
      const result = finished(
        await runNight(options, {
          ...deps,
          approvals,
          approvalPullRequest: async () => {
            looks += 1;
            return "merged";
          },
          pipeline: (durable) => {
            const p = inner(durable);
            const port = p.approvals;
            return {
              ...p,
              ...(port === undefined ? {} : { approvals: { ...port, review } }),
              pullRequest: async () => ({ state: "merged", headSha: "sha", mergeCommit: "m9" }),
            };
          },
        }),
      );
      expect(result.counts).toMatchObject({ merged: 1, parked: 0 });
      expect(result.outcomes[0]).toMatchObject({ mergedBy: "person", mergeCommit: "m9" });
      expect(merges(home)).toEqual([]);
      expect(looks).toBe(1);
      expect(kinds(events, "controller.approval_seen")[0]?.data).toMatchObject({
        decision: "pull_request_merged",
      });
      expect(kinds(events, "merged_by_person")).toHaveLength(1);
    } finally {
      c.stop();
    }
  }, 60_000);
});

describe("a module that depends on one awaiting approval", () => {
  const twoModules = { "o/merged": [{ id: "core" }, { id: "app", dependsOn: ["core"] }] };

  it("waits, then runs after the merge", async () => {
    const home = scratchDir("night approval dependant");
    const events: CrewEvent[] = [];
    const c = clock(home, events, 10_000, { state: "approved", afterMs: 120_000 });
    try {
      const { options, deps } = approvalNight({
        home,
        repos: ["o/merged"],
        extraModules: twoModules,
        events,
        now: c.now,
        waitApprovals: true,
      });
      const result = finished(await runNight(options, deps));
      expect(result.counts).toMatchObject({ merged: 2, parked: 0, notStarted: 0 });
      expect(merges(home)).toEqual(["merge:o/merged/core", "merge:o/merged/app"]);
      const order = events
        .filter((e) => e.kind === "controller.approval_seen" || e.kind === "controller.submitted")
        .map((e) => `${e.kind}:${e.module ?? ""}`);
      expect(order).toEqual([
        "controller.submitted:core",
        "controller.approval_seen:core",
        "controller.submitted:app",
      ]);
      expect(kinds(events, "module_parked").filter((e) => e.module === "app")).toEqual([]);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("is carried over with what it waited for when the window ends", async () => {
    const home = scratchDir("night approval window");
    const events: CrewEvent[] = [];
    // Nobody answers; five minutes pass every 10 ms until the window ends at 05:00.
    const c = clock(home, events, 300_000);
    try {
      const { options, deps } = approvalNight({
        home,
        repos: ["o/merged"],
        extraModules: twoModules,
        events,
        now: c.now,
        waitApprovals: true,
      });
      const result = finished(await runNight(options, deps));
      expect(result.reason).toBe("window_end");
      expect(merges(home)).toEqual([]);
      const carried = loadCarryOver(EPOCH, options.env);
      expect(carried.find((o) => o.module === "core")).toMatchObject({
        state: "parked",
        awaiting: "approval",
        carryOver: true,
      });
      expect(carried.find((o) => o.module === "app")).toMatchObject({
        state: "parked",
        reason: "waited for the approval of core, not started: window_end",
        carryOver: true,
      });
      expect(result.counts).toMatchObject({ parked: 1, notStarted: 1 });
    } finally {
      c.stop();
    }
  }, 60_000);
});

describe("a decided module whose run crashes every time", () => {
  const twoModules = { "o/merged": [{ id: "core" }, { id: "app", dependsOn: ["core"] }] };
  const NEXT = "2026-09-23";

  it("ends the night once, visibly, parks its dependant, and merges the next night", async () => {
    const home = scratchDir("night approval run crashes");
    const events: CrewEvent[] = [];
    const c = clock(home, events, 10_000, { state: "approved", afterMs: 60_000 });
    try {
      const { options, deps } = approvalNight({
        home,
        repos: ["o/merged"],
        extraModules: twoModules,
        events,
        now: c.now,
        waitApprovals: true,
      });
      // Once the controller has seen the decision, every run that goes on with it crashes: the
      // run's own read of the decision throws, outside the module's error handling.
      let seen = false;
      const crashing = {
        ...deps,
        approvals: {
          ...deps.approvals,
          state: async (key: string) => {
            if (seen) throw new Error("the approvals store is gone");
            const state = await deps.approvals.state(key);
            if (state === "approved") seen = true;
            return state;
          },
        },
      };
      const result = finished(await runNight(options, crashing));
      // The night ends without waiting for the window (05:00, hours of this clock away).
      expect(result.reason).toBe("no_work");
      expect(c.now().getTime()).toBeLessThan(Date.parse(`${NEXT}T05:00:00Z`));
      expect(merges(home)).toEqual([]);
      // The pipeline's own event parked it for the person; the controller's ends it.
      const failed = kinds(events, "module_parked").filter(
        (e) => e.module === "core" && e.agent === "controller",
      );
      expect(failed).toHaveLength(1);
      expect(failed[0]?.data?.reason).toMatch(
        /^error: the run for the approved decision failed without an outcome after 3 attempts/,
      );
      expect(kinds(events, "controller.resubmitted")).toHaveLength(2);
      const carried = loadCarryOver(EPOCH, options.env);
      expect(carried.find((o) => o.module === "core")).toMatchObject({
        state: "parked",
        awaiting: "approval",
        patchHash: "patch-1",
        carryOver: true,
        reason: failed[0]?.data?.reason,
      });
      expect(carried.find((o) => o.module === "core")?.verdict).toBeDefined();
      expect(carried.find((o) => o.module === "app")).toMatchObject({
        state: "parked",
        carryOver: true,
      });
      expect(result.counts).toMatchObject({ merged: 0, parked: 2, notStarted: 0 });
    } finally {
      c.stop();
    }

    // The next night takes the approval already given up and merges; nobody is asked again.
    resetToolJournalDefaultsForTests();
    const next: CrewEvent[] = [];
    const n = clock(home, next, 10_000);
    try {
      const { options, deps } = approvalNight({
        home,
        repos: ["o/merged"],
        extraModules: twoModules,
        events: next,
        now: () => new Date(n.now().getTime() + 86_400_000),
        waitApprovals: true,
      });
      const result = finished(await runNight({ ...options, epoch: NEXT }, deps));
      expect(merges(home)).toContain("merge:o/merged/core");
      expect(kinds(next, "approval_requested").filter((e) => e.module === "core")).toEqual([]);
      expect(result.outcomes.find((o) => o.module === "core")).toMatchObject({ state: "merged" });
    } finally {
      n.stop();
    }
  }, 120_000);
});

describe("a compressed night without --wait-approvals", () => {
  it("ends with no_work and carries the waiting module over", async () => {
    const home = scratchDir("night approval compressed");
    const events: CrewEvent[] = [];
    const { options, deps } = approvalNight({ home, repos: ["o/merged"], events });
    const result = finished(await runNight(options, deps));
    expect(result.reason).toBe("no_work");
    expect(result.counts).toMatchObject({ parked: 1, merged: 0 });
    expect(loadCarryOver(EPOCH, options.env)).toMatchObject([
      { module: "core", awaiting: "approval", carryOver: true },
    ]);
    expect(kinds(events, "controller.approval_seen")).toEqual([]);
  }, 60_000);
});

describe("a crash after the decision and before the outcome is written", () => {
  it("resumes to the same merge, made once", async () => {
    const home = scratchDir("night approval crash");
    const killed = await waitExit(spawnTs(CHILD, [home, "kill"]));
    expect(killed.signal, killed.stderr).toBe("SIGKILL");
    expect(merges(home)).toEqual(["merge:o/merged/core"]);
    const resumed = await waitExit(spawnTs(CHILD, [home]));
    expect(resumed.code, resumed.stderr).toBe(0);
    const result = JSON.parse(resumed.stdout.trim().split("\n").at(-1) ?? "{}") as {
      counts: Record<string, number>;
      outcomes: { state: string }[];
    };
    expect(result.outcomes.map((o) => o.state)).toEqual(["merged"]);
    expect(result.counts).toMatchObject({ merged: 1 });
    expect(merges(home)).toEqual(["merge:o/merged/core"]);
    expect(countEffects(join(home, "runs", EPOCH)).duplicates).toEqual({});
  }, 180_000);
});
