import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

export type EnvSource = Readonly<Record<string, string | undefined>>;

/**
 * Root for temporary files, worktrees and run state. `SUNSET_HOME` wins when set,
 * otherwise `~/.cache/sunset-shift`. Never `/tmp`.
 */
export function sunsetHome(env: EnvSource = process.env, home: string = homedir()): string {
  const fromEnv = env.SUNSET_HOME?.trim();
  if (fromEnv !== undefined && fromEnv !== "") {
    return resolve(fromEnv);
  }
  return join(home, ".cache", "sunset-shift");
}

const SLUG_CHARS = /^[A-Za-z0-9_.-]+$/;
const SLUG_INVALID_CHAR = /[^A-Za-z0-9_.-]/g;
const SLUG_MAX_READABLE = 80;

/** The Maven local repository Tirion writes to, inside its worktree; never part of a patch. */
export const MAVEN_LOCAL_DIR = ".sunset-m2";

/** The crew's scratch folder inside a worktree (Tirion's TMPDIR); never part of a patch. */
export const SCRATCH_DIR = ".sunset-tmp";

/**
 * A worktree name for a module id such as the Maven `group:artifact`. The result matches
 * `[A-Za-z0-9_.-]+`, is never `.` or `..`, and differs for different ids: an id that is already a
 * valid name of fair length stays as it is, any other gets each bad character replaced by `_` and
 * ten hex digits of the SHA-256 of the whole id at the end.
 */
export function moduleSlug(id: string): string {
  if (
    id.length > 0 &&
    id.length <= SLUG_MAX_READABLE &&
    SLUG_CHARS.test(id) &&
    id !== "." &&
    id !== ".."
  ) {
    return id;
  }
  const readable = id.slice(0, SLUG_MAX_READABLE).replace(SLUG_INVALID_CHAR, "_");
  const hash = createHash("sha256").update(id).digest("hex").slice(0, 10);
  return `${readable === "." || readable === ".." ? "_" : readable}-${hash}`;
}

/**
 * Throws unless the real location of `target` is strictly below `SUNSET_HOME/<area>`. Real paths are
 * compared, so a symbolic link in the way is followed. A path that cannot be resolved is refused.
 */
function assertBelow(
  target: string,
  area: "worktrees" | "clones",
  env: EnvSource,
  what: string,
): void {
  let real: string;
  let root: string;
  try {
    real = realpathSync(target);
    root = realpathSync(join(sunsetHome(env), area));
  } catch (error) {
    throw new Error(
      `refusing to ${what} ${target}: its real path cannot be resolved (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const rel = relative(root, real);
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`refusing to ${what} ${target}: it is not below SUNSET_HOME/${area}`);
  }
}

/** A worktree is only reset, cleaned or removed when it is a copy below `SUNSET_HOME/worktrees`. */
export function assertWorktreeInHome(worktree: string, env: EnvSource = process.env): void {
  assertBelow(worktree, "worktrees", env, "reset, clean or remove");
}

/** A clone is only removed when it is below `SUNSET_HOME/clones`. */
export function assertCloneInHome(clone: string, env: EnvSource = process.env): void {
  assertBelow(clone, "clones", env, "remove");
}

/** A path below `sunsetHome()`. */
export function sunsetPath(parts: readonly string[], env: EnvSource = process.env): string {
  return join(sunsetHome(env), ...parts);
}
