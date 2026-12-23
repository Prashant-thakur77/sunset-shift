import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { RecheckLine } from "@sunset-shift/challenger";
import { sunsetPath } from "@sunset-shift/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CliHooks, main, parseCommand, UsageError } from "./cli.js";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
let home: string;
let out: string[];
let err: string[];
let gitCalls: string[][];

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "recheck "));
  mkdirSync(join(home, "clones", "o__r"), { recursive: true });
  out = [];
  err = [];
  gitCalls = [];
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const hooks = (lines: RecheckLine[]): CliHooks => ({
  env: { SUNSET_HOME: home },
  repoRoot: home,
  io: { out: (t) => out.push(t), err: (t) => err.push(t) },
  recheck: async () => lines,
  recheckGit: async ({ args }) => {
    gitCalls.push([...args]);
    return { stdout: "", stderr: "" };
  },
});

const argv = (...rest: string[]): string[] => [
  "recheck",
  "o/r",
  "--base",
  BASE,
  "--head",
  HEAD,
  ...rest,
];

describe("sunset recheck", () => {
  it("exits 0 for the same result and prints a line for each module", async () => {
    const code = await main(argv(), hooks([{ path: ".", status: "same", detail: "3 calls" }]));
    expect(code).toBe(0);
    expect(out.join("")).toContain(".: same: 3 calls");
    // Two worktrees made, and removed at the end.
    expect(gitCalls.filter((c) => c[0] === "worktree" && c[1] === "add")).toHaveLength(2);
    expect(gitCalls.filter((c) => c[1] === "remove").length).toBeGreaterThanOrEqual(2);
  });

  it("exits 1 for a difference, with --json", async () => {
    const code = await main(
      argv("--json"),
      hooks([{ path: "a", status: "different", detail: "m#f: returns 1, was returns 2" }]),
    );
    expect(code).toBe(1);
    expect(JSON.parse(out.join("")).modules[0].status).toBe("different");
  });

  it("does not fail for a module that was not run", async () => {
    const code = await main(
      argv(),
      hooks([{ path: "p", status: "not_run", detail: "no classes" }]),
    );
    expect(code).toBe(0);
    expect(out.join("")).toContain("p: not run: no classes");
  });

  it("exits 1 when there is no clone", async () => {
    const code = await main(["recheck", "o/other", "--base", BASE, "--head", HEAD], hooks([]));
    expect(code).toBe(1);
    expect(err.join("")).toContain("no clone");
  });

  it("exits 2 with a usage line for a wrong argument", async () => {
    for (const bad of [
      ["recheck"],
      ["recheck", "o/r", "--base", BASE],
      ["recheck", "o/r", "--base", "zz", "--head", HEAD],
      ["recheck", "not a repo", "--base", BASE, "--head", HEAD],
      [...argv(), "--epoch", "2026-01-01"],
    ]) {
      err.length = 0;
      expect(await main(bad, hooks([]))).toBe(2);
      expect(err.join("")).toContain(
        "usage: sunset recheck <owner/name> --base <sha> --head <sha>",
      );
    }
    expect(() => parseCommand(["night", "--epoch", "2026-01-01", "--base", BASE])).toThrow(
      UsageError,
    );
  });
});
