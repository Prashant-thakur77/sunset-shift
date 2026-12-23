import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BudgetStatus, CrewEvent } from "@sunset-shift/core";
import { resetToolJournalDefaultsForTests, scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CharacterizeResult } from "./agents/characterizer.js";
import { loadCarryOver } from "./agents/dispatcher.js";
import {
  moduleRunKey,
  type NightDeps,
  type NightOptions,
  type NightResult,
  runNight,
} from "./night.js";
import {
  approvalNight,
  decideApprovals,
  EPOCH,
  nightFixture,
  OK_BUDGET,
} from "./test-support/night.js";
import { captured } from "./test-support/pipeline.js";

const START = Date.parse(`${EPOCH}T23:00:00Z`);

beforeEach(() => resetToolJournalDefaultsForTests());
afterEach(() => resetToolJournalDefaultsForTests());

type PrState = "open" | "merged" | "closed";

const finished = (r: NightResult) => {
  if (r.status !== "finished") throw new Error("night did not finish");
  return r;
};
/** The start markers a night wrote below `home`. */
const markers = (home: string): string[] =>
  readdirSync(home, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".started"));
const kinds = (events: CrewEvent[], kind: string) => events.filter((e) => e.kind === kind);

/** A fake clock that moves `stepMs` on every 10 ms of real time. */
function clock(stepMs: number) {
  let t = START;
  let step = stepMs;
  const timer = setInterval(() => {
    t += step;
  }, 10);
  return {
    now: () => new Date(t),
    stop: () => clearInterval(timer),
    setStep: (ms: number) => {
      step = ms;
    },
  };
}

interface PrNight {
  options: NightOptions;
  deps: NightDeps;
  /** Modules the characterizer ran, in order. */
  characterized: string[];
  /** Looks at the pull request. */
  looks: () => number;
}

/**
 * A night whose characterizer parks every module for the test pull request "7" until `pr()` is
 * `merged`; on `closed` it stops, as the real one does.
 */
function prNight(
  base: { options: NightOptions; deps: NightDeps },
  pr: () => PrState,
  look: ((repo: string, pullRequest: string) => Promise<PrState>) | undefined,
  extra: Partial<NightDeps> = {},
): PrNight {
  const characterized: string[] = [];
  let looks = 0;
  const deps: NightDeps = {
    ...base.deps,
    ...extra,
    ...(look === undefined
      ? {}
      : {
          testPullRequestState: async (repo: string, pullRequest: string) => {
            looks += 1;
            return look(repo, pullRequest);
          },
        }),
    pipeline: (durable) => ({
      ...base.deps.pipeline(durable),
      characterize: async (_repo, module): Promise<CharacterizeResult> => {
        characterized.push(module.id);
        const state = pr();
        if (state === "closed") {
          return { state: "stopped", kind: "pull_request_closed", reason: "closed" };
        }
        return state === "merged" ? captured : { state: "awaiting_merge", pullRequest: "7" };
      },
    }),
  };
  return {
    options: { ...base.options, waitApprovals: true },
    deps,
    characterized,
    looks: () => looks,
  };
}

