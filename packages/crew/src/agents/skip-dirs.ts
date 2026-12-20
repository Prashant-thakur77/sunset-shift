/**
 * Directories that are never part of a module's patch: VCS data, dependencies, build output and the
 * crew's own Maven and scratch directories. The codemod's patch hash (`snapshotTree`) does not
 * descend into them, and the Gatekeeper leaves them out of the pushed patch, so the pushed commit
 * holds exactly the hashed files.
 */
import { MAVEN_LOCAL_DIR, SCRATCH_DIR } from "@sunset-shift/core";

export const SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "target",
  MAVEN_LOCAL_DIR,
  SCRATCH_DIR,
]);

/**
 * True when a POSIX relative path lies below a skipped directory: any directory segment (every
 * segment but the file name) is in `SKIP_DIRS`. This is the rule `snapshotTree` applies while it
 * walks, where only directories are tested against the set.
 */
export function isInSkippedDir(path: string): boolean {
  const segments = path.split("/");
  return segments.slice(0, -1).some((segment) => SKIP_DIRS.has(segment));
}
