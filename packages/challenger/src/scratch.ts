/**
 * The crew's scratch folder (`SCRATCH_DIR`, Tirion's TMPDIR) is not part of a patch. A folder of that
 * name that the repository itself tracks is: the class scan reads it then.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SCRATCH_DIR } from "@sunset-shift/core";

const run = promisify(execFile);

/** `git ls-files` reads the index only: a few seconds is plenty, even on a slow disk. */
const LS_FILES_TIMEOUT_MS = 30_000;
/** The tracked paths below the folder: 16 MiB holds some hundred thousand of them. */
const LS_FILES_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Whether git tracks anything below `<worktree>/SCRATCH_DIR`. A directory that is not a git worktree,
 * or a git that fails, counts as untracked: the folder is then the crew's and is skipped.
 */
export async function scratchTracked(
  worktree: string,
  onError: (message: string) => void = () => undefined,
): Promise<boolean> {
  try {
    const { stdout } = await run("git", ["ls-files", "-z", "--", SCRATCH_DIR], {
      cwd: worktree,
      timeout: LS_FILES_TIMEOUT_MS,
      maxBuffer: LS_FILES_MAX_BUFFER,
    });
    return stdout.length > 0;
  } catch (error) {
    onError(error instanceof Error ? error.message : String(error));
    return false;
  }
}
