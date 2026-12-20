/**
 * The Scout's saved reports: one file per repository and epoch under
 * `SUNSET_HOME/scout/<epoch>/<owner>__<name>.json`, so a restarted controller reuses the work that
 * finished. A file is written to a temporary name in the same folder and then renamed, so a kill in
 * the middle of a write never leaves a half file at the final path.
 */
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type EnvSource, sunsetHome } from "@sunset-shift/core";
import type { ScoutReport } from "./agents/scout.js";

/** What the file holds: the report, the commit it describes and when it was written. */
export interface SavedScout {
  version: typeof SAVED_SCOUT_VERSION;
  sha: string;
  savedAt: string;
  report: ScoutReport;
}

/** The format version of the saved file; a file with another version is ignored. */
export const SAVED_SCOUT_VERSION = 1;

/** A saved report is far below this; a larger file is refused before it is read into memory. */
export const MAX_SAVED_BYTES = 256 * 1024 * 1024;

/** The file operations of a load; a test replaces them to see that a large file is not read. */
export interface ScoutReadFs {
  size(file: string): number;
  read(file: string): string;
}

const REAL_READ_FS: ScoutReadFs = {
  size: (file) => statSync(file).size,
  read: (file) => readFileSync(file, { encoding: "utf8", flag: "r" }),
};

/** The file operations of a save; a test replaces `rename` to look at the folder before it. */
export interface ScoutFs {
  rename(from: string, to: string): void;
}

const REAL_FS: ScoutFs = { rename: renameSync };

export function scoutDir(env: EnvSource, epoch: string): string {
  return join(sunsetHome(env), "scout", epoch);
}

export function scoutFile(env: EnvSource, epoch: string, repo: string): string {
  return join(scoutDir(env, epoch), `${repo.replace("/", "__")}.json`);
}

/** Writes atomically: a temporary file in the same folder, then a rename. */
export function saveScout(
  env: EnvSource,
  epoch: string,
  repo: string,
  saved: Omit<SavedScout, "version">,
  fs: ScoutFs = REAL_FS,
): string {
  const target = scoutFile(env, epoch, repo);
  mkdirSync(scoutDir(env, epoch), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify({ version: SAVED_SCOUT_VERSION, ...saved }), "utf8");
    fs.rename(temp, target);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temporary file may not exist; the original error is the one that matters.
    }
    throw error;
  }
  return target;
}

export type LoadedScout =
  | { status: "missing" }
  | { status: "invalid"; reason: string }
  | { status: "ok"; saved: SavedScout };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` has the shape of a `ScoutReport` (its top-level fields, not every nested one). */
function isScoutReport(value: unknown): value is ScoutReport {
  if (!isRecord(value)) return false;
  return (
    typeof value.repo === "string" &&
    typeof value.buildSystem === "string" &&
    Array.isArray(value.modules) &&
    Array.isArray(value.edges) &&
    Array.isArray(value.order) &&
    Array.isArray(value.units) &&
    Array.isArray(value.cycles) &&
    Array.isArray(value.problems) &&
    isRecord(value.totals) &&
    isRecord(value.sonar)
  );
}

/** Reads a saved report; the reason of an invalid file never contains the file's text. */
export function loadScout(
  env: EnvSource,
  epoch: string,
  repo: string,
  fs: ScoutReadFs = REAL_READ_FS,
  maxBytes: number = MAX_SAVED_BYTES,
): LoadedScout {
  const file = scoutFile(env, epoch, repo);
  let text: string;
  try {
    if (fs.size(file) > maxBytes)
      return { status: "invalid", reason: "the saved file is too large" };
    text = fs.read(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "invalid", reason: "the saved file cannot be read" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: "invalid", reason: "the saved file is not valid JSON" };
  }
  if (isRecord(parsed) && parsed.version === undefined)
    return { status: "invalid", reason: "the saved file has no format version" };
  if (isRecord(parsed) && parsed.version !== SAVED_SCOUT_VERSION)
    return {
      status: "invalid",
      reason: `the saved file has format version ${String(parsed.version)}, expected ${SAVED_SCOUT_VERSION}`,
    };
  if (!isRecord(parsed) || typeof parsed.sha !== "string" || typeof parsed.savedAt !== "string")
    return { status: "invalid", reason: "the saved file has no sha or time" };
  if (!isScoutReport(parsed.report))
    return { status: "invalid", reason: "the saved report is not a ScoutReport" };
  return {
    status: "ok",
    saved: {
      version: SAVED_SCOUT_VERSION,
      sha: parsed.sha,
      savedAt: parsed.savedAt,
      report: parsed.report,
    },
  };
}
