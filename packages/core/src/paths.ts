import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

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

/** A path below `sunsetHome()`. */
export function sunsetPath(parts: readonly string[], env: EnvSource = process.env): string {
  return join(sunsetHome(env), ...parts);
}
