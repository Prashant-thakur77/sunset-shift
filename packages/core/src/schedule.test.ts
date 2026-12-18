import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { readEvents } from "./events.js";
import { omegaCommand, omegaEnv } from "./omega.js";
import {
  acquireEpochLease,
  drainLimitMs,
  initSchedule,
  leaseFile,
  releaseEpochLease,
  SCHEDULE_FILE,
  type TickOptions,
  type TickResult,
  tick,
  tickMain,
} from "./schedule.js";
import { killAll, scratchDir, spawnTs, waitExit } from "./test-support/harness.js";

const night = { timezone: "UTC", start: "22:00", end: "05:00" };
const spec = {
  id: "sunset-night",
  name: "Sunset night",
  instructions: "Say the night is done.",
  model: "echo",
};

afterAll(() => killAll());

function project(name: string) {
  const dir = scratchDir(name);
  const home = join(dir, "omega-home");
  initSchedule(dir, { night, now: new Date("2026-09-22T12:00:00Z"), spec });
  return { dir, home };
}

describe("omega command", () => {
  it("falls back to omega on PATH and strips exporting variables", () => {
    expect(["omega", process.execPath]).toContain(omegaCommand().command);
    const env = omegaEnv(
      {
        PATH: "/bin",
        FI_API_KEY: "k",
        OTEL_EXPORTER_OTLP_ENDPOINT: "e",
        OMEGA_HOME: "h",
        OMEGA_STORE_KEY: "s",
      },
      "/home/x",
    );
    expect(env).toEqual({
      PATH: "/bin",
      OMEGA_STORE_KEY: "s",
      HOME: "/home/x",
      OMEGA_HOME: "/home/x/.omega",
      OMEGA_NO_UPDATE_CHECK: "1",
    });
  });
});

describe("initSchedule", () => {
  it("makes tonight due at the start of the night and refuses to overwrite", () => {
    const { dir } = project("schedule-init");
    const schedule = JSON.parse(readFileSync(join(dir, SCHEDULE_FILE), "utf8")) as {
      lastRunAt: string;
    };
    expect(schedule.lastRunAt).toBe("2026-09-21T22:00:00.000Z");
    expect(() => initSchedule(dir, { night, spec })).toThrow("already exists");
  });
});

describe("epoch lease", () => {
  it("is held by one live process and taken over from a dead one", () => {
    const file = leaseFile(scratchDir("lease"));
    expect(acquireEpochLease(file, "2026-09-22")).toEqual({ acquired: true });
    expect(acquireEpochLease(file, "2026-09-22")).toEqual({
      acquired: false,
      holder: { pid: process.pid, host: hostname() },
    });
    releaseEpochLease(file, "2026-09-22");
    expect(acquireEpochLease(file, "2026-09-22")).toEqual({ acquired: true });
    const db = new DatabaseSync(file);
    db.prepare("UPDATE leases SET pid = 999999999, proc_start = 'x'").run();
    db.close();
    // The dead holder's lease is taken over, and the caller is told who held it.
    expect(acquireEpochLease(file, "2026-09-22")).toEqual({
      acquired: true,
      tookOver: { pid: 999999999, host: hostname() },
    });
  });

  it("makes a second crew exit 0 saying who holds it", async () => {
    const { dir, home } = project("schedule-held");
    expect(acquireEpochLease(leaseFile(dir), "2026-09-22")).toEqual({ acquired: true });
    const exit = await waitExit(
      spawnTs("tick-child.ts", [dir, home, "2026-09-22T23:00:00Z", "normal"]),
    );
    expect(exit.code, exit.stderr).toBe(0);
    expect(exit.stdout).toContain(
      `epoch 2026-09-22 is held by pid ${process.pid} on ${hostname()}`,
    );
    releaseEpochLease(leaseFile(dir), "2026-09-22");
  }, 30_000);
});