describe("a test pull request merged during the night", () => {
  it("runs the module again in the same night and merges it", async () => {
    const home = scratchDir("night test pr merged");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    let calls = 0;
    const starts: unknown[] = [];
    try {
      const base = nightFixture({ home, repos: ["o/merged"], events, now: c.now });
      const night = prNight(
        base,
        () => state,
        async (repo, pullRequest) => {
          expect([repo, pullRequest]).toEqual(["o/merged", "7"]);
          calls += 1;
          if (calls <= 2) throw new Error("gateway down");
          if (calls >= 4) state = "merged";
          return state;
        },
        {
          moduleInput: (m, start) => {
            starts.push(start);
            return base.deps.moduleInput(m, start);
          },
        },
      );
      const result = finished(await runNight(night.options, night.deps));
      expect(result.counts).toMatchObject({ merged: 1, parked: 0 });
      expect(night.characterized).toEqual(["core", "core"]);
      // The run after the merge starts the module from the first step, at the merge commit.
      expect(starts).toEqual([{ fromStart: false }, { fromStart: true }]);
      const seen = kinds(events, "controller.test_pull_request_seen");
      expect(seen.map((e) => e.data)).toEqual([
        { pullRequest: "7", decision: "merged", attempt: 2 },
      ]);
      // An error is logged once per module and ends nothing.
      const failed = kinds(events, "controller.failed").filter(
        (e) => e.data?.step === "test_pull_request_look",
      );
      expect(failed).toHaveLength(1);
      // The first run parked for the pull request.
      const parked = events.find((e) => e.kind === "module_parked");
      expect(parked?.data).toMatchObject({ awaiting: "merge" });
    } finally {
      c.stop();
    }
  }, 60_000);

  it("ends parked when the pull request is closed", async () => {
    const home = scratchDir("night test pr closed");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    try {
      const night = prNight(
        nightFixture({ home, repos: ["o/merged"], events, now: c.now }),
        () => state,
        async () => {
          state = "closed";
          return state;
        },
      );
      const result = finished(await runNight(night.options, night.deps));
      expect(result.counts).toMatchObject({ merged: 0, parked: 1 });
      expect(result.outcomes[0]?.reason).toMatch(/^pull_request_closed/);
      expect(night.characterized).toEqual(["core", "core"]);
      expect(kinds(events, "controller.test_pull_request_seen")[0]?.data).toMatchObject({
        decision: "closed",
      });
    } finally {
      c.stop();
    }
  }, 60_000);

  it("ends the module visibly once its run crashes until no attempt is left", async () => {
    const home = scratchDir("night test pr run crashes");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    try {
      const base = nightFixture({ home, repos: ["o/merged"], events, now: c.now });
      const night = prNight(
        base,
        () => state,
        async () => {
          state = "merged";
          return state;
        },
        {
          // Once the pull request is merged, every run that goes on with it crashes: its module input
          // fails, and the event the controller writes for that failure throws, outside the module's
          // error handling.
          moduleInput: (m) => {
            if (state === "merged") throw new Error("the worktree is gone");
            return base.deps.moduleInput(m);
          },
          onEvent: (e) => {
            events.push(e);
            if (e.kind === "module_parked" && String(e.data?.reason).includes("worktree is gone")) {
              throw new Error("the event sink is gone");
            }
          },
        },
      );
      const result = finished(await runNight(night.options, night.deps));
      expect(result.reason).toBe("no_work");
      const ended = kinds(events, "module_parked").filter(
        (e) => e.agent === "controller" && String(e.data?.reason).startsWith("error: the run for"),
      );
      expect(ended).toHaveLength(1);
      expect(ended[0]?.data?.reason).toMatch(
        /^error: the run for test pull request 7 \(merged\) failed without an outcome after 3 attempts/,
      );
      expect(kinds(events, "controller.resubmitted")).toHaveLength(2);
      expect(kinds(events, "controller.test_pull_request_seen")).toHaveLength(1);
      expect(result.counts).toMatchObject({ merged: 0, parked: 1 });
      // The next night goes on from the merged pull request.
      expect(loadCarryOver(EPOCH, night.options.env)[0]).toMatchObject({
        state: "parked",
        awaiting: "merge",
        testPullRequest: "7",
        carryOver: true,
        reason: ended[0]?.data?.reason,
      });
    } finally {
      c.stop();
    }
  }, 60_000);

  it("stays parked without testPullRequestState", async () => {
    const home = scratchDir("night test pr unwatched");
    const events: CrewEvent[] = [];
    const night = prNight(
      nightFixture({ home, repos: ["o/merged"], events }),
      () => "open",
      undefined,
    );
    const result = finished(await runNight(night.options, night.deps));
    expect(result.reason).toBe("no_work");
    expect(result.outcomes[0]).toMatchObject({
      state: "parked",
      awaiting: "merge",
      testPullRequest: "7",
      carryOver: true,
    });
    expect(night.characterized).toEqual(["core"]);
    expect(kinds(events, "controller.test_pull_request_seen")).toEqual([]);
  }, 60_000);

  it("submits nothing twice when the night restarts after the look", async () => {
    const home = scratchDir("night test pr restart");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let restarted = false;
    // The first night stops once the run that went on with the decision parked again.
    const level = (): BudgetStatus["level"] =>
      !restarted && kinds(events, "module_parked").length >= 2 ? "soft_stop" : "ok";
    try {
      // The characterizer still sees the pull request open after the look: the run parks again.
      const night = prNight(
        nightFixture({
          home,
          repos: ["o/merged"],
          events,
          now: c.now,
          budget: () => ({ ...OK_BUDGET, level: level() }),
        }),
        () => "open",
        async () => "merged",
        { testPullRequestLookMs: 0, recoverStaleAfterMs: 10_000 },
      );
      const first = finished(await runNight(night.options, night.deps));
      expect(first.reason).toBe("soft_stop");
      expect(night.looks()).toBe(1);
      restarted = true;
      // A new process: the restarted night opens its own tool journal.
      resetToolJournalDefaultsForTests();
      // The restarted night waits until its window ends: the clock runs faster.
      c.setStep(300_000);
      const again = finished(await runNight(night.options, night.deps));
      expect(again.reason).toBe("window_end");
      expect(night.characterized).toEqual(["core", "core"]);
      expect(night.looks()).toBe(1);
      expect(kinds(events, "controller.test_pull_request_seen")).toHaveLength(1);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("goes on from its place when the night restarts after the start that followed the merge", async () => {
    const home = scratchDir("night test pr start kept");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    const starts: boolean[] = [];
    try {
      const base = nightFixture({
        home,
        repos: ["o/merged"],
        events,
        now: c.now,
      });
      const night = prNight(
        base,
        () => "open",
        async () => "merged",
        {
          testPullRequestLookMs: 0,
          moduleInput: (m, start) => {
            starts.push(start?.fromStart === true);
            return base.deps.moduleInput(m, start);
          },
        },
      );
      finished(await runNight(night.options, night.deps));
      expect(starts).toEqual([false, true]);
      // The start left its marker beside the checkpoint: a restart of that call goes on from it.
      expect(markers(home)).toHaveLength(1);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("starts from the first step again when the start crashed before its worktree was ready", async () => {
    const home = scratchDir("night test pr start crash");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    const starts: boolean[] = [];
    try {
      const base = nightFixture({ home, repos: ["o/merged"], events, now: c.now });
      const night = prNight(
        base,
        () => state,
        async () => {
          state = "merged";
          return state;
        },
        {
          moduleInput: (m, start) => {
            starts.push(start?.fromStart === true);
            if (starts.length === 2) throw new Error("the worktree is gone");
            return base.deps.moduleInput(m, start);
          },
          // The failure of the start is written outside the module's error handling: the run crashes.
          onEvent: (e) => {
            events.push(e);
            if (e.kind === "module_parked" && String(e.data?.reason).includes("worktree is gone")) {
              throw new Error("the event sink is gone");
            }
          },
        },
      );
      finished(await runNight(night.options, night.deps));
      expect(starts.slice(0, 3)).toEqual([false, true, true]);
      // The start failed before its worktree was ready: no marker was written by it.
      expect(markers(home).length).toBeLessThanOrEqual(1);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("goes on from its worktree when the run is cut off after the start and submitted again", async () => {
    const home = scratchDir("night test pr start cut off");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    const starts: boolean[] = [];
    try {
      const base = nightFixture({ home, repos: ["o/merged"], events, now: c.now });
      const night = prNight(
        base,
        () => state,
        async () => {
          state = "merged";
          return state;
        },
        {
          moduleInput: async (m, start) => {
            starts.push(start?.fromStart === true);
            const input = await base.deps.moduleInput(m, start);
            if (starts.length !== 2) return input;
            // The worktree of the start is ready and its marker is written when this input is read:
            // reading it fails, which the controller writes as an event of the module.
            const unreadable = { ...input };
            Object.defineProperty(unreadable, "carried", {
              enumerable: true,
              get: () => {
                throw new Error("the input is cut off");
              },
            });
            return unreadable;
          },
          // The failure of the module is written outside its error handling: the run crashes.
          onEvent: (e) => {
            events.push(e);
            if (e.kind === "module_parked" && String(e.data?.reason).includes("input is cut off")) {
              throw new Error("the event sink is gone");
            }
          },
        },
      );
      finished(await runNight(night.options, night.deps));
      expect(starts).toEqual([false, true, false]);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("starts from the first step when the marker follows another test pull request", async () => {
    const home = scratchDir("night test pr other marker");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    const starts: boolean[] = [];
    try {
      const base = nightFixture({ home, repos: ["o/merged"], events, now: c.now });
      const night = prNight(
        base,
        () => state,
        async () => {
          state = "merged";
          return state;
        },
        {
          moduleInput: (m, start) => {
            starts.push(start?.fromStart === true);
            if (starts.length === 2) {
              // Written before the start: it names another pull request than "7".
              const key = moduleRunKey(EPOCH, m.repo, m.module);
              const marker = join(home, "runs", EPOCH, "checkpoints", `${key}.json.started`);
              mkdirSync(dirname(marker), { recursive: true });
              writeFileSync(marker, "8");
            }
            return base.deps.moduleInput(m, start);
          },
        },
      );
      finished(await runNight(night.options, night.deps));
      expect(starts.slice(0, 2)).toEqual([false, true]);
      // The start followed pull request "7" and replaced the marker of "8".
      expect(readFileSync(join(home, markers(home)[0] ?? ""), "utf8")).toBe("7");
    } finally {
      c.stop();
    }
  }, 60_000);

  it("holds a dependent module until the merge, then runs it", async () => {
    const home = scratchDir("night test pr dependant");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    try {
      const night = prNight(
        nightFixture({
          home,
          repos: ["o/merged"],
          extraModules: { "o/merged": [{ id: "core" }, { id: "app", dependsOn: ["core"] }] },
          events,
          now: c.now,
        }),
        // Only `core` has tests to write.
        () => state,
        async () => {
          state = "merged";
          return state;
        },
      );
      const result = finished(await runNight(night.options, night.deps));
      expect(result.counts).toMatchObject({ merged: 2, parked: 0, notStarted: 0 });
      const order = events
        .filter(
          (e) =>
            e.kind === "controller.test_pull_request_seen" || e.kind === "controller.submitted",
        )
        .map((e) => `${e.kind}:${e.module ?? ""}`);
      expect(order).toEqual([
        "controller.submitted:core",
        "controller.test_pull_request_seen:core",
        "controller.submitted:app",
      ]);
    } finally {
      c.stop();
    }
  }, 60_000);

  it("waits for the test pull request first and for an approval later in the same night", async () => {
    const home = scratchDir("night test pr then approval");
    const events: CrewEvent[] = [];
    const c = clock(10_000);
    let state: PrState = "open";
    const decide = setInterval(() => {
      if (events.some((e) => e.kind === "approval_requested")) decideApprovals(home, "approved");
    }, 10);
    try {
      const night = prNight(
        approvalNight({ home, repos: ["o/merged"], events, now: c.now }),
        () => state,
        async () => {
          state = "merged";
          return state;
        },
      );
      const result = finished(await runNight(night.options, night.deps));
      expect(result.counts).toMatchObject({ merged: 1, parked: 0 });
      expect(kinds(events, "controller.test_pull_request_seen")).toHaveLength(1);
      expect(kinds(events, "controller.approval_seen")[0]?.data).toMatchObject({
        decision: "approved",
        attempt: 3,
      });
    } finally {
      clearInterval(decide);
      c.stop();
    }
  }, 60_000);
});
