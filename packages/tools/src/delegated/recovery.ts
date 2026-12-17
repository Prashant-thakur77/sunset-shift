/**
 * Recovery on start: `omega workers recovery-plan` then `apply-recovery`, both against the stores
 * of the night, then each session to resume or restart is handed back to the caller, which resumes
 * it through `runTirion` (006). The plan is written to a file before it is applied, so a crash
 * between the two steps applies the same plan; applying a plan twice re-delivers nothing.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject, JsonValue } from "@sunset-shift/core";
import {
  type DelegatedContext,
  emitter,
  OmegaCliError,
  obj,
  omega,
  omegaStores,
} from "./omega-cli.js";

export interface RecoveredSession {
  sessionId: string;
  workerId?: string;
  decision: string;
  reason: string;
}

export interface RecoveryOptions {
  /** The recovery "now"; default the clock. */
  at?: string;
  /** Idle time after which an active session is presumed orphaned; Omega's default is 5 min. */
  staleAfterMs?: number;
  /** Resumes one session through the worker; called for `resume` and `restart` decisions. */
  resume?: (session: RecoveredSession) => Promise<void>;
}

export interface RecoveryResult {
  status: "nothing_to_recover" | "applied";
  planId?: string;
  recoveryStatus?: string;
  /** The plan was left by a run that crashed before applying it. */
  reusedPlan: boolean;
  redelivered: number;
  alreadyRedelivered: number;
  sessions: RecoveredSession[];
}

/** What the CLI prints when the store holds no interactive worker session. */
const NOTHING_TO_RECOVER = "nothing to recover.";

function num(value: JsonValue | undefined): number {
  return typeof value === "number" ? value : 0;
}

function decisions(plan: JsonObject | undefined): RecoveredSession[] {
  const list = plan?.decisions;
  if (!Array.isArray(list)) return [];
  const out: RecoveredSession[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const { sessionId, workerId, decision, reason } = item;
    if (typeof sessionId !== "string" || typeof decision !== "string") continue;
    out.push({
      sessionId,
      ...(typeof workerId === "string" ? { workerId } : {}),
      decision,
      reason: typeof reason === "string" ? reason : "",
    });
  }
  return out;
}

function readJson(file: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as JsonObject)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Plans and applies recovery for the night's stores, then resumes what the plan says. */
export async function recoverWorkers(
  ctx: DelegatedContext,
  options: RecoveryOptions = {},
): Promise<RecoveryResult> {
  const emit = emitter(ctx, "controller", "recovery");
  const stores = omegaStores(ctx);
  const planFile = join(stores.dir, "recovery-plan.json");
  const executionFile = join(stores.dir, "recovery-execution.json");
  const executionPlanId = readJson(executionFile)?.planId;
  const pending = readJson(planFile);
  const reusedPlan =
    pending !== undefined &&
    typeof pending.planId === "string" &&
    pending.planId !== executionPlanId;

  let plan: JsonObject | undefined;
  if (reusedPlan) {
    plan = pending;
    emit("plan_reused", { planId: pending?.planId ?? null });
  } else {
    const planned = await omega(ctx, [
      "workers",
      "recovery-plan",
      "--sessions",
      stores.delegatedWork,
      "--mailbox-store",
      stores.mailboxes,
      "--session-store",
      stores.workerRecovery,
      ...(options.at === undefined ? [] : ["--at", options.at]),
      ...(options.staleAfterMs === undefined
        ? []
        : ["--stale-after-ms", String(options.staleAfterMs)]),
      "--out",
      planFile,
      "--json",
    ]);
    if (planned.json === undefined) {
      // With no saved session the CLI exits 1 with this sentence: a normal start, not an error.
      if (planned.stderr.includes(NOTHING_TO_RECOVER)) {
        emit("nothing_to_recover", {});
        return {
          status: "nothing_to_recover",
          reusedPlan: false,
          redelivered: 0,
          alreadyRedelivered: 0,
          sessions: [],
        };
      }
      const message = `omega workers recovery-plan exited ${String(planned.exitCode)}: ${planned.stderr.trim().split("\n")[0] ?? ""}`;
      emit("failed", { step: "plan", message });
      throw new OmegaCliError(message, planned.exitCode);
    }
    plan = obj(planned.json, "plan");
    emit("planned", {
      planId: typeof plan?.planId === "string" ? plan.planId : null,
      recoveryStatus: typeof plan?.recoveryStatus === "string" ? plan.recoveryStatus : null,
    });
  }

  const applied = await omega(ctx, [
    "workers",
    "apply-recovery",
    "--plan",
    planFile,
    "--mailbox-store",
    stores.mailboxes,
    "--session-store",
    stores.workerRecovery,
    "--out",
    executionFile,
    "--json",
  ]);
  if (applied.json === undefined) {
    const message = `omega workers apply-recovery exited ${String(applied.exitCode)}: ${applied.stderr.trim().split("\n")[0] ?? ""}`;
    emit("failed", { step: "apply", message });
    throw new OmegaCliError(message, applied.exitCode);
  }
  const counts = obj(obj(applied.json, "execution"), "counts");
  const result: RecoveryResult = {
    status: "applied",
    ...(typeof plan?.planId === "string" ? { planId: plan.planId } : {}),
    ...(typeof applied.json.recoveryStatus === "string"
      ? { recoveryStatus: applied.json.recoveryStatus }
      : {}),
    reusedPlan,
    redelivered: num(counts?.redelivered),
    alreadyRedelivered: num(counts?.alreadyRedelivered),
    sessions: decisions(plan),
  };
  emit("applied", {
    planId: result.planId ?? null,
    redelivered: result.redelivered,
    alreadyRedelivered: result.alreadyRedelivered,
    exitCode: applied.exitCode,
  });

  for (const session of result.sessions) {
    emit("session", { ...session });
    if (options.resume === undefined) continue;
    if (session.decision !== "resume" && session.decision !== "restart") continue;
    try {
      await options.resume(session);
      emit("session_resumed", { sessionId: session.sessionId });
    } catch (error) {
      emit("session_resume_failed", {
        sessionId: session.sessionId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (!existsSync(executionFile)) emit("execution_missing", { executionFile });
  return result;
}
