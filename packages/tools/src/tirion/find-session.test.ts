import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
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

/** The names and bytes of the files in `dir`, by name. */
function snapshot(dir: string): [string, string][] {
  return readdirSync(dir)
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name): [string, string] => [name, readFileSync(join(dir, name)).toString("base64")]);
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
    const found = await findSubagentSessionFile(cur, "s");
    expect(found?.file).toBe(subagentSessionFile(cur));
    expect(found?.epoch).toBeUndefined();
    await found?.release();
    expect(existsSync(subagentSessionFile(cur))).toBe(true);
  });

  it("finds a session only an older night holds", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    const old = await put(runs, "2026-12-22", "s");
    const found = await findSubagentSessionFile(cur, "s");
    expect(found?.epoch).toBe("2026-12-22");
    expect(found?.file).not.toBe(subagentSessionFile(old));
    expect(await openSubagentSessionStore(dirname(found?.file ?? "")).get("s")).toBeDefined();
    await found?.release();
    expect(old).toBeDefined();
  });

  it("does not use a newer folder that holds the session", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-22");
    mkdirSync(cur, { recursive: true });
    await put(runs, "2026-12-23", "s");
    expect(await findSubagentSessionFile(cur, "s")).toBeUndefined();
  });

  it("searches no other folder when the run folder is not an ISO date", async () => {
    const runs = setup();
    const cur = join(runs, "test-folder");
    mkdirSync(cur, { recursive: true });
    await put(runs, "2026-12-22", "s");
    expect(await findSubagentSessionFile(cur, "s")).toBeUndefined();
  });

  it("returns a private copy outside every run folder and removes it on release", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    await put(runs, "2026-12-22", "s");
    const found = await findSubagentSessionFile(cur, "s");
    const file = found?.file ?? "";
    expect(file.startsWith(`${runs}${sep}`)).toBe(false);
    expect(file.startsWith(`${process.env.SUNSET_HOME ?? ""}${sep}`)).toBe(true);
    expect(statSync(dirname(file)).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await found?.release();
    expect(existsSync(dirname(file))).toBe(false);
  });

  it("removes the copies of older stores that do not hold the session", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    await put(runs, "2026-12-22", "other");
    expect(await findSubagentSessionFile(cur, "s")).toBeUndefined();
    const root = join(process.env.SUNSET_HOME ?? "", "session-copies");
    expect(readdirSync(root)).toEqual([]);
  });

  it.each([false, true])("leaves the older folder as it was (read-only %s)", async (readOnly) => {
    if (readOnly && process.getuid?.() === 0) return;
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    mkdirSync(cur, { recursive: true });
    const old = await put(runs, "2026-12-22", "s");
    const before = snapshot(old);
    if (readOnly) chmodSync(old, 0o500);
    try {
      const found = await findSubagentSessionFile(cur, "s");
      expect(found?.epoch).toBe("2026-12-22");
      await found?.release();
      expect(snapshot(old)).toEqual(before);
    } finally {
      chmodSync(old, 0o700);
    }
  });

  it("takes the newest of two older nights", async () => {
    const runs = setup();
    const cur = join(runs, "2026-12-23");
    await put(runs, "2026-12-20", "s");
    await put(runs, "2026-12-21", "s");
    const found = await findSubagentSessionFile(cur, "s");
    expect(found?.epoch).toBe("2026-12-21");
    await found?.release();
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
    await (await findSubagentSessionFile(cur, "s"))?.release();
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
