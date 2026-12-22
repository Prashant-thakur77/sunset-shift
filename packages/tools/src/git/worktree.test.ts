import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { moduleSlug, sunsetPath } from "@sunset-shift/core";
import {
  KILL_TEST_TIMEOUT_MS,
  killAll,
  spawnTs,
  waitExit,
  waitForLine,
} from "@sunset-shift/core/test-support";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLONE_TIMEOUT_MS,
  createGitRunner,
  formatLimit,
  GIT_TIMEOUT_MS,
  GitError,
  type GitRunner,
  gitSubcommand,
  gitTimeoutMs,
  isTransientGitError,
} from "./run.js";
import {
  BUILD_OUTPUT_BEGIN,
  BUILD_OUTPUT_END,
  clonePath,
  ensureClone,
  prepareWorktree,
  removeWorktree,
  resetWorktreeToBase,
  resolveCommit,
  type WorktreeOptions,
  type WorktreeRequest,
  withBuildOutputBlock,
} from "./worktree.js";

const CHILD = fileURLToPath(new URL("../test-support/clone-child.ts", import.meta.url));
afterAll(() => killAll());

const real = createGitRunner({ allowLocal: true });
const IDENTITY = [
  "-c",
  "user.name=Test",
  "-c",
  "user.email=test@example.invalid",
  "-c",
  "commit.gpgsign=false",
];

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

async function fresh(): Promise<string> {
  const base = sunsetPath(["tests", "worktree test"]);
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, "case "));
}

/** A small repository made by the test itself. Returns its path and its commit id. */
async function makeOrigin(root: string): Promise<{ origin: string; commit: string }> {
  const origin = join(root, "origin repo");
  await mkdir(origin, { recursive: true });
  await real({ args: ["init", "--quiet", "-b", "main"], cwd: origin });
  await writeFile(join(origin, "a.txt"), "one\n");
  await real({ args: ["add", "a.txt"], cwd: origin });
  await real({ args: [...IDENTITY, "commit", "--quiet", "-m", "first"], cwd: origin });
  const commit = await resolveCommit(origin, "HEAD", real);
  return { origin, commit };
}

