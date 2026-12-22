import { join } from "node:path";
import { FileSubagentSessionStore, type SubagentSessionRecord } from "@future-agi/omega-core";
import { ensureStoreKey } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireSupervisor,
  LEGACY_SUPERVISOR_ID,
  STALE_SESSION_REASON,
  supervisorIdFor,
  supervisorUsers,
} from "./supervisor-pool.js";

/** Above any pid Linux or macOS hands out: a process that is gone. */
const DEAD_PID = 2 ** 30;

let home: string;
beforeEach(() => {
  home = scratchDir("supervisor-pool");
  vi.stubEnv("SUNSET_HOME", home);
  vi.stubEnv("OMEGA_HOME", join(home, "omega-home"));
  vi.stubEnv("OMEGA_STORE_KEY", "");
  ensureStoreKey();
});
afterEach(() => vi.unstubAllEnvs());

function record(id: string, extra: Partial<SubagentSessionRecord> = {}): SubagentSessionRecord {
  const now = new Date().toISOString();
  return {
    id,
    task: "migrate core",
    profileId: "tirion",
    profileName: "tirion",
    runtime: "custom",
    status: "running",
    createdAt: now,
    updatedAt: now,
    budget: { maxDurationMs: 3_600_000 },
    ...extra,
  };
}

const open = (file: string) => new FileSubagentSessionStore(file);

describe("supervisorIdFor", () => {
  it("is the fixed id plus a hash that is the same for the same resolved file", () => {
    const a = supervisorIdFor(join(home, "a", "s.json"));
    expect(a).toMatch(/^sunset-tirion-worker-[0-9a-f]{12}$/);
    expect(supervisorIdFor(join(home, "a", "..", "a", "s.json"))).toBe(a);
    expect(supervisorIdFor(join(home, "b", "s.json"))).not.toBe(a);
  });
});

describe("acquireSupervisor", () => {
  it("shares one supervisor per file, sweeps once and disposes after the last release", async () => {
    const file = join(home, "runs", "s.json");
    const store = open(file);
    await store.save(
      record("stale", { supervisorId: supervisorIdFor(file), supervisorProcessId: DEAD_PID }),
    );
    await store.save(
      record("legacy", { supervisorId: LEGACY_SUPERVISOR_ID, supervisorProcessId: DEAD_PID }),
    );
    const swept: number[] = [];
    const options = { openStore: open, onSwept: (count: number) => swept.push(count) };
    const [a, b] = await Promise.all([
      acquireSupervisor(file, options),
      acquireSupervisor(file, options),
    ]);
    expect(a.supervisor).toBe(b.supervisor);
    expect(supervisorUsers(file)).toBe(2);
    expect(swept).toEqual([2]);
    expect((await store.get("stale"))?.error).toBe(STALE_SESSION_REASON);
    expect((await store.get("legacy"))?.status).toBe("failed");

    // A session of this process, active while the supervisor is in use, is never swept.
    await store.save(
      record("mine", { supervisorId: supervisorIdFor(file), supervisorProcessId: process.pid }),
    );
    const c = await acquireSupervisor(file, options);
    expect(swept).toEqual([2]);
    expect((await store.get("mine"))?.status).toBe("running");

    a.release();
    a.release();
    c.release();
    expect(supervisorUsers(file)).toBe(1);
    b.release();
    expect(supervisorUsers(file)).toBe(0);
    // Disposed: the id is free again, and a new supervisor sweeps again on creation.
    const d = await acquireSupervisor(file, options);
    expect(d.supervisor).not.toBe(a.supervisor);
    expect(swept).toEqual([2, 1]);
    d.release();
  });

  it("keeps no failed supervisor: the next run tries again", async () => {
    const file = join(home, "runs", "retry.json");
    let calls = 0;
    const openStore = (f: string) => {
      calls += 1;
      if (calls === 1) throw new Error("store unavailable");
      return open(f);
    };
    await expect(acquireSupervisor(file, { openStore })).rejects.toThrow("store unavailable");
    expect(supervisorUsers(file)).toBe(0);
    const lease = await acquireSupervisor(file, { openStore });
    expect(calls).toBe(2);
    lease.release();
  });

  it("disposes a supervisor whose sweep fails", async () => {
    const file = join(home, "runs", "sweep.json");
    const failing = {
      save: async () => undefined,
      update: async () => undefined,
      get: async () => undefined,
      list: async (): Promise<readonly SubagentSessionRecord[]> => {
        throw new Error("unreadable");
      },
    };
    await expect(acquireSupervisor(file, { openStore: () => failing })).rejects.toThrow(
      "unreadable",
    );
    const lease = await acquireSupervisor(file, { openStore: open });
    lease.release();
  });

  it("lets two files have their own supervisor at once", async () => {
    const one = await acquireSupervisor(join(home, "one", "s.json"), { openStore: open });
    const two = await acquireSupervisor(join(home, "two", "s.json"), { openStore: open });
    expect(one.supervisor).not.toBe(two.supervisor);
    one.release();
    two.release();
  });
});
