import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRATCH_DIR } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it, vi } from "vitest";
import { clearScratch, ensureScratchDir } from "./scratch.js";

const BASE = "a".repeat(40);

function setup(name: string) {
  const home = scratchDir(name);
  const worktree = join(home, "worktrees", "work tree");
  mkdirSync(join(worktree, SCRATCH_DIR, "agent", "x"), { recursive: true });
  writeFileSync(join(worktree, SCRATCH_DIR, "agent", "x", "Lib.class"), "lib");
  writeFileSync(join(worktree, "kept.txt"), "kept");
  return { home, worktree, env: { SUNSET_HOME: home } };
}

describe("clearScratch", () => {
  it("removes the crew's scratch folder and nothing else, and is safe to repeat", async () => {
    const s = setup("scratch-clear");
    const git = vi.fn(async () => "");
    expect(await clearScratch(git, s.worktree, BASE, s.env)).toEqual({
      status: "removed",
      link: false,
    });
    expect(git).toHaveBeenCalledWith(s.worktree, [
      "ls-tree",
      "-z",
      "--name-only",
      BASE,
      "--",
      SCRATCH_DIR,
    ]);
    expect(existsSync(join(s.worktree, SCRATCH_DIR))).toBe(false);
    expect(existsSync(join(s.worktree, "kept.txt"))).toBe(true);
    expect(await clearScratch(git, s.worktree, BASE, s.env)).toEqual({ status: "absent" });
    await ensureScratchDir(s.worktree);
    expect(existsSync(join(s.worktree, SCRATCH_DIR))).toBe(true);
  });

  it("leaves a folder the repository tracks at the base commit alone", async () => {
    const s = setup("scratch-tracked");
    const git = vi.fn(async () => `${SCRATCH_DIR}\0`);
    expect(await clearScratch(git, s.worktree, BASE, s.env)).toEqual({ status: "tracked" });
    expect(existsSync(join(s.worktree, SCRATCH_DIR, "agent", "x", "Lib.class"))).toBe(true);
  });

  it("asks no git on an unborn branch, which tracks nothing", async () => {
    const s = setup("scratch-unborn");
    const git = vi.fn(async () => "");
    expect((await clearScratch(git, s.worktree, null, s.env)).status).toBe("removed");
    expect(git).not.toHaveBeenCalled();
  });

  it("removes a link of that name and never what it points to", async () => {
    const s = setup("scratch-link");
    const target = join(s.home, "elsewhere");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "keep.txt"), "keep");
    const link = join(s.home, "worktrees", "linked");
    mkdirSync(link, { recursive: true });
    symlinkSync(target, join(link, SCRATCH_DIR));
    const result = await clearScratch(async () => "", link, BASE, s.env);
    expect(result).toEqual({ status: "removed", link: true });
    expect(existsSync(join(target, "keep.txt"))).toBe(true);
  });

  it("touches nothing in a worktree outside SUNSET_HOME", async () => {
    const s = setup("scratch-outside");
    const other = scratchDir("scratch-other-home");
    const result = await clearScratch(async () => "", s.worktree, BASE, { SUNSET_HOME: other });
    expect(result.status).toBe("failed");
    expect(existsSync(join(s.worktree, SCRATCH_DIR, "agent", "x", "Lib.class"))).toBe(true);
  });
});
