/**
 * The release gate of one worker patch: capture, checks, review, merge decision, rest cycle and
 * `patch-release-gate --check`. Omega records the command status it is given and never runs the
 * command, so this module runs every check itself and hands Omega the status the exit code gives.
 * No input carries a status: a check is a command, and unknown keys are refused at run time. A
 * failed check becomes a blocking finding, so the review asks for changes, the merge is blocked and
 * the gate can not reach `consolidated`.
 *
 * A Tirion session that ended `failed` makes Omega's review add the required change `worker session
 * <id> ended failed` when no `--status` is given. With `acceptFailedSession` (the Gatekeeper only),
 * a session recorded exactly `failed` whose patch passed every check is approved by the crew: the
 * review gets `--status approved` and an `info` finding that says why. The session record keeps
 * `failed`. Any other status, and any failed check, leaves the call as it is without the option.
 */
import { createHash } from "node:crypto";
import {
  type CommandRunner,
  type EnvSource,
  type JsonObject,
  type JsonValue,
  redact as redactWith,
  runCommand,
} from "@sunset-shift/core";
import { workerEnv } from "../tirion/profile.js";
import { findSubagentSessionFile, subagentSessionFile } from "../tirion/worker.js";
import { type DelegatedContext, emitter, obj, omegaJson, omegaStores, str } from "./omega-cli.js";

/** One check: a program and its arguments, never a shell string. */
export interface GateCheck {
  id: string;
  command: readonly [string, ...string[]];
  cwd: string;
  timeoutMs: number;
}

export interface ReleaseGateInput {
  worktree: string;
  /** The commit the worker started from. */
  baseRef: string;
  /** The Omega subagent session of the run (`WorkerOutcome.subagentSessionId`). */
  sessionId: string;
  checks: readonly GateCheck[];
  /** What the loop taught: a learning ref for the rest cycle, such as `lesson:needs-a-test`. */
  lesson: string;
  /**
   * Approve the patch of a session recorded as `failed` when every check passed. Default false. The
   * Gatekeeper's release gate sets it; the admission trial does not.
   */
  acceptFailedSession?: boolean;
}

export interface GateContext extends DelegatedContext {
  /** Runs the checks. Default `runCommand` of core. */
  runCheck?: CommandRunner;
  /** The session store `runTirion` writes. Default `<runDir>/tirion-subagent-sessions.json`. */
  subagentSessions?: string;
  repo?: string;
  module?: string;
}

/** A Maven or Gradle test run can print tens of MB; 64 MiB bounds memory and fits it. */
export const CHECK_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface CheckRecord {
  id: string;
  command: string;
  startedAt: string;
  endedAt: string;
  exitCode: number | null;
  timedOut: boolean;
  outputSha256: string;
  status: "passed" | "failed";
}

export type GateStage =
  | "captured"
  | "review_pending"
  | "reviewed"
  | "merge_pending"
  | "merged"
  | "consolidated"
  | "rejected";

export interface ReleaseGateResult {
  stage: GateStage;
  /** `patch-release-gate --check` exited 0 at `consolidated` and every check passed. */
  consolidated: boolean;
  patchHash: string;
  records: {
    patch: string;
    session: string;
    review: string;
    merge: string;
    rest: string;
    gate: string;
  };
  statuses: { review: string; merge: string; rest: string };
  checks: CheckRecord[];
}

export class ReleaseGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReleaseGateError";
  }
}

const INPUT_KEYS = [
  "worktree",
  "baseRef",
  "sessionId",
  "checks",
  "lesson",
  "acceptFailedSession",
] as const;
const CHECK_KEYS = ["id", "command", "cwd", "timeoutMs"] as const;

