import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sunsetPath } from "@sunset-shift/core";
import {
  KILL_TEST_TIMEOUT_MS,
  killAll,
  spawnTs,
  waitExit,
  waitForLine,
} from "@sunset-shift/core/test-support";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clonePath,
  createGitRunner,
  ensureClone,
  prepareWorktree,
  resolveCommit,
  type WorktreeOptions,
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

  it("creates a worktree, reuses a clean one, recreates a dirty one at the recorded base", async () => {
    const clone = clonePath("demo", env);
    const request = { repo: "demo", module: "core", attempt: 1, baseCommit: commit };
    const first = await prepareWorktree(clone, request, options);
    expect(first.recreated).toBe(false);
    expect(await readFile(join(first.path, "a.txt"), "utf8")).toBe("one\n");

    const reused = await prepareWorktree(clone, request, options);
    expect(reused.path).toBe(first.path);
    expect(events).toContain("worktree_reused");

    await writeFile(join(first.path, "a.txt"), "changed\n");
    await writeFile(join(first.path, "stray.txt"), "x");
    // A caller asking for another base after a crash still gets the recorded one.
    const again = await prepareWorktree(clone, { ...request, baseCommit: "0".repeat(40) }, options);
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
      { repo: "demo", module: "half", attempt: 1, baseCommit: commit },
      options,
    );
    expect(made.recreated).toBe(true);
    expect(await exists(join(made.path, "partial.txt"))).toBe(false);
    expect(await exists(join(made.path, "a.txt"))).toBe(true);
  });

  it("refuses bad names, attempts and commits, and emits a failure event", async () => {
    const clone = clonePath("demo", env);
    const ok = { repo: "demo", module: "core", attempt: 1, baseCommit: commit };
    await expect(prepareWorktree(clone, { ...ok, module: "../x" }, options)).rejects.toThrow(
      "module",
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
        { repo: "k", module: "core", attempt: 1, baseCommit: base },
        options,
      );
      expect(await readFile(join(tree.path, "a.txt"), "utf8")).toBe("one\n");
    },
    KILL_TEST_TIMEOUT_MS,
  );
});

describe("git runner", () => {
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