describe("clone and worktree", () => {
  let root = "";
  let origin = "";
  let commit = "";
  let env: Record<string, string> = {};
  let options: WorktreeOptions;
  const events: string[] = [];

  beforeAll(async () => {
    root = await fresh();
    ({ origin, commit } = await makeOrigin(root));
    env = { SUNSET_HOME: join(root, "home") };
    options = { run: real, env, emit: (e) => events.push(e.kind) };
  });

  it("clones once and reuses the clone", async () => {
    const path = await ensureClone({ name: "demo", url: origin }, options);
    expect(path).toBe(clonePath("demo", env));
    expect(await readFile(join(path, "a.txt"), "utf8")).toBe("one\n");
    await ensureClone({ name: "demo", url: origin }, options);
    await ensureClone({ name: "demo", url: origin, refresh: true }, options);
    expect(events).toEqual(
      expect.arrayContaining(["clone_done", "clone_reused", "clone_refreshed"]),
    );
  });

  it("resets a dirty worktree to its base commit, repeatably, and refuses a link or a path outside", async () => {
    const clone = clonePath("demo", env);
    const request = {
      repo: "demo",
      module: "reset",
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
    } as const;
    const made = await prepareWorktree(clone, request, options);
    await writeFile(join(made.path, "a.txt"), "edited by an attempt\n");
    await writeFile(join(made.path, "new.txt"), "added\n");
    await mkdir(join(made.path, "target"), { recursive: true });
    await writeFile(join(made.path, "target", "out.class"), "x");
    const outside = join(root, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "keep.txt"), "keep\n");
    await symlink(outside, join(made.path, "link"));
    const place = { repo: "demo", module: "reset" };

    expect(await resetWorktreeToBase(made.path, commit, options, place)).toEqual({ removed: 4 });
    expect(await readFile(join(made.path, "a.txt"), "utf8")).toBe("one\n");
    expect(await exists(join(made.path, "new.txt"))).toBe(false);
    expect(await exists(join(made.path, "target"))).toBe(false);
    expect(await exists(join(made.path, "link"))).toBe(false);
    expect(await readFile(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
    expect(await exists(join(made.path, ".sunset-tmp"))).toBe(true);
    expect(events).toContain("worktree_reset");
    // Again after a crash: nothing more to remove.
    expect(await resetWorktreeToBase(made.path, commit, options, place)).toEqual({ removed: 0 });

    const linked = join(root, "home", "worktrees", "demo", "linked");
    await symlink(made.path, linked);
    await expect(resetWorktreeToBase(linked, commit, options, place)).rejects.toThrow(
      "symbolic link",
    );
    await expect(resetWorktreeToBase(outside, commit, options, place)).rejects.toThrow();
    await expect(resetWorktreeToBase(made.path, "HEAD", options, place)).rejects.toThrow(
      "full commit id",
    );
    await expect(
      resetWorktreeToBase(join(made.path, "a.txt"), commit, options, place),
    ).rejects.toThrow("not a directory");
  });

  it("removes a stale index.lock before a reset and keeps a fresh one of another process", async () => {
    const clone = clonePath("demo", env);
    const request = {
      repo: "demo",
      module: "locked",
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
    } as const;
    const made = await prepareWorktree(clone, request, options);
    const place = { repo: "demo", module: "locked" };
    const gitDir = (
      await real({ args: ["rev-parse", "--absolute-git-dir"], cwd: made.path })
    ).stdout.trim();
    const lock = join(gitDir, "index.lock");

    // Left by a kill before this process started.
    await writeFile(lock, "");
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await utimes(lock, old, old);
    await writeFile(join(made.path, "a.txt"), "edited\n");
    expect(await resetWorktreeToBase(made.path, commit, options, place)).toEqual({ removed: 1 });
    expect(await exists(lock)).toBe(false);
    expect(events).toContain("worktree_lock_removed");

    // A lock newer than this process may be another process's: it stays, and the reset fails.
    await writeFile(lock, "");
    await writeFile(join(made.path, "a.txt"), "edited again\n");
    await expect(resetWorktreeToBase(made.path, commit, options, place)).rejects.toThrow();
    expect(await exists(lock)).toBe(true);
    expect(events).toContain("worktree_lock_kept");
    expect(events).toContain("worktree_reset_failed");

    // A lock that is a symbolic link is never followed nor removed.
    await rm(lock);
    const target = join(root, "lock target");
    await writeFile(target, "");
    await symlink(target, lock);
    await expect(resetWorktreeToBase(made.path, commit, options, place)).rejects.toThrow();
    expect(await exists(target)).toBe(true);
    await rm(lock);
    expect(await resetWorktreeToBase(made.path, commit, options, place)).toEqual({ removed: 1 });
  });

  it("excludes .sunset-m2 and .sunset-tmp from git in a new and in a reused worktree", async () => {
    const clone = clonePath("demo", env);
    const request = {
      repo: "demo",
      module: "excl",
      attempt: 1,
      baseCommit: commit,
      onDirty: "recreate",
    } as const;
    const made = await prepareWorktree(clone, request, options);
    await mkdir(join(made.path, ".sunset-m2", "org"), { recursive: true });
    await writeFile(join(made.path, ".sunset-m2", "org", "x.jar"), "jar");
    // The scratch folder exists, empty, when the worktree is prepared; a file in it is not seen by git.
    expect(await readdir(join(made.path, ".sunset-tmp"))).toEqual([]);
    await writeFile(join(made.path, ".sunset-tmp", "scratch.txt"), "tmp");
    const status = await real({
      args: ["status", "--porcelain", "--untracked-files=all"],
      cwd: made.path,
    });
    expect(status.stdout.trim()).toBe("");
    const again = await prepareWorktree(clone, request, options);
    expect(again.recreated).toBe(false);
    expect(events).toContain("worktree_excluded");
  });

  it("creates a worktree, reuses a clean one, recreates a dirty one at the recorded base", async () => {
    const clone = clonePath("demo", env);
    const request = {
      repo: "demo",
      module: "core",
      attempt: 1,
      baseCommit: commit,
      onDirty: "recreate",
    } as const;
    const first = await prepareWorktree(clone, request, options);
    expect(first.recreated).toBe(false);
    expect(await readFile(join(first.path, "a.txt"), "utf8")).toBe("one\n");

    const reused = await prepareWorktree(clone, request, options);
    expect(reused.path).toBe(first.path);
    expect(events).toContain("worktree_reused");

    await writeFile(join(first.path, "a.txt"), "changed\n");
    await writeFile(join(first.path, "stray.txt"), "x");
    const again = await prepareWorktree(clone, request, options);
    expect(again.recreated).toBe(true);
    expect(again.baseCommit).toBe(commit);
    expect(await readFile(join(again.path, "a.txt"), "utf8")).toBe("one\n");
    expect(await exists(join(again.path, "stray.txt"))).toBe(false);

    const second = await prepareWorktree(clone, { ...request, attempt: 2 }, options);
    expect(second.path).not.toBe(first.path);
  });

  it("recreates a half-made worktree whose record says it was still being created", async () => {
    const clone = clonePath("demo", env);
    const dir = join(sunsetPath(["worktrees", "demo"], env), "half-1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "partial.txt"), "x");
    await writeFile(`${dir}.json`, JSON.stringify({ baseCommit: commit, state: "creating" }));
    const made = await prepareWorktree(
      clone,
      { repo: "demo", module: "half", attempt: 1, baseCommit: commit, onDirty: "recreate" },
      options,
    );
    expect(made.recreated).toBe(true);
    expect(await exists(join(made.path, "partial.txt"))).toBe(false);
    expect(await exists(join(made.path, "a.txt"))).toBe(true);
  });

  it("makes a half-made worktree again even when asked to keep", async () => {
    const clone = clonePath("demo", env);
    const dir = join(sunsetPath(["worktrees", "demo"], env), "half2-1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "partial.txt"), "x");
    await writeFile(`${dir}.json`, JSON.stringify({ baseCommit: commit, state: "creating" }));
    const made = await prepareWorktree(
      clone,
      { repo: "demo", module: "half2", attempt: 1, baseCommit: commit, onDirty: "keep" },
      options,
    );
    expect(made).toMatchObject({ recreated: true, dirty: false });
    expect(await exists(join(made.path, "partial.txt"))).toBe(false);
  });

  it("keeps a dirty ready worktree on keep and removes it on recreate", async () => {
    const clone = clonePath("demo", env);
    const request = {
      repo: "demo",
      module: "keeper",
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
    } as const;
    const first = await prepareWorktree(clone, request, options);
    expect(first.dirty).toBe(false);
    await writeFile(join(first.path, "a.txt"), "edited\n");
    await writeFile(join(first.path, "new.txt"), "n");
    const kept = await prepareWorktree(clone, request, options);
    expect(kept).toMatchObject({ path: first.path, recreated: false, dirty: true });
    expect(await readFile(join(kept.path, "a.txt"), "utf8")).toBe("edited\n");
    expect(events).toContain("worktree_kept");

    // A commit made in the worktree moves HEAD ahead of the base: still kept.
    await real({ args: ["add", "-A"], cwd: first.path });
    await real({ args: [...IDENTITY, "commit", "--quiet", "-m", "work"], cwd: first.path });
    const ahead = await prepareWorktree(clone, request, options);
    expect(ahead).toMatchObject({ recreated: false, dirty: true });
    expect(await exists(join(ahead.path, "new.txt"))).toBe(true);

    const fresh = await prepareWorktree(clone, { ...request, onDirty: "recreate" }, options);
    expect(fresh).toMatchObject({ recreated: true, dirty: false });
    expect(await readFile(join(fresh.path, "a.txt"), "utf8")).toBe("one\n");
    expect(await exists(join(fresh.path, "new.txt"))).toBe(false);
  });

  it("starts a new epoch clean and keeps a restart or a carried approval", async () => {
    const clone = clonePath("demo", env);
    const seen: { kind: string; data?: unknown }[] = [];
    const own: WorktreeOptions = { ...options, emit: (e) => seen.push(e) };
    const request: WorktreeRequest = {
      repo: "demo",
      module: "epochs",
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
      epoch: "2026-12-20",
    };
    const first = await prepareWorktree(clone, request, own);
    await writeFile(join(first.path, "a.txt"), "migrated\n");

    const restart = await prepareWorktree(clone, request, own);
    expect(restart).toMatchObject({ recreated: false, dirty: true });
    expect(seen.at(-1)).toMatchObject({
      kind: "worktree_kept",
      data: { keptFor: "same_epoch_restart" },
    });

    const carried = await prepareWorktree(
      clone,
      { ...request, epoch: "2026-12-21", carriedOver: "its approval was decided" },
      own,
    );
    expect(carried).toMatchObject({ recreated: false, dirty: true });
    expect(seen.at(-1)).toMatchObject({
      kind: "worktree_kept",
      data: { keptFor: "carried_over" },
    });
    expect(await readFile(join(carried.path, "a.txt"), "utf8")).toBe("migrated\n");

    const next = await prepareWorktree(clone, { ...request, epoch: "2026-12-22" }, own);
    expect(next).toMatchObject({ recreated: true, dirty: false });
    expect(await readFile(join(next.path, "a.txt"), "utf8")).toBe("one\n");
    expect(seen.map((e) => e.kind)).toContain("worktree_removed");
    expect(seen.find((e) => e.kind === "worktree_removed")?.data).toEqual({
      reason: "dirty from an earlier epoch: the module starts again from the first step",
    });
  });

  it("makes a dirty worktree of a record without an epoch again", async () => {
    const clone = clonePath("demo", env);
    const request: WorktreeRequest = {
      repo: "demo",
      module: "old-record",
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
    };
    const first = await prepareWorktree(clone, request, options);
    await writeFile(join(first.path, "a.txt"), "migrated\n");
    const next = await prepareWorktree(clone, { ...request, epoch: "2026-12-21" }, options);
    expect(next).toMatchObject({ recreated: true, dirty: false });
  });

  it("recreates on keep when the base commit is not an ancestor of HEAD", async () => {
    const clone = clonePath("demo", env);
    const request = {
      repo: "demo",
      module: "moved",
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
    } as const;
    const first = await prepareWorktree(clone, request, options);
    // An unrelated root commit: the base is not in its history.
    await real({ args: ["checkout", "--quiet", "--orphan", "other"], cwd: first.path });
    await writeFile(join(first.path, "b.txt"), "b\n");
    await real({ args: ["add", "-A"], cwd: first.path });
    await real({ args: [...IDENTITY, "commit", "--quiet", "-m", "other"], cwd: first.path });
    const again = await prepareWorktree(clone, request, options);
    expect(again).toMatchObject({ recreated: true, dirty: false });
    expect(await exists(join(again.path, "b.txt"))).toBe(false);
  });

  it("names the directory with moduleSlug so a Maven id can be passed", async () => {
    const clone = clonePath("demo", env);
    const made = await prepareWorktree(
      clone,
      {
        repo: "demo",
        module: "org.acme:billing",
        attempt: 1,
        baseCommit: commit,
        onDirty: "recreate",
      },
      options,
    );
    expect(made.path).toBe(
      join(sunsetPath(["worktrees", "demo"], env), `${moduleSlug("org.acme:billing")}-1`),
    );
    expect(await exists(join(made.path, "a.txt"))).toBe(true);
  });

  it("refuses bad names, attempts and commits, and emits a failure event", async () => {
    const clone = clonePath("demo", env);
    const ok = {
      repo: "demo",
      module: "core",
      attempt: 1,
      baseCommit: commit,
      onDirty: "recreate",
    } as const;
    await expect(prepareWorktree(clone, { ...ok, module: "" }, options)).rejects.toThrow("module");
    await expect(prepareWorktree(clone, { ...ok, onDirty: "x" as never }, options)).rejects.toThrow(
      "onDirty",
    );
    await expect(prepareWorktree(clone, { ...ok, repo: ".." }, options)).rejects.toThrow("repo");
    await expect(prepareWorktree(clone, { ...ok, attempt: 0 }, options)).rejects.toThrow("attempt");
    await expect(prepareWorktree(clone, { ...ok, baseCommit: "main" }, options)).rejects.toThrow(
      "commit",
    );
    await expect(ensureClone({ name: "a/b", url: origin }, options)).rejects.toThrow("clone name");
    await expect(resolveCommit(clone, "--all", real)).rejects.toThrow("'-'");
    await expect(
      ensureClone({ name: "broken", url: join(root, "missing") }, options),
    ).rejects.toThrow("git clone failed");
    expect(events).toContain("clone_failed");
  });

  it("blocks local clones when the file protocol is not allowed", async () => {
    const strict = createGitRunner();
    await expect(
      strict({ args: ["clone", "--quiet", "--", origin, join(root, "strict")] }),
    ).rejects.toThrow("git clone failed");
  });
});

describe("a clone that is killed", () => {
  it(
    "leaves a state from which the next run continues",
    async () => {
      const root = await fresh();
      const { origin } = await makeOrigin(root);
      const env = { SUNSET_HOME: join(root, "home") };
      const kinds: string[] = [];
      // A real child process clones, git writes the working copy, and the child is killed with SIGKILL
      // before the clone is moved into place.
      const child = spawnTs(CHILD, [origin, "k"], env);
      await waitForLine(child, "cloning");
      child.kill("SIGKILL");
      const exit = await waitExit(child);
      expect(exit.signal).toBe("SIGKILL");
      expect(await exists(clonePath("k", env))).toBe(false);
      expect(await exists(`${clonePath("k", env)}.partial`)).toBe(true);

      const options = { run: real, env, emit: (e: { kind: string }) => kinds.push(e.kind) };
      const path = await ensureClone({ name: "k", url: origin }, options);
      expect(await readFile(join(path, "a.txt"), "utf8")).toBe("one\n");
      expect(await exists(`${path}.partial`)).toBe(false);
      expect(kinds).toEqual(["clone_partial_removed", "clone_done"]);

      // The worktree of the module is made from the finished clone.
      const base = await resolveCommit(path, "HEAD", real);
      const tree = await prepareWorktree(
        path,
        { repo: "k", module: "core", attempt: 1, baseCommit: base, onDirty: "recreate" },
        options,
      );
      expect(await readFile(join(tree.path, "a.txt"), "utf8")).toBe("one\n");
    },
    KILL_TEST_TIMEOUT_MS,
  );
});

describe("worktree safety", () => {
  const events: string[] = [];
  const timeout = new GitError("git status failed: timed out");

  async function ready(): Promise<{
    clone: string;
    env: Record<string, string>;
    commit: string;
    request: WorktreeRequest;
    path: string;
  }> {
    const root = await fresh();
    const { origin, commit } = await makeOrigin(root);
    const env = { SUNSET_HOME: join(root, "home") };
    const options: WorktreeOptions = { run: real, env, emit: (e) => events.push(e.kind) };
    const clone = await ensureClone({ name: "s", url: origin }, options);
    const request = {
      repo: "s",
      module: "m",
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
    } as const;
    const tree = await prepareWorktree(clone, request, options);
    return { clone, env, commit, request, path: tree.path };
  }

  it("keeps a worktree with resumable work when git times out, and throws", async () => {
    const { clone, env, request, path } = await ready();
    await writeFile(join(path, "work.txt"), "w");
    const failing: GitRunner = (call) =>
      call.args[0] === "status" ? Promise.reject(timeout) : real(call);
    const options: WorktreeOptions = { run: failing, env, emit: (e) => events.push(e.kind) };
    await expect(prepareWorktree(clone, request, options)).rejects.toThrow("timed out");
    expect(await exists(join(path, "work.txt"))).toBe(true);
    expect(events).toContain("worktree_failed");
  });

  it("reports a failing info/exclude as its own event and keeps a healthy worktree", async () => {
    const { clone, env, request, path } = await ready();
    const kinds: string[] = [];
    const failing: GitRunner = (call) =>
      call.args[0] === "rev-parse" && call.args[1] === "--git-path"
        ? Promise.reject(new GitError("git rev-parse failed: exclude", 128))
        : real(call);
    const options: WorktreeOptions = { run: failing, env, emit: (e) => kinds.push(e.kind) };
    const again = await prepareWorktree(clone, request, options);
    expect(again).toMatchObject({ path, recreated: false });
    expect(kinds).toContain("worktree_exclude_failed");
    expect(kinds).toContain("worktree_reused");
    expect(kinds).not.toContain("worktree_set_aside");
    expect(kinds).not.toContain("worktree_removed");
  });

  it("sets a broken worktree aside on keep, keeps at most 3, and rethrows without an exit code", async () => {
    const { clone, env, request, path } = await ready();
    const seen: { kind: string; data?: Record<string, unknown> | undefined }[] = [];
    const emit = (e: { kind: string; data?: Record<string, unknown> | undefined }): number =>
      seen.push(e);
    const broken = new GitError("git status failed: not a git repository", 128);
    const failing: GitRunner = (call) =>
      call.args[0] === "status" ? Promise.reject(broken) : real(call);
    await writeFile(join(path, "work.txt"), "w");
    const first = await prepareWorktree(clone, request, { run: failing, env, emit });
    expect(first.recreated).toBe(true);
    expect(first.dirty).toBe(false);
    expect(await exists(`${path}.broken-1`)).toBe(true);
    expect(await exists(join(`${path}.broken-1`, "work.txt"))).toBe(true);
    expect(await exists(join(path, "work.txt"))).toBe(false);
    const aside = seen.find((e) => e.kind === "worktree_set_aside");
    expect(String(aside?.data?.reason)).toContain("not a git repository");
    for (let i = 0; i < 3; i += 1) {
      await prepareWorktree(clone, request, { run: failing, env, emit });
    }
    const present = await Promise.all([1, 2, 3, 4].map((n) => exists(`${path}.broken-${n}`)));
    expect(present.filter(Boolean)).toHaveLength(3);
    expect(await exists(path)).toBe(true);
    // No exit code: rethrown, nothing moved.
    const before = present.join();
    await expect(
      prepareWorktree(clone, request, {
        run: (call) => (call.args[0] === "status" ? Promise.reject(timeout) : real(call)),
        env,
        emit,
      }),
    ).rejects.toThrow("timed out");
    const after = await Promise.all([1, 2, 3, 4].map((n) => exists(`${path}.broken-${n}`)));
    expect(after.join()).toBe(before);
  });

  it("treats only exit code 1 of merge-base as 'not an ancestor'", async () => {
    const { clone, env, request, path } = await ready();
    await writeFile(join(path, "work.txt"), "w");
    const failing =
      (error: Error): GitRunner =>
      (call) =>
        call.args[0] === "merge-base" ? Promise.reject(error) : real(call);
    const emit = (e: { kind: string }): number => events.push(e.kind);
    // A timeout, a buffer overflow and another exit code are thrown and the worktree stays.
    for (const error of [timeout, new GitError("git merge-base failed: lock", 128)]) {
      await expect(
        prepareWorktree(clone, request, { run: failing(error), env, emit }),
      ).rejects.toThrow("git");
      expect(await exists(join(path, "work.txt"))).toBe(true);
    }
    await expect(
      prepareWorktree(clone, request, { run: failing(new Error("boom")), env, emit }),
    ).rejects.toThrow("boom");
    // Exit code 1 is the answer "no": the worktree is made again.
    const again = await prepareWorktree(clone, request, {
      run: failing(new GitError("git merge-base failed: ", 1)),
      env,
      emit,
    });
    expect(again.recreated).toBe(true);
    expect(await exists(join(path, "work.txt"))).toBe(false);
  });

  it("refuses to delete a path outside SUNSET_HOME/worktrees, links included", async () => {
    const { clone, env, request, path } = await ready();
    const options: WorktreeOptions = { run: real, env, emit: (e) => events.push(e.kind) };
    const outside = await fresh();
    await writeFile(join(outside, "keep.txt"), "k");
    await expect(removeWorktree(clone, outside, options)).rejects.toThrow("not below");
    expect(await exists(join(outside, "keep.txt"))).toBe(true);

    // A link below worktrees that points outside: refused by its real location.
    const link = join(sunsetPath(["worktrees", "s"], env), "m-2");
    await symlink(outside, link);
    await expect(removeWorktree(clone, link, options)).rejects.toThrow("not below");
    await expect(
      prepareWorktree(clone, { ...request, attempt: 2, onDirty: "recreate" }, options),
    ).rejects.toThrow();
    expect(await exists(join(outside, "keep.txt"))).toBe(true);

    // A real worktree is removed, and removing a missing one is fine.
    await removeWorktree(clone, path, options);
    expect(await exists(path)).toBe(false);
    await removeWorktree(clone, path, options);
    expect(events).toContain("worktree_removed");
  });

  it("refuses to remove a stale partial clone that is a link out of SUNSET_HOME/clones", async () => {
    const root = await fresh();
    const env = { SUNSET_HOME: join(root, "home") };
    const outside = await fresh();
    await writeFile(join(outside, "keep.txt"), "k");
    await mkdir(sunsetPath(["clones"], env), { recursive: true });
    await symlink(outside, `${clonePath("p", env)}.partial`);
    const options: WorktreeOptions = { run: real, env, emit: (e) => events.push(e.kind) };
    await expect(ensureClone({ name: "p", url: join(root, "x") }, options)).rejects.toThrow(
      "not below",
    );
    expect(await exists(join(outside, "keep.txt"))).toBe(true);
  });
});

describe("a clone that fails", () => {
  const timedOut = () =>
    new GitError("git clone failed: time limit of 10 minutes reached", undefined, "timeout");

  /** A runner whose clone calls answer in turn from `answers`: an error is thrown. */
  function scripted(answers: (Error | undefined)[]): { run: GitRunner; clones: () => number } {
    let clones = 0;
    const run: GitRunner = async (call) => {
      if (call.args[0] !== "clone") return real(call);
      const answer = answers[clones];
      clones++;
      // Each try leaves a partial folder, as a killed git does.
      const partial = call.args.at(-1) ?? "";
      await mkdir(join(partial, ".git"), { recursive: true });
      await writeFile(join(partial, `try-${clones}`), "x");
      if (answer !== undefined) throw answer;
      return { stdout: "", stderr: "" };
    };
    return { run, clones: () => clones };
  }

  async function setUp(answers: (Error | undefined)[]) {
    const root = await fresh();
    const env = { SUNSET_HOME: join(root, "home") };
    const events: { kind: string; data?: unknown }[] = [];
    const waits: number[] = [];
    const runner = scripted(answers);
    const options: WorktreeOptions = {
      run: runner.run,
      env,
      emit: (e) => events.push({ kind: e.kind, data: e.data }),
      cloneRetryWaitMs: 5,
      sleep: async (ms) => {
        waits.push(ms);
      },
    };
    return { env, events, waits, runner, options };
  }

  it("tries a clone stopped at its time limit once more, from a removed partial folder", async () => {
    const t = await setUp([timedOut(), undefined]);
    const path = await ensureClone(
      { name: "big", url: "https://example.invalid/big.git" },
      t.options,
    );
    expect(t.runner.clones()).toBe(2);
    expect(t.waits).toEqual([5]);
    // Only the second try's files: the first try's partial folder was removed before it.
    expect((await readdir(path)).filter((n) => n.startsWith("try-"))).toEqual(["try-2"]);
    expect(t.events.map((e) => e.kind)).toEqual([
      "clone_retry",
      "clone_partial_removed",
      "clone_done",
    ]);
    expect(JSON.stringify(t.events[0]?.data)).toContain("time limit of 10 minutes reached");
  });

  it("tries a clone that failed for the network once more", async () => {
    const net = new GitError(
      "git clone failed: fatal: unable to access: Could not resolve host: x",
      128,
    );
    const t = await setUp([net, undefined]);
    await ensureClone({ name: "net", url: "https://example.invalid/net.git" }, t.options);
    expect(t.runner.clones()).toBe(2);
  });

  it("throws the second failure with a clone_failed event naming the time limit", async () => {
    const t = await setUp([timedOut(), timedOut()]);
    await expect(
      ensureClone({ name: "lost", url: "https://example.invalid/lost.git" }, t.options),
    ).rejects.toThrow("time limit of 10 minutes reached");
    expect(t.runner.clones()).toBe(2);
    expect(t.events.at(-1)?.kind).toBe("clone_failed");
    expect(await exists(clonePath("lost", t.env))).toBe(false);
  });

  it("does not try again a clone that failed for another reason", async () => {
    const t = await setUp([new GitError("git clone failed: repository not found", 128)]);
    await expect(
      ensureClone({ name: "gone", url: "https://example.invalid/gone.git" }, t.options),
    ).rejects.toThrow("repository not found");
    expect(t.runner.clones()).toBe(1);
    expect(t.waits).toEqual([]);
    expect(t.events.map((e) => e.kind)).toEqual(["clone_failed"]);
  });
});

describe("git time limits", () => {
  it("gives a clone and a fetch ten minutes and other commands their own limit", () => {
    expect(CLONE_TIMEOUT_MS).toBe(600_000);
    expect(gitTimeoutMs(["clone", "--quiet", "--", "u", "d"])).toBe(CLONE_TIMEOUT_MS);
    expect(gitTimeoutMs(["fetch", "--prune", "origin"])).toBe(CLONE_TIMEOUT_MS);
    expect(gitTimeoutMs(["-c", "a.b=c", "fetch", "origin"])).toBe(CLONE_TIMEOUT_MS);
    expect(gitTimeoutMs(["-C", "/x", "clone"])).toBe(CLONE_TIMEOUT_MS);
    expect(gitTimeoutMs(["status"])).toBe(GIT_TIMEOUT_MS);
    expect(gitTimeoutMs(["rev-parse", "HEAD"], { timeoutMs: 5_000 })).toBe(5_000);
    // A longer limit of the runner is kept; a transfer limit set wins.
    expect(gitTimeoutMs(["fetch"], { timeoutMs: 20 * 60_000 })).toBe(20 * 60_000);
    expect(gitTimeoutMs(["clone"], { timeoutMs: 5_000, transferTimeoutMs: 50 })).toBe(50);
    expect(gitSubcommand(["--version"])).toBe("git");
  });

  it("says that the time limit was reached when it stopped git", async () => {
    // `hash-object --stdin` waits on its open input until the limit stops it.
    const runner = createGitRunner({ allowLocal: true, timeoutMs: 200 });
    const failure = await runner({ args: ["hash-object", "--stdin"] }).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).message).toContain(
      "git hash-object failed: time limit of 200 ms reached",
    );
    expect((failure as GitError).failure).toBe("timeout");
    expect((failure as GitError).exitCode).toBeUndefined();
    expect(isTransientGitError(failure)).toBe(true);
    expect(formatLimit(CLONE_TIMEOUT_MS)).toBe("10 minutes");
    expect(formatLimit(60_000)).toBe("1 minute");
    expect(formatLimit(5_000)).toBe("5 s");
  });

  it("tells a network failure from others", () => {
    expect(isTransientGitError(new GitError("git fetch failed: fatal: early EOF", 128))).toBe(true);
    expect(isTransientGitError(new GitError("git clone failed: not found", 128))).toBe(false);
    expect(isTransientGitError(new GitError("git clone failed: x", undefined, "buffer"))).toBe(
      false,
    );
    expect(isTransientGitError(new Error("Could not resolve host"))).toBe(false);
  });
});

describe("git runner", () => {
  it("redacts secrets in the first line of git's stderr", async () => {
    const runner = createGitRunner({
      allowLocal: true,
      env: { PATH: process.env.PATH, SONAR_TOKEN: "SECRETVALUE1234" },
    });
    const failure = await runner({
      args: ["clone", "--quiet", "--", "/no/SECRETVALUE1234/repo", "/no/dest"],
    }).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(GitError);
    expect((failure as Error).message).toContain("git clone failed");
    expect((failure as Error).message).not.toContain("SECRETVALUE1234");
    expect((failure as GitError).exitCode).toBe(128);
  });

  it("gives no exit code for a buffer overflow", async () => {
    const runner = createGitRunner({ allowLocal: true, maxBuffer: 1 });
    const failure = await runner({ args: ["--version"] }).catch((e: Error) => e);
    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).exitCode).toBeUndefined();
    expect((failure as GitError).failure).toBe("buffer");
    expect((failure as Error).message).not.toContain("time limit");
  });

  it("passes the token only through the environment", async () => {
    const seen: string[] = [];
    const runner = createGitRunner({
      allowLocal: true,
      tokenVariable: "TEST_GIT_TOKEN",
      env: { PATH: process.env.PATH, TEST_GIT_TOKEN: "s3cret" },
    });
    // `git config --get-all` shows the injected header from GIT_CONFIG_*, proving the route.
    const result = await runner({ args: ["config", "--get", "http.extraHeader"] });
    seen.push(result.stdout);
    expect(seen[0]).toContain(`Basic ${Buffer.from("x-access-token:s3cret").toString("base64")}`);
    const failure = await runner({ args: ["no-such-subcommand", "s3cret"] }).catch((e: Error) => e);
    expect((failure as Error).message).not.toContain("s3cret");
  });
});

