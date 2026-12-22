import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sunsetPath } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { createGitRunner, type GitRunner } from "./run.js";
import {
  ensureClone,
  holdWorktree,
  isWorktreeHeld,
  prepareWorktree,
  removeWorktree,
  resolveCommit,
  type WorktreeOptions,
  type WorktreeRequest,
} from "./worktree.js";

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

async function commitFile(repo: string, file: string, text: string): Promise<string> {
  await mkdir(join(repo, file, ".."), { recursive: true });
  await writeFile(join(repo, file), text);
  await real({ args: ["add", "--", file], cwd: repo });
  await real({ args: [...IDENTITY, "commit", "--quiet", "-m", `add ${file}`], cwd: repo });
  return resolveCommit(repo, "HEAD", real);
}

interface Seen {
  kind: string;
  data: unknown;
}

/**
 * A repository whose `main` moves from `old` to `moved` (a merged test pull request adds a test
 * file), a clone that knows both, and a worktree of each case's module made at `old`.
 */
describe("a worktree follows the base commit the caller asks for", () => {
  let clone = "";
  let old = "";
  let moved = "";
  let options: WorktreeOptions;
  const seen: Seen[] = [];
  const TEST_FILE = "core/src/test/java/FooTest.java";

  beforeAll(async () => {
    const base = sunsetPath(["tests", "worktree base test"]);
    await mkdir(base, { recursive: true });
    const root = await mkdtemp(join(base, "case "));
    const origin = join(root, "origin repo");
    await mkdir(origin, { recursive: true });
    await real({ args: ["init", "--quiet", "-b", "main"], cwd: origin });
    old = await commitFile(origin, "core/src/main/java/Foo.java", "class Foo {}\n");
    const env = { SUNSET_HOME: join(root, "home") };
    options = { run: real, env, emit: (e) => seen.push({ kind: e.kind, data: e.data }) };
    clone = await ensureClone({ name: "fleet", url: origin }, options);
    moved = await commitFile(origin, TEST_FILE, "class FooTest {}\n");
    await ensureClone({ name: "fleet", url: origin, refresh: true }, options);
    expect(await resolveCommit(clone, "origin/main", real)).toBe(moved);
  });

  const request = (module: string, extra: Partial<WorktreeRequest> = {}): WorktreeRequest => ({
    repo: "fleet",
    module,
    attempt: 1,
    baseCommit: old,
    onDirty: "keep",
    epoch: "2026-12-21",
    ...extra,
  });
  const head = async (path: string): Promise<string> =>
    (await real({ args: ["rev-parse", "HEAD"], cwd: path })).stdout.trim();
  const dirty = async (path: string): Promise<void> => {
    await writeFile(join(path, "core/src/main/java/Foo.java"), "class Foo { int x; }\n");
  };
  const movedEvents = () => seen.filter((e) => e.kind === "worktree_base_moved");

  it("makes a clean worktree again at the new commit, and says the branch moved", async () => {
    const first = await prepareWorktree(clone, request("clean", { onDirty: "recreate" }), options);
    expect(first.baseCommit).toBe(old);
    const next = await prepareWorktree(
      clone,
      request("clean", { onDirty: "recreate", baseCommit: moved, epoch: "2026-12-22" }),
      options,
    );
    expect(next).toMatchObject({ path: first.path, baseCommit: moved, recreated: true });
    expect(await head(next.path)).toBe(moved);
    expect(await exists(join(next.path, TEST_FILE))).toBe(true);
    expect(movedEvents().at(-1)?.data).toMatchObject({ module: "clean", from: old, to: moved });
    const record = JSON.parse(await readFile(`${next.path}.json`, "utf8")) as unknown;
    expect(record).toEqual({ baseCommit: moved, state: "ready", epoch: "2026-12-22" });
  });

  it("makes a dirty worktree of an earlier epoch again at the new commit", async () => {
    const first = await prepareWorktree(clone, request("dirty"), options);
    await dirty(first.path);
    const next = await prepareWorktree(
      clone,
      request("dirty", { baseCommit: moved, epoch: "2026-12-22" }),
      options,
    );
    expect(next).toMatchObject({ baseCommit: moved, recreated: true, dirty: false });
    expect(await readFile(join(next.path, "core/src/main/java/Foo.java"), "utf8")).toBe(
      "class Foo {}\n",
    );
    expect(await exists(join(next.path, TEST_FILE))).toBe(true);
  });

  it("keeps the recorded commit on a restart in the same epoch, with its unfinished work", async () => {
    const first = await prepareWorktree(clone, request("crash"), options);
    await dirty(first.path);
    const before = movedEvents().length;
    const restart = await prepareWorktree(clone, request("crash", { baseCommit: moved }), options);
    expect(restart).toMatchObject({ baseCommit: old, recreated: false, dirty: true });
    expect(await head(restart.path)).toBe(old);
    expect(movedEvents()).toHaveLength(before);
    expect(seen.find((e) => e.kind === "worktree_base_kept")?.data).toMatchObject({
      baseCommit: old,
      requested: moved,
      keptFor: "same_epoch_restart",
    });
  });

  it("keeps the recorded commit for a carried approval in a new epoch", async () => {
    const first = await prepareWorktree(clone, request("carried"), options);
    await dirty(first.path);
    const carried = await prepareWorktree(
      clone,
      request("carried", {
        baseCommit: moved,
        epoch: "2026-12-22",
        carriedOver: "its approval was decided",
      }),
      options,
    );
    expect(carried).toMatchObject({ baseCommit: old, dirty: true });
    expect(seen.filter((e) => e.kind === "worktree_base_kept").at(-1)?.data).toMatchObject({
      keptFor: "carried_over",
    });
  });

  it("starts at the merge commit in the same epoch once a test pull request was merged", async () => {
    const first = await prepareWorktree(clone, request("merged"), options);
    expect(await exists(join(first.path, TEST_FILE))).toBe(false);
    const next = await prepareWorktree(
      clone,
      request("merged", { baseCommit: moved, fromStart: true }),
      options,
    );
    expect(next).toMatchObject({ baseCommit: moved, recreated: true });
    expect(await exists(join(next.path, TEST_FILE))).toBe(true);
    // A crash in that run, after the move: the worktree of the merge commit is kept as it is.
    await dirty(next.path);
    const restart = await prepareWorktree(
      clone,
      request("merged", { baseCommit: moved, fromStart: true }),
      options,
    );
    expect(restart).toMatchObject({ baseCommit: moved, dirty: true, recreated: false });
  });

  it("makes a worktree whose directory is gone at the new commit", async () => {
    const first = await prepareWorktree(clone, request("gone"), options);
    await removeWorktree(clone, first.path, options);
    const next = await prepareWorktree(
      clone,
      request("gone", { baseCommit: moved, epoch: "2026-12-22" }),
      options,
    );
    expect(next).toMatchObject({ baseCommit: moved, recreated: false });
    expect(await head(next.path)).toBe(moved);
  });

  it("never removes a worktree a session of this process works in", async () => {
    const first = await prepareWorktree(clone, request("busy"), options);
    const release = holdWorktree(first.path);
    const again = holdWorktree(first.path);
    const next = request("busy", { baseCommit: moved, epoch: "2026-12-22" });
    await expect(prepareWorktree(clone, next, options)).rejects.toThrow("in use by a session");
    await expect(removeWorktree(clone, first.path, options)).rejects.toThrow("in use");
    expect(await head(first.path)).toBe(old);
    expect(seen.at(-1)?.kind).toBe("worktree_failed");
    release();
    release(); // once only: the second session still holds it
    expect(isWorktreeHeld(first.path)).toBe(true);
    again();
    expect(isWorktreeHeld(first.path)).toBe(false);
    expect(await prepareWorktree(clone, next, options)).toMatchObject({ baseCommit: moved });
  });

  it("recovers on the next start when git worktree add fails after the removal", async () => {
    const first = await prepareWorktree(clone, request("torn"), options);
    let fail = true;
    const failing: GitRunner = async (spec) => {
      if (fail && spec.args[0] === "worktree" && spec.args[1] === "add") {
        fail = false;
        throw new Error("worktree add failed");
      }
      return real(spec);
    };
    const next = request("torn", { baseCommit: moved, epoch: "2026-12-22" });
    await expect(prepareWorktree(clone, next, { ...options, run: failing })).rejects.toThrow(
      "worktree add failed",
    );
    expect(await exists(first.path)).toBe(false);
    const record = JSON.parse(await readFile(`${first.path}.json`, "utf8")) as unknown;
    expect(record).toEqual({ baseCommit: moved, state: "creating", epoch: "2026-12-22" });
    // The same epoch starts again: the record says `creating` at the new commit, which is made.
    const recovered = await prepareWorktree(clone, next, options);
    expect(recovered).toMatchObject({ baseCommit: moved, dirty: false });
    expect(await head(recovered.path)).toBe(moved);
  });
});
