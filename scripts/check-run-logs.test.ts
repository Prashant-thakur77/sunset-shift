import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sunsetPath } from "../packages/core/src/paths.js";
import {
  checkPlainLog,
  findJournalWarnings,
  findPlainLogProblems,
  JOURNAL_WARNING,
  main,
} from "./check-run-logs.js";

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
  });

  it("returns nothing for clean logs or a missing folder", async () => {
    await writeFile(join(dir, "night.log"), "all journaled\n");
    expect(await findJournalWarnings(dir)).toEqual([]);
    expect(await findJournalWarnings(join(dir, "absent"))).toEqual([]);
  });
});

describe("checkPlainLog", () => {
  const line = (time: string) => `${time}  system      process stopped`;

  it("accepts a night that crosses midnight and a torn last line", () => {
    const text = [line("22:00"), line("23:59"), line("00:10"), line("05:00"), "05:"].join("\n");
    expect(checkPlainLog(text)).toEqual([]);
  });

  it("reports a missing time, a second fall of the clock and a secret", () => {
    const text = [
      line("22:00"),
      "no time here at all",
      line("03:00"),
      line("02:00"),
      `${line("04:00")} ghp_abcdefgh12345678`,
    ].join("\n");
    expect(checkPlainLog(text)).toEqual([
      "line 2 has no HH:MM time",
      "line 4 is out of order",
      "line 5 holds a secret",
    ]);
  });

  it("accepts 23:50 then 00:10 and rejects 05:00 then 03:00", () => {
    expect(checkPlainLog([line("23:50"), line("00:10")].join("\n"))).toEqual([]);
    expect(checkPlainLog([line("05:00"), line("03:00")].join("\n"))).toEqual([
      "line 2 is out of order",
    ]);
  });

  it("is part of main", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await writeFile(join(dir, "night-shift.log"), "oops oops oops\nplain words here\n");
    expect(await findPlainLogProblems(dir)).toHaveLength(2);
    expect(await main([dir])).toBe(1);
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