describe("Maven build output", () => {
  it("hides the target/ of each module, not a target package, and shows tracked changes", async () => {
    const root = await fresh();
    const origin = join(root, "origin repo");
    await mkdir(join(origin, "lib", "target"), { recursive: true });
    await mkdir(join(origin, "core", "src", "main", "java", "target"), { recursive: true });
    await real({ args: ["init", "--quiet", "-b", "main"], cwd: origin });
    await writeFile(join(origin, "a.txt"), "one\n");
    for (const pom of ["pom.xml", "core/pom.xml", "lib/pom.xml"])
      await writeFile(join(origin, pom), "<project/>\n");
    // A pom.xml below a source root is not a module.
    await writeFile(join(origin, "core", "src", "main", "java", "target", "pom.xml"), "<x/>\n");
    await writeFile(join(origin, "lib", "target", "tracked.txt"), "kept\n");
    await real({ args: ["add", "."], cwd: origin });
    await real({ args: [...IDENTITY, "commit", "--quiet", "-m", "first"], cwd: origin });
    const commit = await resolveCommit(origin, "HEAD", real);
    const env = { SUNSET_HOME: join(root, "home") };
    const options: WorktreeOptions = { run: real, env, emit: () => undefined };
    const clone = await ensureClone({ name: "tracked-target", url: origin }, options);
    // An exclude of an older run: its bare `target/` line goes, the user's own lines stay.
    const exclude = join(clone, ".git", "info", "exclude");
    await mkdir(join(clone, ".git", "info"), { recursive: true });
    await writeFile(exclude, "*.log\ntarget/\n");
    const request: WorktreeRequest = {
      repo: "tracked-target",
      module: "m",
      attempt: 1,
      baseCommit: commit,
      onDirty: "recreate",
    };
    const made = await prepareWorktree(clone, request, options);
    const lines = (await readFile(exclude, "utf8")).split("\n");
    expect(lines).toContain("*.log");
    expect(lines).not.toContain("target/");
    const block = [
      BUILD_OUTPUT_BEGIN,
      "/core/target/",
      "/lib/target/",
      "/target/",
      BUILD_OUTPUT_END,
    ];
    expect(lines.filter((l) => l.endsWith("target/") || l.startsWith("# sunset"))).toEqual(block);
    // Build output at the root and in a nested module is not seen.
    await mkdir(join(made.path, "target", "classes"), { recursive: true });
    await writeFile(join(made.path, "target", "classes", "A.class"), "x");
    await mkdir(join(made.path, "core", "target"), { recursive: true });
    await writeFile(join(made.path, "core", "target", "report.xml"), "<r/>");
    await writeFile(join(made.path, "lib", "target", "new.txt"), "untracked\n");
    const status = async (): Promise<string> =>
      (
        await real({ args: ["status", "--porcelain", "--untracked-files=all"], cwd: made.path })
      ).stdout.trim();
    expect(await status()).toBe("");
    // A tracked file below a folder named target still shows its change.
    await writeFile(join(made.path, "lib", "target", "tracked.txt"), "changed\n");
    expect(await status()).toBe("M lib/target/tracked.txt");
    // A new source file in a package named target is seen.
    await writeFile(join(made.path, "core", "src", "main", "java", "target", "Foo.java"), "x");
    expect(await status()).toBe("M lib/target/tracked.txt\n?? core/src/main/java/target/Foo.java");
    // Preparing again finds the same modules and leaves the file as it is.
    const text = await readFile(exclude, "utf8");
    await prepareWorktree(clone, { ...request, onDirty: "keep" }, options);
    expect(await readFile(exclude, "utf8")).toBe(text);
  });

  it("replaces only the crew's block of build output paths", () => {
    const old = `a\n${BUILD_OUTPUT_BEGIN}\n/x/target/\n${BUILD_OUTPUT_END}\nb\ntarget/\n`;
    expect(withBuildOutputBlock(old, ["/target/"])).toBe(
      `a\nb\n${BUILD_OUTPUT_BEGIN}\n/target/\n${BUILD_OUTPUT_END}\n`,
    );
    expect(withBuildOutputBlock(old, [])).toBe("a\nb\n");
    expect(withBuildOutputBlock("", [])).toBe("");
  });
});
