import { describe, expect, it } from "vitest";
import {
  addressWith,
  axisLabels,
  boardLines,
  countLanes,
  dependencyOrder,
  durabilityLine,
  durationWords,
  earlierSentence,
  type Lane,
  lampMoveOf,
  lampStep,
  laneOf,
  logText,
  type ModuleView,
  moduleFromAddress,
  shiftSentence,
  spendWords,
  toggleLane,
  visibleLog,
  webLink,
} from "../public/logic.ts";

describe("earlierSentence", () => {
  it("says how many modules were finished on an earlier night, nothing for none", () => {
    expect(earlierSentence(0)).toBe("");
    expect(earlierSentence(1)).toBe("1 module was finished on an earlier night");
    expect(earlierSentence(9)).toBe("9 modules were finished on an earlier night");
  });
});

function mod(
  repo: string,
  module: string,
  state: ModuleView["state"],
  extra: Partial<ModuleView> = {},
): ModuleView {
  return {
    repo,
    module,
    state,
    reason: null,
    dependencies: [],
    pullRequest: null,
    attempts: 0,
    ...extra,
  };
}

const FLEET: ModuleView[] = [
  mod("o/zeta", "a", "merged"),
  mod("o/alpha", "a", "refused", { reason: "x", cause: "Ran out of attempts" }),
  mod("o/alpha", "b", "merged"),
  mod("o/beta", "a", "parked", {
    lane: "waiting",
    reason: "y",
    cause: "Waiting for your approval",
  }),
  mod("o/gamma", "a", "running"),
  mod("o/delta", "a", "skipped", { reason: "z", cause: "POM problems" }),
  mod("o/eps", "a", "parked", { reason: "p", cause: "Waiting for a module it depends on" }),
  mod("o/idle", "a", "queued"),
  mod("o/idle", "b", "parked", { lane: "notStarted", reason: "not started: cap" }),
  mod("o/aaa", "a", "queued"),
];

describe("the board", () => {
  it("orders lines running, waiting, merged, refused, parked, skipped and collapses the rest", () => {
    const { lines, notStarted } = boardLines(
      FLEET,
      { repo: "o/gamma", module: "a", step: "codemod" },
      new Set(),
    );
    expect(lines.map((l) => [l.name, l.lane])).toEqual([
      ["gamma", "running"],
      ["beta", "waiting"],
      ["alpha", "merged"],
      ["zeta", "merged"],
      ["eps", "parked"],
      ["delta", "skipped"],
    ]);
    expect(notStarted).toEqual(["o/aaa", "o/idle"]);
    expect(lines[0]?.note).toBe("a: codemod");
    expect(lines[2]?.note).toBe("Ran out of attempts");
    expect(lines[3]?.note).toBe("Merged");
    expect(boardLines(FLEET, null, new Set()).lines[0]?.note).toBe("a: running");
  });

  it("filters by lane and keeps zero counts", () => {
    const only = boardLines(FLEET, null, new Set<Lane>(["refused", "skipped"]));
    expect(only.lines.map((l) => l.name)).toEqual(["alpha", "delta"]);
    expect(only.notStarted).toEqual([]);
    expect(boardLines(FLEET, null, new Set<Lane>(["notStarted"])).notStarted).toHaveLength(2);
    expect(countLanes(FLEET)).toEqual({
      merged: 2,
      refused: 1,
      waiting: 1,
      parked: 1,
      skipped: 1,
      running: 1,
      notStarted: 3,
    });
    expect(countLanes([]).merged).toBe(0);
    expect([...toggleLane(toggleLane(new Set(), "merged"), "merged")]).toEqual([]);
    expect([...toggleLane(new Set(), "merged")]).toEqual(["merged"]);
  });

  it("reads the lane from the state, refined by the server for a parked module", () => {
    expect(laneOf(mod("r", "m", "queued"))).toBe("notStarted");
    expect(laneOf(mod("r", "m", "parked", { lane: "waiting" }))).toBe("waiting");
    expect(laneOf(mod("r", "m", "merged", { lane: "waiting" }))).toBe("merged");
  });

  it("puts modules in dependency order, a cycle included", () => {
    const list = [
      mod("r", "web", "merged", { dependencies: ["r/core"] }),
      mod("r", "core", "merged", { dependencies: ["r/util", "other/x"] }),
      mod("r", "util", "merged"),
    ];
    expect(dependencyOrder(list).map((m) => m.module)).toEqual(["util", "core", "web"]);
    const cycle = [
      mod("r", "b", "merged", { dependencies: ["r/a"] }),
      mod("r", "a", "merged", { dependencies: ["r/b"] }),
    ];
    expect(dependencyOrder(cycle).map((m) => m.module)).toEqual(["a", "b"]);
  });

  it("moves along the track with the arrow keys", () => {
    const lines = [
      ["r/a", "r/b", "r/c"],
      ["s/a", "s/b"],
    ];
    expect(lampStep(lines, "r/b", "right")).toBe("r/c");
    expect(lampStep(lines, "r/c", "right")).toBe("r/c");
    expect(lampStep(lines, "r/b", "left")).toBe("r/a");
    expect(lampStep(lines, "r/a", "left")).toBe("r/a");
    expect(lampStep(lines, "r/c", "down")).toBe("s/b");
    expect(lampStep(lines, "s/a", "up")).toBe("r/a");
    expect(lampStep(lines, "r/a", "up")).toBe("r/a");
    expect(lampStep(lines, "r/b", "home")).toBe("r/a");
    expect(lampStep(lines, "r/a", "end")).toBe("r/c");
    expect(lampStep(lines, "x/y", "end")).toBe("x/y");
    expect(lampMoveOf("ArrowDown")).toBe("down");
    expect(lampMoveOf("Enter")).toBeNull();
  });
});

