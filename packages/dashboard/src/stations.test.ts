import type { CrewEvent, JsonObject } from "@sunset-shift/core";
import { CAUSES, causeOf, reasonCode } from "@sunset-shift/report";
import { describe, expect, it } from "vitest";
import {
  boardLines,
  type LogRow,
  lampGroups,
  lampLabel,
  lampRoom,
  logParts,
  type ModuleView,
  phoneNote,
} from "../public/logic.ts";
import {
  answeredCause,
  causeSentence,
  type ModuleEntry,
  mergeNeedOf,
  newTravel,
  STATION,
  STATIONS,
  stationOf,
  travelOn,
  wholeSentence,
} from "./night.js";

type Step = [string, JsonObject?];

/** The station of one module after these events, kinds as the crew writes them. */
function stationAfter(steps: readonly Step[]): { station: string; stops: string[] } {
  let travel = newTravel();
  for (const [kind, data] of steps) {
    const event: Pick<CrewEvent, "kind" | "data"> = data === undefined ? { kind } : { kind, data };
    travel = travelOn(travel, event);
  }
  return {
    station: STATIONS[stationOf(travel)] ?? "?",
    stops: [...travel.stops].toSorted((a, b) => a - b).map((s) => STATIONS[s] ?? "?"),
  };
}

const START: Step[] = [
  ["module_started", { pack: "java8-to-17", carried: false }],
  ["characterize_started", { baseCommit: "c0" }],
  // The Characterizer's own Tirion run, as on 20 December: still the Tests station.
  ["tirion.received", { key: "characterize-sunset-shift-fleet_cryptid-java-1ec1a960fe" }],
  ["characterize_done"],
];
const RECIPE: Step[] = [
  ["codemod_started", { pack: "java8-to-17", steps: 3 }],
  ["codemod_step_started"],
  ["codemod_step_done"],
  ["codemod_patch"],
];
const TIRION: Step[] = [
  ["attempt_started"],
  ["tirion.received", { key: "sunset-shift-fleet/cryptid-java:cryptid:cryptid-core" }],
  ["attempt_patch"],
];
const PR: Step[] = [
  ["gatekeeper.started"],
  ["gatekeeper.templates_pushed"],
  ["gatekeeper.pull_request", { prNumber: 12 }],
  ["gatekeeper.round", { round: 1, headSha: "h1" }],
];
const sonar = (status: string): Step => ["gatekeeper.check.sonar", { status, detail: "gate" }];
const gitar = (status: string): Step => ["gatekeeper.check.gitar", { status, detail: "review" }];

describe("the station of a module", () => {
  it("is the Yard when the module is only known", () => {
    expect(stationAfter([["module_queued"]]).station).toBe("Yard");
  });

  it("stops at Tests when the Characterizer ran and the module parked", () => {
    expect(stationAfter([...START, ["module_parked", { reason: "capture_failed: x" }]])).toEqual({
      station: "Tests",
      stops: ["Tests"],
    });
  });

  it("skips Tirion when the recipe was enough", () => {
    const result = stationAfter([
      ...START,
      ...RECIPE,
      ["module_codemod_only"],
      ...PR,
      sonar("passed"),
      gitar("passed"),
      ["gatekeeper.check.challenger", { status: "passed" }],
      ["module_merged"],
    ]);
    expect(result.station).toBe("Main");
    expect(result.stops).not.toContain("Tirion");
  });

  it("stops in Tirion", () => {
    expect(
      stationAfter([...START, ...RECIPE, ...TIRION, ["module_parked", { reason: "same_patch: a" }]])
        .station,
    ).toBe("Tirion");
  });

  it("stops at SonarQube when the gate failed or still waits", () => {
    expect(stationAfter([...START, ...RECIPE, ...TIRION, ...PR, sonar("failed")]).station).toBe(
      "SonarQube",
    );
    expect(
      stationAfter([...START, ...PR, ["gatekeeper.sonar.waiting"], ["gatekeeper.gitar.waiting"]])
        .station,
    ).toBe("SonarQube");
  });

  it("stops at Gitar when SonarQube passed and Gitar failed", () => {
    expect(
      stationAfter([...START, ...RECIPE, ...TIRION, ...PR, gitar("failed"), sonar("passed")])
        .station,
    ).toBe("Gitar");
  });

  it("stops at the Challenger when it refused", () => {
    expect(
      stationAfter([
        ...START,
        ...TIRION,
        ...PR,
        sonar("passed"),
        gitar("passed"),
        ["gatekeeper.check.challenger", { status: "failed" }],
        ["module_refused", { reason: "test_count_dropped" }],
      ]).station,
    ).toBe("Challenger");
  });

  it("reaches Main when merged", () => {
    expect(stationAfter([...START, ...TIRION, ["module_merged"]]).station).toBe("Main");
  });

  it("goes straight to where it stands when carried over with an open pull request", () => {
    expect(stationAfter([["gatekeeper.started"], ...PR.slice(1), sonar("passed")])).toEqual({
      station: "SonarQube",
      stops: ["Pull request", "SonarQube"],
    });
  });

  it("starts again after a crash: only the events since the last module_started count", () => {
    expect(
      stationAfter([...START, ...RECIPE, ...TIRION, ...PR, sonar("failed"), ...START]).station,
    ).toBe("Tests");
  });

  it("names the nine stations in order", () => {
    expect(STATIONS).toHaveLength(STATION.main + 1);
    expect(STATIONS[STATION.sonar]).toBe("SonarQube");
  });
});

