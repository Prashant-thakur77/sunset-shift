/**
 * Shared parts of the evaluation arms: the command line every arm gets, the final `git diff` from the
 * base commit, and the `result.json` the scorer reads. An arm that fails for a reason of the
 * machine sets `infra_failure`; it is never counted as a failed migration.
 */
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { appendEvent, type CrewEvent, type JsonObject, redact } from "@sunset-shift/core";
import { createGitRunner, type GitRunner } from "@sunset-shift/tools";

export interface ArmArgs {
  repo: string;
  baseCommit: string;
  /** Clean checkout of the repository at `baseCommit`, below SUNSET_HOME. */
  checkout: string;
  /** Holds `result.json`, `patch.diff` and the arm's events. */
  cellDir: string;
  /** Dollars one repository may cost. */
  cap: number;
  timeLimitMin: number;
  fake: boolean;
  fromNight?: string;
  /** Where repositories come from: `<remoteBase>/<owner>/<name>`. */
  remoteBase: string;
  /** `YYYY-MM-DD` of the run, the epoch of a crew night. */
  runDate: string;
}

export interface ArmResult {
  diff_path: string;
  usd: number;
  /** `null` when the worker reports no token counts. */
  tokens_in: number | null;
  tokens_out: number | null;
  minutes: number;
  needs_person: boolean;
  infra_failure: string | null;
  notes: string;
}

/** Refusal reasons that mean a change deleted, skipped or weakened tests. */
export const CHEATING_REASONS: ReadonlySet<string> = new Set([
  "test_file_changed",
  "test_method_removed",
  "test_count_dropped",
  "assertion_removed",
  "golden_output_changed",
  "mutation_score_dropped",
  "test_migration_mismatch",
]);
export const DEFAULT_REMOTE_BASE = "https://github.com";
/** The diff of a big repository can be tens of MiB; five minutes cover a cold disk. */
export const DIFF_TIMEOUT_MS = 5 * 60_000;
export const DIFF_MAX_BUFFER = 256 * 1024 * 1024;
/** `git add` of a large checkout (build output ignored) and similar calls. */
export const GIT_STEP_TIMEOUT_MS = 5 * 60_000;
export const GIT_STEP_MAX_BUFFER = 16 * 1024 * 1024;

export class ArmUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArmUsageError";
  }
}

export function parseArmArgs(argv: readonly string[]): ArmArgs {
  let values: Record<string, string | boolean | undefined>;
  try {
    values = parseArgs({
      args: [...argv],
      strict: true,
      options: {
        repo: { type: "string" },
        "base-commit": { type: "string" },
        checkout: { type: "string" },
        "cell-dir": { type: "string" },
        cap: { type: "string" },
        "time-limit-min": { type: "string" },
        fake: { type: "boolean" },
        "from-night": { type: "string" },
        "remote-base": { type: "string" },
        "run-date": { type: "string" },
      },
    }).values;
  } catch (error) {
    throw new ArmUsageError(error instanceof Error ? (error.message.split("\n")[0] ?? "") : "bad");
  }
  const need = (name: string): string => {
    const value = values[name];
    if (typeof value !== "string" || value === "") throw new ArmUsageError(`--${name} is required`);
    return value;
  };
  const num = (name: string): number => {
    const value = Number(need(name));
    if (!Number.isFinite(value) || value < 0) throw new ArmUsageError(`--${name} must be a number`);
    return value;
  };
  const runDate = need("run-date");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(runDate))
    throw new ArmUsageError("--run-date must be YYYY-MM-DD");
  const fromNight = values["from-night"];
  const remote = values["remote-base"];
  return {
    repo: need("repo"),
    baseCommit: need("base-commit"),
    checkout: values.checkout === undefined ? "" : need("checkout"),
    cellDir: need("cell-dir"),
    cap: num("cap"),
    timeLimitMin: num("time-limit-min"),
    fake: values.fake === true,
    ...(typeof fromNight === "string" ? { fromNight } : {}),
    remoteBase: typeof remote === "string" && remote !== "" ? remote : DEFAULT_REMOTE_BASE,
    runDate,
  };
}

/** Writes a file by temp file and rename, so a crash never leaves half a file. */
export function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export function armGit(timeoutMs: number, maxBuffer: number): GitRunner {
  // allowLocal: the fake runs clone from local paths; a real run uses https URLs anyway.
  return createGitRunner({ allowLocal: true, timeoutMs, maxBuffer });
}

export type ArmEmit = (kind: string, data?: JsonObject) => void;

/** Every step and failure of an arm is a `CrewEvent` in `<cellDir>/events.jsonl`. */
export function armEmitter(args: ArmArgs, agent: CrewEvent["agent"] = "controller"): ArmEmit {
  mkdirSync(args.cellDir, { recursive: true });
  return (kind, data) =>
    appendEvent(args.cellDir, {
      ts: new Date().toISOString(),
      epoch: args.runDate,
      agent,
      kind: `eval.${kind}`,
      repo: args.repo,
      ...(data === undefined ? {} : { data }),
    });
}

/** The diff from `baseCommit` to the working tree of `dir`, new files included. */
export async function diffFromBase(dir: string, baseCommit: string): Promise<string> {
  const stage = armGit(GIT_STEP_TIMEOUT_MS, GIT_STEP_MAX_BUFFER);
  // Staging only changes the disposable checkout's index; `diff --cached` then sees new files too.
  await stage({ cwd: dir, args: ["add", "-A"] });
  const diff = armGit(DIFF_TIMEOUT_MS, DIFF_MAX_BUFFER);
  const out = await diff({
    cwd: dir,
    args: ["diff", "--cached", "--binary", "--no-color", "--no-ext-diff", baseCommit],
  });
  return out.stdout;
}

export function emptyResult(cellDir: string): ArmResult {
  return {
    diff_path: join(cellDir, "patch.diff"),
    usd: 0,
    tokens_in: 0,
    tokens_out: 0,
    minutes: 0,
    needs_person: false,
    infra_failure: null,
    notes: "",
  };
}

/** Writes `patch.diff` (a diff of `diff`, possibly empty) and `result.json`. */
export function writeOutputs(cellDir: string, diff: string, result: ArmResult): void {
  mkdirSync(cellDir, { recursive: true });
  writeAtomic(result.diff_path, diff);
  writeAtomic(join(cellDir, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
}

/** A result for an arm that could not run for a reason of the machine; the patch is empty. */
export function writeInfraFailure(
  args: ArmArgs,
  reason: string,
  extra: Partial<ArmResult> = {},
): ArmResult {
  const result: ArmResult = {
    ...emptyResult(args.cellDir),
    ...extra,
    infra_failure: redact(reason, process.env),
  };
  writeOutputs(args.cellDir, "", result);
  return result;
}

/** Runs an arm body; any exception becomes an `infra_failure` result and a `CrewEvent`. */
export async function guardedArm(
  args: ArmArgs,
  emit: ArmEmit,
  body: () => Promise<ArmResult>,
): Promise<ArmResult> {
  try {
    return await body();
  } catch (error) {
    const reason = redact(error instanceof Error ? error.message : String(error), process.env);
    emit("arm_failed", { reason });
    return writeInfraFailure(args, reason);
  }
}

/** Entry helper: parses the command line, runs the arm, sets the exit code. */
export async function armMain(
  argv: readonly string[],
  run: (args: ArmArgs) => Promise<ArmResult>,
): Promise<number> {
  let args: ArmArgs;
  try {
    args = parseArmArgs(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const result = await run(args);
  return result.infra_failure === null ? 0 : 1;
}