describe("two ticks for one night", () => {
  const ran = (result: TickResult) => {
    if (result.status !== "ran") throw new Error(`expected a run, got ${result.message}`);
    return result;
  };

  it("produce one epoch", () => {
    const { dir, home } = project("schedule-twice");
    const first = ran(tick({ dir, home, night, now: new Date("2026-09-22T22:05:00Z") }));
    const second = ran(tick({ dir, home, night, now: new Date("2026-09-23T02:00:00Z") }));
    expect(first).toMatchObject({ epoch: "2026-09-22", queued: 1, exitCode: 0 });
    expect(first.runs).toHaveLength(1);
    expect(first.lastRunAt).toBe("2026-09-22T22:00:00.000Z");
    expect(second).toMatchObject({ epoch: "2026-09-22", queued: 0, alreadyQueued: 0, runs: [] });
  }, 120_000);

  it("produce one epoch when the first is killed between queueing and draining", async () => {
    const { dir, home } = project("schedule-killed");
    const killed = await waitExit(
      spawnTs("tick-child.ts", [dir, home, "2026-09-22T22:05:00Z", "die-after-queue"]),
    );
    expect(killed.signal, killed.stderr).toBe("SIGKILL");
    const second = ran(tick({ dir, home, night, now: new Date("2026-09-23T02:00:00Z") }));
    expect(second).toMatchObject({ epoch: "2026-09-22", queued: 0, alreadyQueued: 1, exitCode: 0 });
    expect(second.runs).toHaveLength(1);
    expect(second.runs[0]?.status).toBe("succeeded");
    expect(second.lastRunAt).toBe("2026-09-22T22:00:00.000Z");
    const third = ran(tick({ dir, home, night, now: new Date("2026-09-23T03:00:00Z") }));
    expect(third).toMatchObject({ queued: 0, alreadyQueued: 0, runs: [] });
    expect(new Set([...second.epochIds, ...third.epochIds]).size).toBeLessThanOrEqual(1);
  }, 120_000);
});

describe("omega call limits", () => {
  // A fake omega: `FAKE_MODE` picks which call is slow or which output is huge.
  const fake = `
import { readFileSync } from "node:fs";
const mode = process.env.FAKE_MODE;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (process.argv[2] === "durable-task") {
  if (mode === "slow-due") sleep(3000);
  process.stdout.write(JSON.stringify({ receipt: { records: [{ dueReason: "due", nextEpochId: "e1" }], counts: { due: 1, queued: 1, alreadyQueued: 0 } } }));
} else {
  if (mode === "slow-drain") sleep(1500);
  const schedule = JSON.parse(readFileSync("${SCHEDULE_FILE}", "utf8"));
  const run = { status: "succeeded", metadata: { durableTaskScheduleId: schedule.scheduleId, durableTaskEpochId: "e1", durableTaskScheduleDueState: { nextRunAt: "2026-09-23T22:00:00.000Z" } } };
  const pad = mode === "big-drain" ? "x".repeat(2.5 * 1024 * 1024) : "";
  process.stdout.write(JSON.stringify({ pad, worker: { runs: [run] } }));
}
`;

  function fakeTick(name: string, mode: string, extra: { commandTimeoutMs?: number } = {}) {
    const { dir, home } = project(name);
    const script = join(dir, "fake-omega.mjs");
    writeFileSync(script, fake);
    return () =>
      tick({
        dir,
        home,
        night,
        now: new Date("2026-09-22T22:05:00Z"),
        command: { command: process.execPath, args: [script] },
        env: { ...process.env, FAKE_MODE: mode },
        ...extra,
      });
  }

  it("bounds the drain by the window, not by commandTimeoutMs, while the other calls keep theirs", () => {
    const result = fakeTick("limits-drain", "slow-drain", { commandTimeoutMs: 300 })();
    expect(result).toMatchObject({ status: "ran", exitCode: 0, runs: [{ status: "succeeded" }] });
    expect(fakeTick("limits-due", "slow-due", { commandTimeoutMs: 300 })).toThrow("ETIMEDOUT");
  });

  it("reads a drain that prints more than 2 MiB of JSON completely", () => {
    const result = fakeTick("limits-big", "big-drain")();
    expect(result).toMatchObject({
      status: "ran",
      exitCode: 0,
      lastRunAt: "2026-09-23T22:00:00.000Z",
      runs: [{ epochId: "e1", status: "succeeded" }],
    });
  });
});

