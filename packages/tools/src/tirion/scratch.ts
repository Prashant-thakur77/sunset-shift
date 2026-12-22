/**
 * The crew's scratch folder (`SCRATCH_DIR`, Tirion's TMPDIR) inside a worktree. Tirion may unpack
 * libraries there; none of it is part of a patch, so the folder is removed when a session has ended and
 * before the Challenger looks. A folder of that name that the repository tracks at the base commit is
 * the repository's own and is left alone.
 */
import { lstat, mkdir, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { assertWorktreeInHome, type EnvSource, SCRATCH_DIR } from "@sunset-shift/core";

/** Runs git in a directory with arguments as an array and answers its standard output. */
export type ScratchGit = (cwd: string, args: readonly string[]) => Promise<string>;

export type ScratchResult =
  /** Nothing of that name in the worktree. */
  | { status: "absent" }
  /** The repository tracks it at the base commit: left alone. */
  | { status: "tracked" }
  /** Removed; `link` when it was a symbolic link (the link alone is removed, never its target). */
  | { status: "removed"; link: boolean }
  | { status: "failed"; message: string };

/**
 * Removes `<worktree>/SCRATCH_DIR` unless the repository tracks it at `baseHead` (`null`: an unborn
 * branch, which tracks nothing). Only that one path is removed: the worktree must lie below
 * `SUNSET_HOME`, a symbolic link is unlinked and not followed, and `rm` does not follow links inside.
 * Safe to repeat: a second call finds nothing. Never throws; a failure is answered as `failed`.
 */
export async function clearScratch(
  git: ScratchGit,
  worktree: string,
  baseHead: string | null,
  env: EnvSource,
): Promise<ScratchResult> {
  const path = join(worktree, SCRATCH_DIR);
  try {
    const stat = await lstat(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    });
    if (stat === null) return { status: "absent" };
    assertWorktreeInHome(worktree, env);
    if (baseHead !== null) {
      const tracked = await git(worktree, [
        "ls-tree",
        "-z",
        "--name-only",
        baseHead,
        "--",
        SCRATCH_DIR,
      ]);
      if (tracked !== "") return { status: "tracked" };
    }
    if (stat.isSymbolicLink()) {
      await unlink(path);
      return { status: "removed", link: true };
    }
    await rm(path, { recursive: true, force: true });
    return { status: "removed", link: false };
  } catch (error) {
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}

/** Makes the scratch folder again for a run that follows a removal (as `prepareWorktree` does). */
export async function ensureScratchDir(worktree: string): Promise<void> {
  await mkdir(join(worktree, SCRATCH_DIR), { recursive: true });
}
