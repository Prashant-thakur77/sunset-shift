/**
 * The pipeline's own place in a module (task 100): one JSON file per module in the night's run
 * folder, written to a temporary name and renamed, so a kill leaves the old file or the new one and
 * never half of one. A restart of the same epoch goes on from it instead of from the first step.
 *
 * The file is local and below the run folder: writing and removing it is repeatable and no write
 * that leaves the machine. The pipeline emits the events of every read, write and removal.
 */
import { rmSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Manifest, manifestHashMatches } from "@sunset-shift/challenger";
import type { CrewEvent, EnvSource, Refusal, Verdict } from "@sunset-shift/core";
import { createGitRunner, resetWorktreeToBase } from "@sunset-shift/tools";
import {
  changedFromBase,
  patchHashOf,
  type Residue,
  snapshotTree,
  type TreeGit,
} from "./agents/codemod.js";
import type { PatchSource } from "./agents/gatekeeper.js";
import type { AttemptEvidence } from "./agents/migrator.js";

export const CHECKPOINT_VERSION = 1;

/**
 * `migrate`: the codemod is done and the Migrator works on its residue or on refusals sent back.
 * `gates`: a patch the Challenger accepted goes to the Gatekeeper.
 */
export type CheckpointStage = "migrate" | "gates";

/** The gate finding the Migrator answers in a round sent back; as `GateFinding` of the pipeline. */
export interface CheckpointFinding {
  patchHash: string;
  baseCommit: string;
  gate: string;
  finding: string;
  /** The head commit the gate refused; absent in a file written before task 106. */
  headSha?: string;
}

/** One refusal of the Challenger kept over all rounds: its reason and the first line of its evidence. */
export interface StandingRefusal {
  reason: string;
  evidence: string;
}

export interface ModuleCheckpoint {
  version: typeof CHECKPOINT_VERSION;
  epoch: string;
  repo: string;
  module: string;
  pack: string;
  baseCommit: string;
  /** `manifestHash(manifest)`; a file whose manifest hashes to anything else is damaged. */
  manifestHash: string;
  stage: CheckpointStage;
  manifest: Manifest;
  residue: Residue;
  patchHash: string;
  /** The Challenger's accepted verdict of `patchHash`; always set at `gates`. */
  verdict?: Verdict;
  patchSource?: PatchSource;
  workerSessionId?: string;
  attempts: number;
  environmentRetries: number;
  flakyReruns: number;
  restoredWorkflowFiles: string[];
  /** One-line notes for the pull request's text; absent in a file written before them. */
  bodyNotes?: string[];
  /**
   * Every restored test file the outcome names (task 103b), sorted. Absent in a file written before
   * it: then they are read from the codemod's evidence, which names at most `RESTORED_TESTS_SHOWN`.
   */
  restoredTestFiles?: string[];
  /**
   * The Challenger's refusals of earlier attempts that still hold (`standing` of the pipeline); absent
   * in a file written before it.
   */
  standing?: StandingRefusal[];
  /** The refusals sent back to the Migrator, each with the attempt it answered (0: the codemod's). */
  evidence: AttemptEvidence[];
  /** The refusals of the report that sent the patch back; they end a refused module. */
  refusals: Refusal[];
  finding?: CheckpointFinding;
  /** The pull request of the report that sent the patch back. */
  pullRequest?: number;
  /** Times Tirion already left the refused patch unchanged in this round. */
  unchangedTimes: number;
  /** Rounds sent back to the Migrator so far (0: the Migrator's first run after the codemod). */
  round: number;
  /** The Gatekeeper loop the module stood in. */
  loop: number;
  /**
   * Rounds sent back to the Migrator tonight because a person refused with a reason; absent when none.
   * It is written before a round starts, so a restart neither loses the count nor runs the round twice.
   */
  personRounds?: number;
}

export type CheckpointRead =
  | { state: "none" }
  | { state: "damaged"; reason: string }
  | { state: "found"; checkpoint: ModuleCheckpoint };

/** The checkpoint file of the module `key` in the run folder `runDir`. */
export const checkpointFile = (runDir: string, key: string): string =>
  join(runDir, "checkpoints", `${key}.json`);

