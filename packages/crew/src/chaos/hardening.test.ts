import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, appendJsonLine } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { monkeyAlive, startMonkey } from "../cli.js";
import { realSystem } from "./monkey.js";
import type { RemoteState } from "./remote-state.js";
import { buildReport, formatReport, reportCsv, reportMain } from "./report.js";

const EPOCH = "2026-09-22";
const none: RemoteState = { writes: async () => [] };

/** A run folder with the given kills (`target`, kill time, pid) and crew events (`kind`, time, pid). */
function run(
  name: string,
  kills: [string, string, number | null][],
  events: [string, string, number?][],
) {
  const root = scratchDir(name);
  const runs = join(root, "runs");
  const runDir = join(runs, EPOCH);
  mkdirSync(runDir, { recursive: true });
  for (const [i, [target, ts, pid]] of kills.entries()) {
    appendJsonLine(join(runDir, "chaos.jsonl"), {
      ts,
      seed: 5,
      n: i + 1,
      target,
      pid,
      crew_step: null,
      ...(pid === null ? { skipped: "no lease" } : {}),
    });
  }
  for (const [kind, ts, pid] of events) {
    appendEvent(runDir, {
      ts,
      epoch: EPOCH,
      agent: "controller",
      kind,
      ...(pid === undefined ? {} : { data: { pid } }),
    });
  }
  return { root, runs, runDir };
}

describe("restart time", () => {
  it("ignores events the dying crew wrote and takes the start of another pid", async () => {
    const { runDir } = run(
      "restart pid",
      [["crew", "2026-09-22T23:00:10.000Z", 100]],
      [
        ["controller.heartbeat", "2026-09-22T23:00:10.500Z"],
        ["controller.started", "2026-09-22T23:00:11.000Z", 100],
        ["controller.started", "2026-09-22T23:00:15.000Z", 200],
      ],
    );
    const report = await buildReport(runDir, none);
    expect(report.rows[0]?.restartSeconds).toBe(5);
  });

  it("leaves the field empty for a Tirion kill and when no crew started again", async () => {
    const { runDir } = run(
      "restart none",
      [
        ["tirion", "2026-09-22T23:00:10.000Z", 7],
        ["crew", "2026-09-22T23:00:20.000Z", 100],
      ],
      [["controller.started", "2026-09-22T23:00:12.000Z", 200]],
    );
    const report = await buildReport(runDir, none);
    expect(report.rows.map((r) => r.restartSeconds)).toEqual([null, null]);
    expect(formatReport(EPOCH, report)).toContain("no restart seen");
    const lines = reportCsv(report).split("\n");
    expect(lines[1]).toBe("1,5,tirion,none,before,,0,0");
    expect(lines[2]).toBe("2,5,crew,none,before,,0,1");
  });
});

describe("report csv without a landed kill", () => {
  it("writes a summary row with the repeats and lost", async () => {
    const { runDir } = run("csv none", [["crew", "2026-09-22T23:00:10.000Z", null]], []);
    const repeated: RemoteState = {
      writes: async () => [
        { kind: "comment", key: "a" },
        { kind: "comment", key: "a" },
      ],
    };
    const report = await buildReport(runDir, repeated);
    expect(reportCsv(report).split("\n")[1]).toBe("0,5,none,none,none,,1,1");
    const empty = await buildReport(run("csv empty", [], []).runDir, none);
    expect(reportCsv(empty).split("\n")[1]).toBe("0,,none,none,none,,0,1");
  });
});

describe("reportMain without a repository", () => {
  it("refuses, naming --repos and config/roster.yml", async () => {
    const { root, runs } = run("report norepos", [], []);
    const err: string[] = [];
    const code = await reportMain(["--runs-dir", runs, "--epoch", EPOCH], {
      out: () => undefined,
      err: (t) => err.push(t),
      env: { GITHUB_TOKEN: "x" },
      root,
    });
    expect(code).toBe(1);
    expect(err.join()).toContain("--repos");
    expect(err.join()).toContain("config/roster.yml");
  });
});

describe("monkeyAlive", () => {
  const ok = () => undefined;

  it("is false for a pid that is gone", () => {
    expect(
      monkeyAlive(1, {
        alive: () => {
          throw new Error("gone");
        },
      }),
    ).toBe(false);
    expect(monkeyAlive(2_000_000_000)).toBe(false);
    expect(monkeyAlive(process.pid)).toBe(false);
  });

  it("checks the command line from /proc, then from ps when there is no /proc", () => {
    expect(monkeyAlive(1, { alive: ok, proc: () => "node\0monkey.ts" })).toBe(true);
    expect(monkeyAlive(1, { alive: ok, proc: () => "vim\0notes" })).toBe(false);
    const noProc = () => {
      throw new Error("no /proc");
    };
    expect(monkeyAlive(1, { alive: ok, proc: noProc, ps: () => "node monkey.ts {}" })).toBe(true);
    expect(monkeyAlive(1, { alive: ok, proc: noProc, ps: () => "vim notes" })).toBe(false);
    expect(
      monkeyAlive(1, {
        alive: ok,
        proc: noProc,
        ps: () => {
          throw new Error("no ps");
        },
      }),
    ).toBe(false);
  });

  it("asks the real ps when /proc is unavailable", () => {
    const noProc = () => {
      throw new Error("no /proc");
    };
    expect(monkeyAlive(process.pid, { proc: noProc })).toBe(false);
  });
});

describe("startMonkey and realSystem", () => {
  it("refuses when monkey.ts is not installed", () => {
    const root = scratchDir("no monkey");
    expect(() =>
      startMonkey({ seed: 1, epoch: EPOCH, runDir: join(root, "r"), repoRoot: root, env: {} }),
    ).toThrow(/not installed/);
  });

  it("lists the processes below a parent with the fixed PATH", () => {
    expect(realSystem.descendants(process.ppid)).toContain(process.pid);
  });
});