function unknownKeys(value: object, allowed: readonly string[]): string[] {
  return Object.keys(value).filter((k) => !allowed.includes(k));
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Refuses anything but the documented shape; an empty list of checks is an error. */
export function validateGateInput(input: ReleaseGateInput): void {
  const extra = unknownKeys(input, INPUT_KEYS);
  if (extra.length > 0)
    throw new ReleaseGateError(`unknown release gate keys: ${extra.join(", ")}`);
  for (const key of ["worktree", "baseRef", "sessionId", "lesson"] as const) {
    if (!nonEmpty(input[key])) throw new ReleaseGateError(`${key} must be a non-empty string`);
  }
  if (!Array.isArray(input.checks) || input.checks.length === 0) {
    throw new ReleaseGateError("at least one check is required: no check means no consolidation");
  }
  if (input.acceptFailedSession !== undefined && typeof input.acceptFailedSession !== "boolean") {
    throw new ReleaseGateError("acceptFailedSession must be a boolean");
  }
  const ids = new Set<string>();
  for (const check of input.checks) {
    const bad = unknownKeys(check, CHECK_KEYS);
    if (bad.length > 0) throw new ReleaseGateError(`unknown check keys: ${bad.join(", ")}`);
    if (!nonEmpty(check.id)) throw new ReleaseGateError("a check id must be a non-empty string");
    if (ids.has(check.id)) throw new ReleaseGateError(`check ${check.id} is listed twice`);
    ids.add(check.id);
    if (
      !Array.isArray(check.command) ||
      check.command.length === 0 ||
      !check.command.every((part: unknown) => typeof part === "string") ||
      !nonEmpty(check.command[0])
    ) {
      throw new ReleaseGateError(`check ${check.id}: command must be [program, ...args]`);
    }
    if (!nonEmpty(check.cwd)) throw new ReleaseGateError(`check ${check.id}: cwd is required`);
    if (!Number.isInteger(check.timeoutMs) || check.timeoutMs <= 0) {
      throw new ReleaseGateError(`check ${check.id}: timeoutMs must be a positive whole number`);
    }
  }
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** The hash of what a capture holds: its files and its diff. */
export function patchHash(capture: JsonObject | undefined): string {
  const pick = (key: string): JsonValue => capture?.[key] ?? null;
  return sha256(
    JSON.stringify({
      files: pick("files"),
      diff: pick("diff"),
      diffByteLength: pick("diffByteLength"),
      diffTruncated: pick("diffTruncated"),
      omittedFiles: pick("omittedFiles"),
    }),
  );
}

/** The environment of a check: the worker's allow-list without Tirion's own variables. */
function checkEnv(env: EnvSource): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(workerEnv(env))) {
    if (!name.startsWith("TIRION_")) out[name] = value;
  }
  return out;
}

/** The part of a failed check's output that its event keeps. */
const OUTPUT_TAIL_CHARS = 2000;

async function runChecks(
  ctx: GateContext,
  checks: readonly GateCheck[],
  emit: (kind: string, data?: JsonObject) => void,
): Promise<CheckRecord[]> {
  const env = ctx.env ?? process.env;
  const redact = (text: string): string => redactWith(text, env);
  const run = ctx.runCheck ?? runCommand;
  const records: CheckRecord[] = [];
  for (const check of checks) {
    const [program, ...args] = check.command;
    const command = redact(check.command.join(" "));
    const startedAt = new Date().toISOString();
    emit("check_started", { id: check.id, command });
    const result = await run(program, args, {
      timeoutMs: check.timeoutMs,
      cwd: check.cwd,
      replaceEnv: true,
      env: checkEnv(env),
      maxOutputBytes: CHECK_MAX_OUTPUT_BYTES,
    });
    // Only exit code 0 passes: a timeout, a signal, an output overflow or a start failure fails.
    const passed = result.exitCode === 0 && !result.timedOut && result.overflow !== true;
    const record: CheckRecord = {
      id: check.id,
      command,
      startedAt,
      endedAt: new Date().toISOString(),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      outputSha256: sha256(`${result.stdout}\u0000${result.stderr}`),
      status: passed ? "passed" : "failed",
    };
    records.push(record);
    // A failed check says why: the tail of stdout (stderr when stdout is empty), redacted.
    const tailSource = result.stdout === "" ? result.stderr : result.stdout;
    emit(
      passed ? "check_passed" : "check_failed",
      passed
        ? { ...record }
        : { ...record, outputTail: redact(tailSource).slice(-OUTPUT_TAIL_CHARS) },
    );
  }
  return records;
}

