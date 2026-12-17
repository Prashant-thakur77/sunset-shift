import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compareCodeUnits } from "../packages/core/src/compare.js";
import { sunsetPath } from "../packages/core/src/paths.js";
import { findJournalWarnings, JOURNAL_WARNING, main } from "./check-run-logs.js";

let dir: string;

beforeEach(async () => {
  const base = sunsetPath(["tmp"]);
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "run-logs-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("findJournalWarnings", () => {
  it("finds a log that contains the journal warning, in nested folders", async () => {
    await mkdir(join(dir, "night 1", "repo"), { recursive: true });
    await writeFile(join(dir, "night 1", "repo", "night.log"), `step 3\n${JOURNAL_WARNING}\n`);
    await writeFile(join(dir, "night 1", "clean.log"), "all journaled\n");
    expect(await findJournalWarnings(dir)).toEqual([join(dir, "night 1", "repo", "night.log")]);
  });

  it("orders hits by code unit, not by locale", async () => {
    await writeFile(join(dir, "a.log"), JOURNAL_WARNING);
    await writeFile(join(dir, "B.log"), JOURNAL_WARNING);
    expect(await findJournalWarnings(dir)).toEqual([join(dir, "B.log"), join(dir, "a.log")]);
    expect(["b", "a", "b"].sort(compareCodeUnits)).toEqual(["a", "b", "b"]);
  });

  it("returns nothing for clean logs or a missing folder", async () => {
    await writeFile(join(dir, "night.log"), "all journaled\n");
    expect(await findJournalWarnings(dir)).toEqual([]);
    expect(await findJournalWarnings(join(dir, "absent"))).toEqual([]);
  });
});

describe("main", () => {
  it("exits 1 when a log contains the warning", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await writeFile(join(dir, "night.log"), JOURNAL_WARNING);
    expect(await main([dir])).toBe(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(JOURNAL_WARNING));
  });

  it("exits 0 when no log contains the warning", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await writeFile(join(dir, "night.log"), "fine\n");
    expect(await main([dir])).toBe(0);
  });
});
