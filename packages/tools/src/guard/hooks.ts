import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareCodeUnits, type JsonObject } from "@sunset-shift/core";

/** Tools the frozen-path hook sees; the script blocks any other name it is given. */
export const FROZEN_HOOK_MATCHER = "write_file|apply_patch|shell|Write|Edit|Bash";
export const FROZEN_HOOK_ID = "sunset-frozen-paths";
/** Seconds Tirion waits for the hook; it reads one small file and one payload. */
export const FROZEN_HOOK_TIMEOUT_S = 10;

/**
 * The guard script next to this module: `frozen-paths.js` in `dist/`, else `frozen-paths.ts` in
 * `src/` (run with Node's type stripping); `undefined` when neither exists.
 */
export function frozenHookScript(
  here: string = dirname(fileURLToPath(import.meta.url)),
): string | undefined {
  for (const name of ["frozen-paths.js", "frozen-paths.ts"]) {
    const path = join(here, name);
    if (existsSync(path)) return path;
  }
  return undefined;
}

/** The frozen list file's text: sorted by code unit, one path per line, a trailing newline. */
export function frozenListText(paths: readonly string[]): string {
  const sorted = [...new Set(paths)].sort(compareCodeUnits);
  return sorted.length === 0 ? "" : `${sorted.join("\n")}\n`;
}

/** The `--hooks-config` document that runs the guard before every writing tool call. */
export function frozenHooksDocument(
  script: string,
  listFile: string,
  worktree: string,
  node: string = process.execPath,
): JsonObject {
  return {
    hooks: {
      PreToolUse: [
        {
          matcher: FROZEN_HOOK_MATCHER,
          hooks: [
            {
              id: FROZEN_HOOK_ID,
              command: node,
              args: [script, listFile, worktree],
              timeout: FROZEN_HOOK_TIMEOUT_S,
              onFailure: "block",
            },
          ],
        },
      ],
    },
  };
}
