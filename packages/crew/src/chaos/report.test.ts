import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, appendJsonLine } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { type LiveChild, liveKillPoint, runLive } from "./live.js";
import {
  countRepeats,
  fakeRemoteState,
  findRepeats,
  githubRemoteState,
  markersOf,
  type RemoteState,
} from "./remote-state.js";
import { buildReport, formatReport, reportCsv, reportMain, rosterRepos } from "./report.js";

const EPOCH = "2026-09-22";

/** A night's run folder with one kill at `killTs` and the crew's events around it. */
function night(name: string, ended = true) {
  const root = scratchDir(name);
  const runs = join(root, "runs");
  const runDir = join(runs, EPOCH);
  mkdirSync(runDir, { recursive: true });
  const ev = (ts: string, kind: string, agent = "gatekeeper") =>
    appendEvent(runDir, { ts, epoch: EPOCH, agent: agent as "gatekeeper", kind });
  ev("2026-09-22T23:00:00.000Z", "effect.performed");
  appendJsonLine(join(runDir, "chaos.jsonl"), {
    ts: "2026-09-22T23:00:01.000Z",
    seed: 7,
    n: 1,
    target: "crew",
    pid: 123,
    crew_step: { ts: "2026-09-22T23:00:00.000Z", agent: "gatekeeper", kind: "effect.performed" },
  });
  appendJsonLine(join(runDir, "chaos.jsonl"), {
    ts: "2026-09-22T23:00:02.000Z",
    seed: 7,
    n: 2,
    target: "tirion",
    pid: null,
    skipped: "no Tirion worker is running",
    crew_step: null,
  });
  ev("2026-09-22T23:00:04.500Z", "controller.started", "controller");
  if (ended) ev("2026-09-22T23:00:09.000Z", "controller.night_ended", "controller");
  return { root, runs, runDir };
}

const state = (...writes: [string, string][]): RemoteState => ({
  writes: async () => writes.map(([kind, key]) => ({ kind: kind as "comment", key })),
});

describe("repeat counting", () => {
  it("counts the copies beyond the first, per kind and key", () => {
    const writes = [
      { kind: "pull_request" as const, key: "a" },
      { kind: "pull_request" as const, key: "a" },
      { kind: "pull_request" as const, key: "a" },
      { kind: "comment" as const, key: "a" },
      { kind: "approval_request" as const, key: "m" },
    ];
    expect(countRepeats(writes)).toBe(2);
    expect(findRepeats(writes)).toEqual([{ kind: "pull_request", key: "a", copies: 3 }]);
  });

  it("finds markers in a body without a regular expression", () => {
    expect(markersOf("text\n\n<!-- one -->\nmore <!-- two --> and <!-- open")).toEqual([
      "one",
      "two",
    ]);
  });

  it("reads the fake remote's request log (POSTs only)", async () => {
    const dir = scratchDir("remote state");
    const log = join(dir, "log.jsonl");
    appendFileSync(log, `${JSON.stringify({ method: "POST", key: "k" })}\n`);
    appendFileSync(log, `${JSON.stringify({ method: "GET", key: "k" })}\n`);
    appendFileSync(log, `${JSON.stringify({ method: "POST", key: "k" })}\n`);
    expect(countRepeats(await fakeRemoteState(log).writes())).toBe(1);
    expect(await fakeRemoteState(join(dir, "none")).writes()).toEqual([]);
  });

  it("reads GitHub pull requests, their comments and the approval inbox", async () => {
    const remote = githubRemoteState(
      [
        {
          listPullRequests: async () => [
            { number: 1, body: "x\n\n<!-- m1 -->" },
            { number: 2, body: "y\n\n<!-- m1 -->" },
          ],
          issueComments: async (n) =>
            n === 1 ? [{ body: "<!-- c1 -->" }, { body: "<!-- c1 -->" }] : [],
        },
      ],
      async () => [
        { callId: "k", toolName: "merge" },
        { callId: "k", toolName: "merge" },
      ],
    );
    expect(findRepeats(await remote.writes()).map((r) => [r.kind, r.key, r.copies])).toEqual([
      ["approval_request", "merge:k", 2],
      ["comment", "c1", 2],
      ["pull_request", "m1", 2],
    ]);
  });
});