describe("drain limit", () => {
  const at = (iso: string) => new Date(iso);
  const HOUR = 3_600_000;

  it("is the time left in the window, across midnight", () => {
    expect(drainLimitMs("2026-09-22", night, at("2026-09-22T22:00:00Z"))).toBe(7 * HOUR);
    expect(drainLimitMs("2026-09-22", night, at("2026-09-23T02:00:00Z"))).toBe(3 * HOUR);
    expect(drainLimitMs("2026-09-22", night, at("2026-09-23T04:59:59.500Z"))).toBe(500);
  });

  it("is the time left in a same-day window", () => {
    const day = { timezone: "UTC", start: "01:00", end: "05:00" };
    expect(drainLimitMs("2026-09-22", day, at("2026-09-22T02:00:00Z"))).toBe(3 * HOUR);
    expect(drainLimitMs("2026-09-22", day, at("2026-09-22T12:00:00Z"))).toBeLessThan(0);
  });

  it("follows a time zone's DST change", () => {
    const ny = { timezone: "America/New_York", start: "22:00", end: "05:00" };
    // Clocks go back at 02:00 EDT on 2026-11-01: the night is an hour longer; it ends 10:00Z.
    expect(drainLimitMs("2026-10-31", ny, at("2026-11-01T04:00:00Z"))).toBe(6 * HOUR);
    expect(drainLimitMs("2026-10-31", ny, at("2026-11-01T02:00:00Z"))).toBe(8 * HOUR);
    // Clocks go forward at 02:00 EST on 2027-03-14: the night is an hour shorter; it ends 09:00Z.
    expect(drainLimitMs("2027-03-13", ny, at("2027-03-14T05:00:00Z"))).toBe(4 * HOUR);
  });

  it("is shortened by workerTimeoutMs and never extended", () => {
    const now = at("2026-09-23T02:00:00Z");
    expect(drainLimitMs("2026-09-22", night, now, 1000)).toBe(1000);
    expect(drainLimitMs("2026-09-22", night, now, 100 * HOUR)).toBe(3 * HOUR);
  });

  it("refuses a non-positive or non-finite workerTimeoutMs", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => drainLimitMs("2026-09-22", night, new Date(), bad)).toThrow("workerTimeoutMs");
    }
    const { dir, home } = project("limit-zero");
    const now = at("2026-09-22T23:00:00Z");
    expect(() => tick({ dir, home, night, now, workerTimeoutMs: 0 })).toThrow("workerTimeoutMs");
    expect(acquireEpochLease(leaseFile(dir), "2026-09-22")).toEqual({ acquired: true });
    releaseEpochLease(leaseFile(dir), "2026-09-22");
    expect(readEvents(join(dir, ".sunset")).map((e) => e.kind)).toEqual(["tick.failed"]);
  });
});

