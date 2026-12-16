import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { omegaCommand, omegaEnv } from "./omega.js";
import {
  acquireEpochLease,
  initSchedule,
  leaseFile,
  releaseEpochLease,
  SCHEDULE_FILE,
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
    expect(acquireEpochLease(file, "2026-09-22")).toEqual({ acquired: true });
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
