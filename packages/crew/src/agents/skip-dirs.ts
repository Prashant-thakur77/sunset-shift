/**
 * Directories that are never part of a module's patch: VCS data, dependencies, build output and the
 * crew's own Maven and scratch directories. The codemod's patch hash (`snapshotTree`) does not
 * descend into them, and the Gatekeeper leaves them out of the pushed patch, so the pushed commit
 * holds exactly the hashed files.
 *
 * Build output (`target`) is a directory of that name outside a source root: a Java package named
 * `target` (`src/main/java/com/acme/target/`) holds sources and is part of the patch. The worktree's
 * `info/exclude` names the `target` directory of each Maven module, which lies outside `src/` too.
 */
import { MAVEN_LOCAL_DIR, SCRATCH_DIR } from "@sunset-shift/core";

export const SKIP_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "target",
  MAVEN_LOCAL_DIR,
  SCRATCH_DIR,
]);

/** Names in `SKIP_DIRS` that are build output, skipped only outside a source root. */
export const BUILD_OUTPUT_DIRS: ReadonlySet<string> = new Set(["target"]);

/** The directory name of a source root: below one, a build output name is a package. */
export const SOURCE_ROOT = "src";

/**
 * Whether a directory named `name` is skipped; `inSource` is true when a directory above it is named
 * {@link SOURCE_ROOT}.
 */
export function isSkippedDirName(name: string, inSource: boolean): boolean {
  if (!SKIP_DIRS.has(name)) return false;
  return !(inSource && BUILD_OUTPUT_DIRS.has(name));
}

/**
 * True when a POSIX relative path lies below a skipped directory: a directory segment (every segment
 * but the file name) for which `isSkippedDirName` holds, a build output name counting only before the
 * first `src` segment. This is the rule `snapshotTree` applies while it walks.
 */
export function isInSkippedDir(path: string): boolean {
  let inSource = false;
  for (const segment of path.split("/").slice(0, -1)) {
    if (isSkippedDirName(segment, inSource)) return true;
    if (segment === SOURCE_ROOT) inSource = true;
  }
  return false;
}