describe("tick against the end of the window", () => {
  const script = `
import { readFileSync, writeFileSync } from "node:fs";
if (process.argv[2] === "durable-task") {
  if (process.env.FAKE_MODE === "slow-due") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
  process.stdout.write(JSON.stringify({ receipt: { records: [{ dueReason: "due", nextEpochId: "e1" }], counts: { due: 1, queued: 1, alreadyQueued: 0 } } }));
} else {
  writeFileSync("worker.pid", String(process.pid));
  if (process.env.FAKE_MODE === "hang") setInterval(() => {}, 1000);
  else {
    const schedule = JSON.parse(readFileSync("${SCHEDULE_FILE}", "utf8"));
    process.stdout.write(JSON.stringify({ worker: { runs: [{ status: "succeeded", metadata: { durableTaskScheduleId: schedule.scheduleId, durableTaskEpochId: "e1" } }] } }));
  }
}
`;
  // The window ends at 22:06; each tick runs one second before that.
  const short = { timezone: "UTC", start: "22:00", end: "22:06" };
  const now = new Date("2026-09-22T22:05:59Z");

  function setup(name: string) {
    const { dir, home } = project(name);
    const file = join(dir, "fake-omega.mjs");
    writeFileSync(file, script);
    const run = (mode: string, extra: Partial<TickOptions> = {}) =>
      tick({
        dir,
        home,
        night: short,
        now,
        command: { command: process.execPath, args: [file] },
        env: { ...process.env, FAKE_MODE: mode },
        ...extra,
      });
    return { dir, run };
  }

  it("kills a hung worker at the end of the window, frees the lease and lets a second tick take it", () => {
    const { dir, run } = setup("window-hang");
    const started = Date.now();
    const first = run("hang");
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(first).toMatchObject({ status: "cut_short", epoch: "2026-09-22" });
    const pid = Number(readFileSync(join(dir, "worker.pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(readEvents(join(dir, ".sunset")).map((e) => e.kind)).toEqual(["tick.window_ended"]);
    const second = run("ok");
    expect(second).toMatchObject({ status: "ran", exitCode: 0, runs: [{ status: "succeeded" }] });
  }, 60_000);

  it("does not start the drain when no time is left, and says so as an event", () => {
    const { dir, run } = setup("window-over");
    const result = run("ok", { now: new Date("2026-09-22T23:00:00Z"), night: short });
    expect(result).toMatchObject({ status: "skipped" });
    expect(existsSync(join(dir, "worker.pid"))).toBe(false);
    expect(readEvents(join(dir, ".sunset")).map((e) => e.kind)).toEqual(["tick.skipped"]);
  });

  it("stops at workerTimeoutMs when that is shorter than the window", () => {
    const { dir, run } = setup("window-short");
    const started = Date.now();
    const result = run("hang", { now: new Date("2026-09-22T22:01:00Z"), workerTimeoutMs: 500 });
    expect(result).toMatchObject({ status: "cut_short", reason: "worker_timeout" });
    expect(result.message).toContain("workerTimeoutMs");
    expect(result.message).not.toContain("while the worker drained");
    expect(Date.now() - started).toBeLessThan(20_000);
    const events = readEvents(join(dir, ".sunset"));
    expect(events[0]?.data).toMatchObject({ reason: "worker_timeout", limitMs: 500 });
  }, 60_000);

  it("reports the window as the reason when it ends the worker", () => {
    const { dir, run } = setup("window-reason");
    const result = run("hang", { workerTimeoutMs: 600_000 });
    expect(result).toMatchObject({ status: "cut_short", reason: "window_ended" });
    expect(readEvents(join(dir, ".sunset"))[0]?.data).toMatchObject({ reason: "window_ended" });
  }, 60_000);

  it("subtracts the time due-run took and does not start the worker when none is left", () => {
    const { dir, run } = setup("window-slow-due");
    // due-run sleeps 1.5 s; the window has 1 s left at the start of the tick.
    const result = run("slow-due", { now: new Date("2026-09-22T22:05:59Z") });
    expect(result).toMatchObject({ status: "cut_short", reason: "window_ended" });
    expect(existsSync(join(dir, "worker.pid"))).toBe(false);
    const events = readEvents(join(dir, ".sunset"));
    expect(events.map((e) => e.kind)).toEqual(["tick.window_ended"]);
    expect(events[0]?.data).toMatchObject({ reason: "window_ended" });
  }, 60_000);
});

describe("tickMain", () => {
  it("prints usage for missing arguments", async () => {
    const lines: string[] = [];
    expect(await tickMain([], { out: (t) => lines.push(t), err: (t) => lines.push(t) })).toBe(2);
    expect(lines.join("")).toContain("usage");
  });

  it("reports a refused due-run as an error", () => {
    const { dir, home } = project("schedule-broken");
    writeFileSync(join(dir, SCHEDULE_FILE), "{");
    expect(() => tick({ dir, home, night, now: new Date("2026-09-22T23:00:00Z") })).toThrow(
      "due-run",
    );
  }, 60_000);
});