describe("the header", () => {
  const window = { start: "22:00", end: "05:00", timeZone: "UTC" };
  it("says on shift, off shift, or reading the repositories", () => {
    const open = { openedAt: "2026-12-21T22:01:00Z", endedAt: null, scoutingSince: null, window };
    expect(
      shiftSentence(open, "2026-12-21T18:00:00Z", false, Date.parse("2026-12-21T23:21:30Z")),
    ).toBe("On shift since 22:01 UTC, 1 h 20 min so far.");
    const done = { ...open, endedAt: "2026-12-22T04:45:30Z" };
    expect(shiftSentence(done, null, true, 0)).toBe(
      "Off shift: worked 22:01 to 04:45 UTC, 6 h 44 min.",
    );
    const reading = { openedAt: null, endedAt: null, scoutingSince: null, window };
    expect(shiftSentence(reading, "2026-12-21T18:00:00Z", false, 0)).toBe(
      "Reading the repositories since 18:00 UTC. The shift opens at 22:00.",
    );
    expect(
      shiftSentence(
        { ...reading, window: { ...window, timeZone: "Europe/Berlin" } },
        "2026-12-21T18:00:00Z",
        false,
        0,
      ),
    ).toBe("Reading the repositories since 18:00 UTC. The shift opens at 22:00 Europe/Berlin.");
    expect(shiftSentence({ ...reading, window: null }, "2026-12-21T18:00:00Z", false, 0)).toBe(
      "Reading the repositories since 18:00 UTC.",
    );
    expect(shiftSentence(reading, null, false, 0)).toBe("Nothing has happened this night yet.");
    expect(durationWords(12 * 60_000)).toBe("12 min");
    expect(durationWords(-5)).toBe("0 min");
  });

  it("gives the spend with its estimate", () => {
    expect(spendWords({ usedUsd: 6.51, estimatedUsd: 0.4, capUsd: 40 })).toEqual({
      spend: "$6.51 of $40.00",
      estimate: "$0.40 of it estimated",
    });
    expect(spendWords({ usedUsd: 1, capUsd: null })).toEqual({
      spend: "$1.00, no cap set",
      estimate: null,
    });
  });

  it("says the durability in one line", () => {
    expect(durabilityLine({ kills: 3, journalHits: 41, stepsRunAgain: 0 })).toBe(
      "3 kills, 41 steps read from the journal, 0 run again.",
    );
    expect(durabilityLine({ kills: 0, journalHits: 41, stepsRunAgain: 0 })).toBe(
      "No crash this night. 41 steps read from the journal, 0 run again.",
    );
    expect(durabilityLine({ kills: 1, journalHits: 1, stepsRunAgain: 2 })).toBe(
      "1 kill, 1 step read from the journal, 2 run again.",
    );
  });
});

describe("the burn-down axis", () => {
  it("labels the start, midnight and the end in UTC", () => {
    const labels = axisLabels(
      [
        { ts: "2026-12-21T22:00:00Z", left: 4 },
        { ts: "2026-12-22T02:00:00Z", left: 1 },
      ],
      400,
    );
    expect(labels).toEqual([
      { x: 0, text: "22:00", kind: "start" },
      { x: 200, text: "00:00", kind: "midnight" },
      { x: 400, text: "02:00", kind: "end" },
    ]);
    expect(axisLabels([], 400)).toEqual([]);
    expect(axisLabels([{ ts: "2026-12-21T22:00:00Z", left: 1 }], 400)).toHaveLength(1);
  });
});

describe("the address and the log", () => {
  it("keeps the chosen module in the address", () => {
    expect(addressWith("?epoch=2026-12-21", { module: "o/r/g:a" })).toBe(
      "?epoch=2026-12-21&module=o%2Fr%2Fg%3Aa",
    );
    expect(addressWith("?epoch=2026-12-21&module=x", { module: null })).toBe("?epoch=2026-12-21");
    expect(addressWith("?module=x", { epoch: "2026-12-20", module: null })).toBe(
      "?epoch=2026-12-20",
    );
    expect(addressWith("?module=x", { module: null })).toBe("");
    expect(moduleFromAddress("?module=o%2Fr%2Fa")).toBe("o/r/a");
    expect(moduleFromAddress("?module=")).toBeNull();
    expect(moduleFromAddress("?module=a%0Ab")).toBeNull();
    expect(moduleFromAddress(`?module=${"a".repeat(301)}`)).toBeNull();
    expect(moduleFromAddress("")).toBeNull();
  });

  it("shows the plain lines, or every event when asked", () => {
    const event = {
      ts: "2026-12-21T22:01:00.000Z",
      agent: "controller",
      kind: "controller.heartbeat",
    };
    const quiet = { id: 1, event, plain: null };
    const merged = {
      id: 2,
      event: { ...event, kind: "module_merged" },
      plain: "22:01  gatekeeper  merged\nsecond",
    };
    const rows = [quiet, merged];
    expect(visibleLog(rows, false).map((r) => r.id)).toEqual([2]);
    expect(visibleLog(rows, true)).toHaveLength(2);
    expect(logText(merged, false)).toBe("22:01  gatekeeper  merged \u00B7 second");
    expect(logText(quiet, true)).toBe("22:01:00 controller controller.heartbeat");
    expect(webLink("https://x.test/pr/1")).toBe("https://x.test/pr/1");
    expect(webLink("javascript:alert(1)")).toBeNull();
    expect(webLink(undefined)).toBeNull();
  });
});