function view(module: string, state: ModuleView["state"], station: number, cause = ""): ModuleView {
  return {
    repo: "sunset-shift-fleet/cryptid-java",
    module,
    state,
    reason: cause === "" ? null : cause,
    cause: cause === "" ? null : cause,
    dependencies: [],
    pullRequest: null,
    attempts: 1,
    station,
  };
}

describe("the board", () => {
  it("orders lines by lane, then by the furthest station, then by name", () => {
    const at = (repo: string, station: number): ModuleView => ({
      ...view("m", "parked", station, "Gitar asked for changes"),
      repo,
    });
    const { lines } = boardLines(
      [at("o/a-early", 1), at("o/b-far", 6), at("o/c-far", 6), at("o/d-mid", 4)],
      null,
      new Set(),
    );
    expect(lines.map((l) => l.name)).toEqual(["b-far", "c-far", "d-mid", "a-early"]);
  });

  it("stands modules side by side, and counts them per lane when they would touch the next", () => {
    const four = ["a", "b", "c", "d"].map((m) => view(m, "parked", 5, "x"));
    const merged = view("e", "merged", 8);
    expect(lampGroups([...four, merged], 4).map((g) => g.kind)).toEqual([
      "lamp",
      "lamp",
      "lamp",
      "lamp",
      "lamp",
    ]);
    const grouped = lampGroups([...four, view("f", "refused", 5, "y"), merged], 2);
    expect(
      grouped.map((g) => (g.kind === "count" ? `${g.lane}:${g.modules.length}` : "lamp")),
    ).toEqual(["refused:1", "parked:4", "lamp"]);
    // 600 px of track, 75 px between stations: two lamps of 24 px fit, a third would touch.
    expect(lampRoom(600, 24, 4)).toBe(2);
    expect(lampRoom(0, 24, 4)).toBe(1);
  });

  it("says where a lamp is parked, and starts the phone note with the station", () => {
    expect(lampLabel(view("cryptid-core", "parked", 5, "SonarQube's quality gate failed"))).toBe(
      "cryptid-core, parked at SonarQube, SonarQube's quality gate failed",
    );
    expect(phoneNote({ note: "Gitar asked for changes", noteStation: 5 })).toBe(
      "SonarQube \u00B7 Gitar asked for changes",
    );
  });
});

describe("words", () => {
  const CODES = [
    "gitar_blocking",
    "sonar_gate_failed",
    "sonar_gate_failed, gitar_blocking",
    "test_count_dropped",
    "release_gate_failed",
    "vortex_unresolved",
    "required_check_not_passed: sonar",
    "head_kept_moving",
    "challenge_mode_mismatch",
    "flaky_rerun_spent: the flaky rerun failed again",
    "approval_denied: a person refused the merge",
    "environment: retries are spent",
    "budget_refused: the budget refused the work",
    "the codemod changed 85 test file(s); with them restored the module does not compile",
    "codemod step upgrade-to-java17 failed: exit 1; end of Maven's output: x",
    "awaiting merge of test pull request 1",
    "Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:2.12.4:test (t) on project x: y",
  ];

  it("gives every code the crew writes a sentence, in the report too", () => {
    for (const reason of CODES) {
      const code = causeOf(reason);
      expect(Object.hasOwn(CAUSES, code), reason).toBe(true);
      const sentence = causeSentence(reason, "parked");
      expect(sentence).not.toContain("_");
      expect(sentence.endsWith("\u2026")).toBe(false);
    }
    expect(causeSentence("gitar_blocking", "refused")).toBe("Gitar asked for changes");
    expect(reasonCode("waiting for approval")).toBe("other");
    expect(causeSentence("weird_code: x", "parked")).toBe("Weird code");
  });

  it("never cuts a sentence", () => {
    expect(wholeSentence("One. Two that goes on\u2026")).toBe("One");
    expect(wholeSentence("short")).toBe("short");
    expect(wholeSentence("no clause\u2026")).not.toContain("\u2026");
  });

  it("says what a person answered", () => {
    expect(answeredCause("approved")).toBe("Approved, merges on the next run");
    expect(answeredCause("rejected")).toBe("Refused by a person");
    expect(answeredCause("pending")).toBeNull();
  });

  it("lists a pull request awaiting a person, with its link", () => {
    const entry = {
      repo: "sunset-shift-fleet/cryptid-java",
      module: "cryptid:cryptid-core",
      state: "parked",
      reason: "awaiting merge of test pull request 1",
    } as ModuleEntry;
    expect(mergeNeedOf(entry)).toEqual([
      {
        repo: "sunset-shift-fleet/cryptid-java",
        module: "cryptid:cryptid-core",
        pullRequest: "1",
        url: "https://github.com/sunset-shift-fleet/cryptid-java/pull/1",
      },
    ]);
    expect(mergeNeedOf({ ...entry, reason: "same_patch: x" })).toEqual([]);
    expect(mergeNeedOf({ ...entry, repo: "local" })[0]?.url).toBeNull();
  });

  it("shortens a log line: no owner, time and agent apart", () => {
    const row: LogRow = {
      id: 1,
      event: {
        ts: "2026-12-21T22:01:00.000Z",
        agent: "controller",
        kind: "module_started",
        repo: "sunset-shift-fleet/cryptid-java",
        module: "cryptid:cryptid-core",
      },
      plain:
        "22:01:00  controller  sunset-shift-fleet/cryptid-java cryptid:cryptid-core: started, attempt 1",
    };
    expect(logParts(row, false)).toEqual({
      time: "22:01:00",
      agent: "controller",
      text: "cryptid-java cryptid-core: started, attempt 1",
    });
    expect(logParts(row, true).text).toBe("module_started cryptid-java cryptid-core");
  });
});