function recordId(json: JsonObject, what: string): string {
  const id = str(obj(json, "record"), "id");
  if (id === undefined) throw new ReleaseGateError(`omega ${what} returned no record id`);
  return id;
}

function artifactStatus(json: JsonObject, key: string): string {
  return str(obj(obj(json, "record"), "artifact"), key) ?? "unknown";
}

/** Runs the whole release gate for one patch. */
export async function releaseGate(
  ctx: GateContext,
  input: ReleaseGateInput,
): Promise<ReleaseGateResult> {
  const emit = emitter(ctx, "gatekeeper", "release_gate", {
    ...(ctx.repo === undefined ? {} : { repo: ctx.repo }),
    ...(ctx.module === undefined ? {} : { module: ctx.module }),
  });
  try {
    return await gate(ctx, input, emit);
  } catch (error) {
    const message = redactWith(
      error instanceof Error ? error.message : String(error),
      ctx.env ?? process.env,
    );
    emit("failed", { message });
    throw error instanceof ReleaseGateError ? error : new ReleaseGateError(message);
  }
}

async function gate(
  ctx: GateContext,
  input: ReleaseGateInput,
  emit: (kind: string, data?: JsonObject) => void,
): Promise<ReleaseGateResult> {
  validateGateInput(input);
  const stores = omegaStores(ctx);
  const store = ["--store", stores.delegatedWork];
  emit("started", { sessionId: input.sessionId, checks: input.checks.map((c) => c.id) });

  const capture = async (label: string) => {
    const { json } = await omegaJson(ctx, [
      "delegated-work",
      "patch-capture",
      "--workspace",
      input.worktree,
      "--patch-base",
      input.baseRef,
      "--session-id",
      input.sessionId,
      "--tag",
      label,
      ...store,
      "--json",
    ]);
    return { id: recordId(json, "patch-capture"), hash: patchHash(obj(json, "capture")) };
  };

  const before = await capture("before-checks");
  emit("captured", { patchRecordId: before.id, patchHash: before.hash });
  const checks = await runChecks(ctx, input.checks, emit);
  const after = await capture("after-checks");
  if (after.hash !== before.hash) {
    emit("patch_changed", { before: before.hash, after: after.hash });
    throw new ReleaseGateError(
      "the checks changed the patch: what was checked is not what would be merged",
    );
  }
  const patchRef = `omega://delegated-work-artifact-records/${before.id}`;

  let sessionStore = ctx.subagentSessions;
  // An older night's store is a private copy; it is removed once the last command that reads it ends.
  let release = async (): Promise<void> => undefined;
  if (sessionStore === undefined) {
    const found = await findSubagentSessionFile(ctx.runDir, input.sessionId);
    sessionStore = found?.file ?? subagentSessionFile(ctx.runDir);
    if (found !== undefined) release = found.release;
    if (found?.epoch !== undefined) {
      emit("session_from_earlier_night", { sessionId: input.sessionId, epoch: found.epoch });
    }
  }
  let session: Awaited<ReturnType<typeof omegaJson>>;
  try {
    session = await omegaJson(ctx, [
      "delegated-work",
      "from-subagent",
      input.sessionId,
      "--subagent-session-store",
      sessionStore,
      "--proof-ref",
      patchRef,
      ...store,
      "--json",
    ]);
  } finally {
    // `from-subagent` is the only Omega command here that opens the session store.
    await release();
  }
  const sessionId = recordId(session.json, "from-subagent");
  const sessionStatus = artifactStatus(session.json, "status");
  emit("session_recorded", { sessionRecordId: sessionId, status: sessionStatus });

  const failed = checks.filter((c) => c.status === "failed");
  // Only `failed` exactly: `timed_out`, `cancelled` and an unknown status stay refused.
  const acceptSession =
    input.acceptFailedSession === true && sessionStatus === "failed" && failed.length === 0;
  const approval = acceptSession
    ? [
        "--status",
        "approved",
        "--finding",
        `info: the worker session ended as failed; approved by the crew because all ${String(checks.length)} checks passed`,
      ]
    : [];
  if (acceptSession) {
    emit("failed_session_accepted", {
      sessionRecordId: sessionId,
      checks: checks.map((c) => c.id),
    });
  }
  const commandArgs = (flag: "review" | "merge") =>
    checks.flatMap((c) => [`--${flag}-command`, c.command, `--${flag}-command-status`, c.status]);
  const findings = failed.flatMap((c) => [
    "--finding",
    `blocking: check ${c.id} failed (exit ${String(c.exitCode)}${c.timedOut ? ", timed out" : ""})`,
  ]);

  const review = await omegaJson(ctx, [
    "delegated-work",
    "review",
    sessionId,
    "--reviewer-id",
    "agent:gatekeeper",
    ...commandArgs("review"),
    ...findings,
    ...approval,
    ...store,
    "--check",
    "--json",
  ]);
  const reviewId = recordId(review.json, "review");
  const reviewStatus = artifactStatus(review.json, "status");
  emit("reviewed", { reviewRecordId: reviewId, status: reviewStatus });

  const merge = await omegaJson(ctx, [
    "delegated-work",
    "merge",
    sessionId,
    "--review-record-id",
    reviewId,
    "--integrator-id",
    "agent:gatekeeper",
    ...(failed.length === 0
      ? ["--accepted-artifact-ref", patchRef]
      : ["--rejected-artifact-ref", patchRef]),
    ...commandArgs("merge"),
    "--rollback-ref",
    `git:${input.baseRef}`,
    ...store,
    "--check",
    "--json",
  ]);
  const mergeId = recordId(merge.json, "merge");
  const mergeStatus = artifactStatus(merge.json, "status");
  emit("merge_decided", { mergeRecordId: mergeId, status: mergeStatus });

  const rest = await omegaJson(ctx, [
    "delegated-work",
    "rest",
    mergeId,
    "--session-record-id",
    sessionId,
    "--review-record-id",
    reviewId,
    "--learning-artifact-ref",
    input.lesson,
    ...store,
    "--check",
    "--json",
  ]);
  const restId = recordId(rest.json, "rest");
  const restStatus = artifactStatus(rest.json, "status");
  emit("rested", { restRecordId: restId, status: restStatus });

  const released = await omegaJson(ctx, [
    "delegated-work",
    "patch-release-gate",
    before.id,
    "--review-record-id",
    reviewId,
    "--merge-record-id",
    mergeId,
    "--rest-record-id",
    restId,
    ...store,
    "--check",
    "--json",
  ]);
  const gateId = recordId(released.json, "patch-release-gate");
  let stage = artifactStatus(released.json, "stage") as GateStage;
  if (failed.length > 0 && stage === "consolidated") {
    // Cannot happen with a blocking finding; refused here too, whatever Omega answered.
    emit("consolidated_refused", { failed: failed.map((c) => c.id) });
    stage = "rejected";
  }
  const consolidated = stage === "consolidated" && released.exitCode === 0;
  emit(consolidated ? "consolidated" : "not_consolidated", {
    stage,
    exitCode: released.exitCode,
    gateRecordId: gateId,
    patchHash: before.hash,
  });
  return {
    stage,
    consolidated,
    patchHash: before.hash,
    records: {
      patch: before.id,
      session: sessionId,
      review: reviewId,
      merge: mergeId,
      rest: restId,
      gate: gateId,
    },
    statuses: { review: reviewStatus, merge: mergeStatus, rest: restStatus },
    checks,
  };
}
