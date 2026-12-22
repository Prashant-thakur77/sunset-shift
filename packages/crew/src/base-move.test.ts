import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sunsetPath } from "@sunset-shift/core";
import {
  createGitRunner,
  ensureClone,
  prepareWorktree,
  resolveCommit,
  type WorktreeRequest,
} from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import { frozenTestFiles } from "./wiring.js";

const git = createGitRunner({ allowLocal: true });
const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=t@example.invalid"];

async function commitFile(repo: string, file: string): Promise<string> {
  await mkdir(join(repo, file, ".."), { recursive: true });
  await writeFile(join(repo, file), "class X {}\n");
  await git({ args: ["add", "--", file], cwd: repo });
  await git({
    args: [...IDENTITY, "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", file],
    cwd: repo,
  });
  return resolveCommit(repo, "HEAD", git);
}

describe("a module whose test pull request was merged in the same epoch", () => {
  it("starts at the merge commit, and its frozen tests list holds the merged test files", async () => {
    const base = sunsetPath(["tests", "base move test"]);
    await mkdir(base, { recursive: true });
    const root = await mkdtemp(join(base, "case "));
    const origin = join(root, "origin repo");
    await mkdir(origin, { recursive: true });
    await git({ args: ["init", "--quiet", "-b", "main"], cwd: origin });
    await commitFile(origin, "web/src/test/java/OldTest.java");
    const options = { run: git, env: { SUNSET_HOME: join(root, "home") }, emit: () => {} };
    const clone = await ensureClone({ name: "fleetman", url: origin }, options);
    const before = await resolveCommit(clone, "origin/main", git);
    const request: WorktreeRequest = {
      repo: "fleetman",
      module: "web",
      attempt: 1,
      baseCommit: before,
      onDirty: "keep",
      epoch: "2026-12-22",
    };
    const parked = await prepareWorktree(clone, request, options);
    expect(frozenTestFiles(parked.path, "web")).toEqual(["web/src/test/java/OldTest.java"]);

    // A person merges the crew's test pull request: the branch moves.
    const merged = await commitFile(origin, "web/src/test/java/NewTest.java");
    await ensureClone({ name: "fleetman", url: origin, refresh: true }, options);
    const after = await resolveCommit(clone, "origin/main", git);
    expect(after).toBe(merged);

    const started = await prepareWorktree(
      clone,
      { ...request, baseCommit: after, fromStart: true },
      options,
    );
    expect(started.baseCommit).toBe(merged);
    expect(frozenTestFiles(started.path, "web")).toEqual([
      "web/src/test/java/NewTest.java",
      "web/src/test/java/OldTest.java",
    ]);
  });
});
