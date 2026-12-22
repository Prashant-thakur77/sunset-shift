import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectFacts } from "./facts.js";
import { scoutingSinceOf } from "./facts-extra.js";
import {
  estimatedUsdOf,
  repoFaultsOf,
  SUPERVISE_LOG_FILE,
  supervisorExitsOf,
  unstartedSessionsOf,
} from "./facts-machine.js";
import {
  renderAll,
  repoFaultLine,
  supervisorLine,
  templateSummary,
  unstartedLine,
} from "./render.js";
import { at, EPOCH, emit, event, makeNight, sourcesFor, spend } from "./test-support/fixtures.js";

const render = (night: ReturnType<typeof makeNight>) => {
  const facts = collectFacts(EPOCH, sourcesFor(night));
  return { facts, ...renderAll(facts, templateSummary(facts)) };
};

describe("the greeting's scouting time", () => {
  const scout = at("17:50", event("scout_done", "r", undefined, {}));
  const planned = at("22:01", event("controller.planned", undefined, undefined, { modules: 1 }));
  const end = at("00:14", event("controller.night_ended", undefined, undefined, {}));

  it("names when scouting began before the night's start", () => {
    expect(scoutingSinceOf([scout, planned, end])).toBe("17:50");
    expect(scoutingSinceOf([planned, end])).toBeNull();
    expect(scoutingSinceOf([scout, end])).toBeNull();
    expect(scoutingSinceOf([])).toBeNull();
  });

  it("says so after the shift's window in every version", () => {
    const night = makeNight();
    emit(night, scout, planned, end);
    const { text, markdown, html, chat } = render(night);
    const window = "While you slept (22:01 to 00:14 UTC; scouting from 17:50)";
    expect(text).toContain(window);
    expect(markdown).toContain(window);
    expect(html).toContain(window);
    expect(chat).toContain(window);
  });
});

describe("supervisor restarts", () => {
  const log = [
    "2026-12-22T01:00:00Z start: pnpm sunset night",
    "2026-12-22T02:00:00Z exit: code 134",
    "2026-12-22T02:00:00Z restart 1 of 5 allowed in 60 minutes",
    "2026-12-22T02:00:05Z start: pnpm sunset night",
    "2026-12-22T03:00:00Z exit: code 1",
    "garbage exit: code 9",
    "2026-12-22T03:00:00Z exit: code nine",
    "2026-12-22T03:30:00Z exit: code 134",
    "2026-12-22T04:46:19Z exit: code 0",
  ];

  it("counts the exits that were not code 0 and ignores unreadable lines", () => {
    const night = makeNight();
    writeFileSync(join(night.runDir, SUPERVISE_LOG_FILE), `${log.join("\n")}\n`);
    expect(supervisorExitsOf(night.runDir, [])).toEqual({
      stopped: 3,
      aborted: 2,
      outOfMemory: false,
    });
    expect(supervisorExitsOf(night.runDir, ["FATAL ERROR: JavaScript heap out of memory"])).toEqual(
      { stopped: 3, aborted: 2, outOfMemory: true },
    );
  });

  it("calls code 134 out of memory only when a log says so", () => {
    expect(supervisorLine({ stopped: 3, aborted: 2, outOfMemory: true })).toBe(
      "The crew's process stopped 3 times and the supervisor started it again; 2 of them ran out of memory (exit code 134).",
    );
    expect(supervisorLine({ stopped: 3, aborted: 2, outOfMemory: false })).toBe(
      "The crew's process stopped 3 times and the supervisor started it again; 2 of them aborted (exit code 134).",
    );
    expect(supervisorLine({ stopped: 1, aborted: 0, outOfMemory: false })).toBe(
      "The crew's process stopped 1 time and the supervisor started it again.",
    );
  });

  it("says it in What went wrong, from the log file", () => {
    const night = makeNight();
    writeFileSync(
      join(night.runDir, SUPERVISE_LOG_FILE),
      `${[...log, "2026-12-22T03:30:00Z note: out of memory"].join("\n")}\n`,
    );
    const { facts, text, markdown, html } = render(night);
    expect(facts.supervisor.source).toContain(SUPERVISE_LOG_FILE);
    const line = "2 of them ran out of memory (exit code 134).";
    for (const out of [text, markdown, html]) expect(out).toContain(line);
    expect(facts.greeting.wentWrong.value).toBe(1);
  });

  it("changes nothing without the file", () => {
    const night = makeNight();
    const { facts, text } = render(night);
    expect(facts.supervisor.value).toBeNull();
    expect(text).not.toContain("supervisor");
    expect(facts.greeting.wentWrong.value).toBe(0);
  });
});