/** Writes the checkpoint to a temporary name beside it and renames it into place. */
export async function writeCheckpoint(path: string, checkpoint: ModuleCheckpoint): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(checkpoint)}\n`);
  await rename(tmp, path);
}

/** Removes the checkpoint; a missing file is no error. */
export function removeCheckpoint(path: string): void {
  rmSync(path, { force: true });
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/** Why `value` is not a checkpoint, or `undefined` when it is one. */
function damage(value: unknown): string | undefined {
  if (!isObject(value)) return "the file holds no object";
  if (value.version !== CHECKPOINT_VERSION) return "the file has another version";
  for (const field of [
    "epoch",
    "repo",
    "module",
    "pack",
    "baseCommit",
    "manifestHash",
    "patchHash",
  ])
    if (typeof value[field] !== "string") return `the file has no ${field}`;
  if (value.stage !== "migrate" && value.stage !== "gates") return "the file has no stage";
  for (const field of [
    "attempts",
    "environmentRetries",
    "flakyReruns",
    "unchangedTimes",
    "round",
    "loop",
  ])
    if (!isCount(value[field])) return `the file has no ${field}`;
  for (const field of ["restoredWorkflowFiles", "evidence", "refusals"])
    if (!Array.isArray(value[field])) return `the file has no ${field}`;
  if (
    value.restoredTestFiles !== undefined &&
    !(
      Array.isArray(value.restoredTestFiles) &&
      value.restoredTestFiles.every((file) => typeof file === "string")
    )
  )
    return "the restored test files are damaged";
  if (
    value.bodyNotes !== undefined &&
    !(Array.isArray(value.bodyNotes) && value.bodyNotes.every((note) => typeof note === "string"))
  )
    return "the body notes are damaged";
  if (
    value.standing !== undefined &&
    !(
      Array.isArray(value.standing) &&
      value.standing.every(
        (s) => isObject(s) && typeof s.reason === "string" && typeof s.evidence === "string",
      )
    )
  )
    return "the standing refusals are damaged";
  if (value.personRounds !== undefined && !isCount(value.personRounds))
    return "the person rounds are damaged";
  if (!isObject(value.residue)) return "the file has no residue";
  if (!isObject(value.manifest)) return "the file has no manifest";
  if (value.verdict !== undefined && !isObject(value.verdict)) return "the verdict is damaged";
  if (value.finding !== undefined && !isObject(value.finding)) return "the finding is damaged";
  if (value.pullRequest !== undefined && !isCount(value.pullRequest))
    return "the pull request is damaged";
  if (
    typeof value.manifestHash !== "string" ||
    !manifestHashMatches(value.manifest as unknown as Manifest, value.manifestHash)
  )
    return "the manifest does not hash to the recorded hash";
  return undefined;
}

/** Reads the checkpoint at `path`: none, damaged with the reason, or found. */
export async function readCheckpoint(path: string): Promise<CheckpointRead> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { state: "none" };
    return { state: "damaged", reason: "the file could not be read" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { state: "damaged", reason: "the file is not valid JSON" };
  }
  const reason = damage(parsed);
  if (reason !== undefined) return { state: "damaged", reason };
  return { state: "found", checkpoint: parsed as ModuleCheckpoint };
}

/** `git diff` and `ls-files` of one module's worktree are local and take seconds. */
const PATCH_GIT_TIMEOUT_MS = 60_000;
/** The names of the changed files of a large repository fit in 32 MiB. */
const PATCH_GIT_MAX_BUFFER = 32 * 1024 * 1024;
const patchRunner = createGitRunner({
  timeoutMs: PATCH_GIT_TIMEOUT_MS,
  maxBuffer: PATCH_GIT_MAX_BUFFER,
});
const patchGit: TreeGit = async (cwd, args) => (await patchRunner({ cwd, args })).stdout;

/**
 * `reset --hard` and `clean -ffdx` of one worktree rewrite its files locally: two minutes cover a
 * large repository with its build output. Their output is quiet; `status` lists the changed files,
 * which fit in the buffer of `worktreePatchHash`.
 */
const RESET_GIT_TIMEOUT_MS = 120_000;
const resetRunner = createGitRunner({
  timeoutMs: RESET_GIT_TIMEOUT_MS,
  maxBuffer: PATCH_GIT_MAX_BUFFER,
});

/**
 * Brings the module's worktree back to `baseCommit` before a run that starts from the beginning
 * (task 101) and answers how many changed files were thrown away. Local, repeatable and inside
 * `SUNSET_HOME` only (`resetWorktreeToBase`); the steps arrive at `emit`.
 */
export async function resetWorktreeForStart(
  dir: string,
  baseCommit: string,
  place: { repo: string; module: string },
  emit: (event: Omit<CrewEvent, "ts" | "epoch" | "agent">) => void,
  env?: EnvSource,
): Promise<number> {
  const { removed } = await resetWorktreeToBase(
    dir,
    baseCommit,
    { run: resetRunner, emit, ...(env === undefined ? {} : { env }) },
    place,
  );
  return removed;
}

/**
 * The patch hash of the worktree as it is now, by the codemod's and the Migrator's rule: every file
 * that differs from the base commit. Throws when git cannot read the worktree.
 */
export async function worktreePatchHash(
  dir: string,
  baseCommit: string,
  git: TreeGit = patchGit,
): Promise<string> {
  const changed = await changedFromBase(dir, git, baseCommit);
  return patchHashOf(changed, await snapshotTree(dir));
}
