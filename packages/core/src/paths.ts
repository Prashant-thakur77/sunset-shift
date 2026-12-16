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

/** A path below `sunsetHome()`. */
export function sunsetPath(parts: readonly string[], env: EnvSource = process.env): string {
  return join(sunsetHome(env), ...parts);
}