describe("sessions that never started", () => {
  const error = (hhmm: string, key: string, module: string, message: string) =>
    at(hhmm, event("tirion.error", "acme/shop", module, { key, message }));

  it("counts errors with no session of the same key", () => {
    const events = [
      error("22:10", "k1", "a", "spawn tirion ENOENT\nat line 2"),
      at("22:20", event("tirion.session", "acme/shop", "b", { key: "k2", sessionId: "s" })),
      error("22:30", "k2", "b", "crashed after start"),
      error("23:40", "k3", "c", "spawn tirion ENOENT"),
      at("23:50", event("tirion.error", "acme/shop", "d", { message: "no key" })),
    ];
    const parked = new Set(["a"]);
    expect(unstartedSessionsOf(events, (_, m) => parked.has(m))).toEqual({
      count: 2,
      first: "22:10",
      last: "23:40",
      parked: 1,
      message: "spawn tirion ENOENT",
    });
    expect(unstartedSessionsOf(events.slice(1, 3), () => false)).toBeNull();
  });

  it("words the line for one and for several", () => {
    expect(unstartedLine({ count: 1, first: "22:10", last: "22:10", parked: 0, message: "" })).toBe(
      "1 Tirion session never started (at 22:10), a fault of the machine and not of the modules; no module was parked because of it.",
    );
    expect(
      unstartedLine({ count: 3, first: "22:10", last: "23:40", parked: 2, message: "boom" }),
    ).toBe(
      "3 Tirion sessions never started (from 22:10 to 23:40), a fault of the machine and not of the modules; 2 modules were parked because of it. Tirion said: boom",
    );
  });

  it("says it in What went wrong with the modules it parked", () => {
    const night = makeNight();
    emit(
      night,
      error("22:10", "k1", "a", "spawn tirion ENOENT"),
      at("22:11", event("module_parked", "acme/shop", "a", { reason: "tirion failed" })),
    );
    const { facts, text, markdown, html } = render(night);
    expect(facts.unstarted.value?.parked).toBe(1);
    const line = "1 Tirion session never started (at 22:10)";
    for (const out of [text, markdown, html]) expect(out).toContain(line);
  });

  it("says nothing when every session started", () => {
    const night = makeNight();
    emit(night, at("22:20", event("tirion.session", "acme/shop", "b", { key: "k2" })));
    expect(render(night).facts.unstarted.value).toBeNull();
  });
});

describe("repositories the machine could not clone", () => {
  const failed = (repo: string, message: string) =>
    event("scout.failed", repo, undefined, { message });

  it("names each repository whose last scouting failed, with its reason", () => {
    const timeout = "git clone failed: time limit of 10 minutes reached";
    expect(
      repoFaultsOf([
        failed("z/big", timeout),
        failed("a/net", "git clone failed: Could not resolve host\nmore"),
        failed("m/again", "boom"),
        event("scout.reused", "m/again", undefined, {}),
        event("scout_done", "ok/repo", undefined, {}),
        event("scout.failed", "q/none", undefined, {}),
      ]),
    ).toEqual([
      { repo: "a/net", reason: "git clone failed: Could not resolve host" },
      { repo: "q/none", reason: "" },
      { repo: "z/big", reason: timeout },
    ]);
    expect(repoFaultsOf([])).toEqual([]);
  });

  it("words the line for one and for several", () => {
    expect(repoFaultLine([{ repo: "a/b", reason: "x" }])).toBe(
      "1 repository could not be cloned or scouted, a fault of the machine and not of the repository; none of its modules ran: a/b (x).",
    );
    expect(
      repoFaultLine([
        { repo: "a/b", reason: "" },
        { repo: "c/d", reason: "y" },
      ]),
    ).toBe(
      "2 repositories could not be cloned or scouted, a fault of the machine and not of the repository; none of their modules ran: a/b; c/d (y).",
    );
  });

  it("says it in What went wrong of the Morning Report", () => {
    const night = makeNight();
    emit(
      night,
      at("22:05", failed("acme/big", "git clone failed: time limit of 10 minutes reached")),
    );
    const { facts, text, markdown, html } = render(night);
    expect(facts.repoFaults.value.map((f) => f.repo)).toEqual(["acme/big"]);
    for (const out of [text, markdown, html]) {
      expect(out).toContain("1 repository could not be cloned or scouted");
      expect(out).toContain("time limit of 10 minutes reached");
    }
  });
});

describe("estimated spend", () => {
  it("sums only the settlements marked estimated", () => {
    const settled = (usd: number | string, estimated: boolean) =>
      event("tirion.settled", "acme/shop", "a", { usd, estimated });
    expect(
      estimatedUsdOf([
        settled(20, true),
        settled(6, true),
        settled(6.51, false),
        settled("x", true),
        event("tirion.settled", "acme/shop", "a"),
      ]),
    ).toBe(26);
    expect(estimatedUsdOf([])).toBe(0);
  });

  it("splits the cost line into measured and estimated", async () => {
    const night = makeNight();
    // The fixture's caps are $25, so the night stays below them.
    await spend(night, EPOCH, 22.51);
    emit(night, event("tirion.settled", "acme/shop", "a", { usd: 16, estimated: true }));
    const { text, markdown, html, chat } = render(night);
    const line =
      "Spent $22.51, of which $16.00 is an estimate for sessions that reported no cost and $6.51 is measured";
    for (const out of [text, markdown, html]) expect(out).toContain(line);
    expect(chat).toContain("($16.00 of it estimated)");
  });

  it("keeps the cost line as it was without an estimate", async () => {
    const night = makeNight();
    await spend(night, EPOCH, 6.51);
    const { text, chat } = render(night);
    expect(text).not.toContain("estimate");
    expect(chat).not.toContain("estimated");
  });
});
