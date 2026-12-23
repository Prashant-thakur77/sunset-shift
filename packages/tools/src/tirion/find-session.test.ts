import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SubagentSessionRecord } from "@future-agi/omega-core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it, vi } from "vitest";
import {
  findSubagentSessionFile,
  openSubagentSessionStore,
  subagentSessionFile,
} from "./worker.js";

function record(id: string): SubagentSessionRecord {
  const now = new Date().toISOString();
  return {
    id,
    task: "migrate core",
    profileId: "tirion",
    profileName: "tirion",
    runtime: "custom",
    status: "succeeded",
    createdAt: now,
    updatedAt: now,
    budget: { maxDurationMs: 1000 },
  };
}

function setup(): string {
  const home = scratchDir("find-session");
  vi.stubEnv("SUNSET_HOME", home);
  vi.stubEnv("OMEGA_HOME", join(home, "omega-home"));
  vi.stubEnv("OMEGA_STORE_KEY", "");
  return join(home, "runs");
}

async function put(runs: string, epoch: string, id: string): Promise<string> {
  const dir = join(runs, epoch);
  mkdirSync(dir, { recursive: true });
  await openSubagentSessionStore(dir).save(record(id));
  return dir;
}

describe("findSubagentSessionFile", () => {
  it("returns the current store without an epoch", async () => {
    const runs = setup();
    const cur = await put(runs, "2026-12-23", "s");
    await put(runs, "2026-12-22", "s");
    expect(await findSubagentSessionFile(cur, "s")).toEqual({ file: subagentSessionFile(cur) });
  });

  it("finds a session only an older night holds", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    const old = await put(runs, "2026-12-22", "s");
    expect(await findSubagentSessionFile(cur, "s")).toEqual({
      file: subagentSessionFile(old),
      epoch: "2026-12-22",
    });
  });

  it("takes the newest of two older nights", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    await put(runs, "2026-12-20", "s");
    const newer = await put(runs, "2026-12-21", "s");
    expect((await findSubagentSessionFile(cur, "s"))?.file).toBe(subagentSessionFile(newer));
  });

  it("finds none when no store holds the session", async () => {
    const runs = setup();
    const cur = await put(runs, "2026-12-23", "other");
    await put(runs, "2026-12-22", "other");
    mkdirSync(join(runs, "not-a-date"));
    expect(await findSubagentSessionFile(cur, "s")).toBeUndefined();
  });

  it("finds none when the runs folder is missing", async () => {
    const runs = setup();
    expect(await findSubagentSessionFile(join(runs, "2026-12-23"), "s")).toBeUndefined();
  });

  it("skips a damaged older store", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    const good = await put(runs, "2026-12-20", "s");
    const bad = join(runs, "2026-12-22");
    mkdirSync(bad);
    writeFileSync(subagentSessionFile(bad), "{ not json");
    expect((await findSubagentSessionFile(cur, "s"))?.epoch).toBe("2026-12-20");
    expect(good).toBeDefined();
  });

  it("leaves the older file with the same bytes", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    const old = await put(runs, "2026-12-22", "s");
    const before = readFileSync(subagentSessionFile(old));
    await findSubagentSessionFile(cur, "s");
    expect(readFileSync(subagentSessionFile(old)).equals(before)).toBe(true);
  });

  it("does not follow a symlinked store file", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    const real = await put(runs, "2026-12-10", "s");
    const linked = join(runs, "2026-12-22");
    mkdirSync(linked);
    symlinkSync(subagentSessionFile(real), subagentSessionFile(linked));
    expect((await findSubagentSessionFile(cur, "s"))?.epoch).toBe("2026-12-10");
  });
});