describe("buildReport and reportMain", () => {
  it("joins kills with events: step hit, restart time, skipped kills", async () => {
    const { runDir } = night("report join");
    const report = await buildReport(runDir, state());
    expect(report.rows[0]).toMatchObject({
      n: 1,
      step: "gatekeeper:effect.performed",
      moment: "after",
      restartSeconds: 3.5,
    });
    expect(report.rows[1]?.skipped).toContain("no Tirion");
    expect(report.nightEnded).toBe(true);
    const text = formatReport(EPOCH, report);
    expect(text).toContain(
      "kill 1: crew pid 123, hit gatekeeper:effect.performed, restart after 3.5 s",
    );
    expect(text).toContain("kill 2: tirion skipped");
    expect(text).toContain("repeated side effects            0");
    expect(reportCsv(report)).toBe(
      "n,seed,target,step,moment,recover_s,repeated,lost\n1,7,crew,gatekeeper:effect.performed,after,3.5,0,0\n",
    );
  });

  it("counts a duplicated write in the remote's state as a repeat and exits 1", async () => {
    const { root, runs } = night("report dup");
    const out: string[] = [];
    const err: string[] = [];
    const code = await reportMain(["--runs-dir", runs, "--epoch", EPOCH], {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      root,
      remote: state(["pull_request", "k1"], ["pull_request", "k1"]),
    });
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("repeated pull_request k1: 2 copies");
    expect(out.join("\n")).toContain("repeated side effects            1");
    expect(readFileSync(join(root, "results", `chaos-night-${EPOCH}.csv`), "utf8")).toContain(
      "after,3.5,1,0",
    );
  });

  it("exits 0 with no repeats, and marks a night that never ended as lost", async () => {
    const { root, runs } = night("report ok", false);
    const out: string[] = [];
    const code = await reportMain(["--runs-dir", runs, "--epoch", EPOCH], {
      out: (t) => out.push(t),
      err: () => undefined,
      root,
      remote: state(["pull_request", "k1"]),
    });
    expect(code).toBe(0);
    expect(readFileSync(join(root, "results", `chaos-night-${EPOCH}.csv`), "utf8")).toContain(
      "after,3.5,0,1",
    );
  });

  it("reads a fake request log given by --remote-log, and refuses bad arguments", async () => {
    const { root, runs } = night("report log");
    const log = join(root, "remote.jsonl");
    writeFileSync(log, `${JSON.stringify({ method: "POST", key: "k" })}\n`.repeat(2));
    const run = (args: string[]) => {
      const err: string[] = [];
      return reportMain(args, { out: () => undefined, err: (t) => err.push(t), root }).then(
        (code) => ({ code, err: err.join() }),
      );
    };
    expect((await run(["--runs-dir", runs, "--epoch", EPOCH, "--remote-log", log])).code).toBe(1);
    expect((await run(["--runs-dir", runs])).code).toBe(2);
    expect((await run(["--epoch", EPOCH])).code).toBe(2);
    const noToken = await reportMain(["--runs-dir", runs, "--epoch", EPOCH, "--repos", "a/b"], {
      out: () => undefined,
      err: () => undefined,
      env: {},
      root,
    });
    expect(noToken).toBe(1);
  });

  it("names a missing token and reads the roster", async () => {
    const { root, runs } = night("report token");
    const err: string[] = [];
    await reportMain(["--runs-dir", runs, "--epoch", EPOCH, "--repos", "a/b"], {
      out: () => undefined,
      err: (t) => err.push(t),
      env: {},
      root,
    });
    expect(err.join()).toContain("GITHUB_TOKEN is not set");
    expect(rosterRepos(root)).toEqual([]);
    mkdirSync(join(root, "config"));
    writeFileSync(
      join(root, "config", "roster.yml"),
      "repos:\n  - repo: acme/x\n    packs: [java17]\n",
    );
    expect(rosterRepos(root)).toEqual(["acme/x"]);
  });
});

describe("runLive", () => {
  /** A fake night child: writes `count` events, then waits for its kill or ends. */
  function fakeStart(runDirOf: (runsDir: string) => string, plan: { runs: number }) {
    return (runsDir: string): LiveChild => {
      plan.runs += 1;
      const first = plan.runs === 1;
      const runDir = runDirOf(runsDir);
      const at = (kind: string, key?: string) =>
        appendEvent(runDir, {
          ts: new Date().toISOString(),
          epoch: EPOCH,
          agent: "gatekeeper",
          kind,
          ...(key === undefined ? {} : { data: { key } }),
        });
      let done: (code: number | null) => void = () => undefined;
      const closed = new Promise<number | null>((resolve) => {
        done = resolve;
      });
      if (first) {
        at("effect.performed", "k1");
        at("agent.step");
        at("agent.step");
      } else {
        at("effect.reused", "k1");
        at("effect.performed", "k2");
        at("controller.night_ended");
        done(0);
      }
      return { killGroup: () => done(null), closed };
    };
  }

  it("kills once, restarts, and counts steps from the events and repeats from the remote", async () => {
    const home = scratchDir("live run");
    const plan = { runs: 0 };
    const result = await runLive({
      seed: 3,
      repo: "acme/x",
      epoch: EPOCH,
      env: { SUNSET_HOME: home },
      remote: state(["pull_request", "k1"], ["pull_request", "k2"]),
      start: fakeStart((runsDir) => join(runsDir, EPOCH), plan),
      pollMs: 5,
      killAfterEvents: 3,
    });
    expect(plan.runs).toBe(2);
    expect(result).toMatchObject({
      stepsFinished: 1,
      stepsFromJournal: 1,
      finishedAgain: 0,
      repeated: 0,
      lost: 0,
      stepResumed: "gatekeeper:effect.reused",
    });
  });

  it("fails when the night ends before the kill point", async () => {
    const home = scratchDir("live early");
    await expect(
      runLive({
        seed: 1,
        repo: "acme/x",
        epoch: EPOCH,
        env: { SUNSET_HOME: home },
        remote: state(),
        start: () => ({ killGroup: () => undefined, closed: Promise.resolve(0) }),
        pollMs: 5,
        killAfterEvents: 50,
      }),
    ).rejects.toThrow(/ended before 50 events/);
  });

  it("derives the kill point from the seed", () => {
    expect(liveKillPoint(5)).toBe(liveKillPoint(5));
    expect(liveKillPoint(5)).toBeGreaterThanOrEqual(8);
    expect(liveKillPoint(5)).toBeLessThanOrEqual(60);
  });
});
