import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type OmegaDurableTaskJournalStore,
  type OmegaDurableTaskStepDefinition,
  runOmegaDurableTaskEpoch,
} from "@future-agi/omega-core";
import {
  appendEvent,
  type CrewContext,
  DEFAULT_VISIBILITY_WINDOW_MS,
  effect,
  effectKey,
  type JsonObject,
  type JsonValue,
} from "@sunset-shift/core";

export interface MergeRemote {
  getPullRequest(
    n: number,
  ): Promise<{ state: "open" | "closed" | "merged"; headSha: string; mergeCommit?: string }>;
  isOnBase(sha: string, base: string): Promise<boolean>;
  merge(n: number, expectedHeadSha: string): Promise<{ mergeCommit: string }>;
  openRevert(mergeCommit: string, marker: string, base: string): Promise<{ prNumber: number }>;
  findRevert(marker: string): Promise<{ prNumber: number } | undefined>;
}

export type ReconcileDecision =
  "closed_externally" | "merged_with_other_head" | "head_moved" | "merged" | "merge";

/**
 * What the state of a pull request means for a merge of `headSha`: already merged at it, merged at
 * another head, closed without a merge, its head moved, or still to merge.
 */
export function reconcileDecision(
  pr: Awaited<ReturnType<MergeRemote["getPullRequest"]>>,
  headSha: string,
): ReconcileDecision {
  if (pr.state === "closed") return "closed_externally";
  if (pr.headSha !== headSha && pr.state === "merged") return "merged_with_other_head";
  if (pr.headSha !== headSha) return "head_moved";
  return pr.state === "merged" ? "merged" : "merge";
}

export type SagaOutcome =
  | { state: "merged"; mergeCommit: string; source: "performed" | "reconciled" }
  | { state: "parked"; reason: string; compensation?: { prNumber: number } };

export interface MergeInput {
  repo: string;
  module: string;
  patchHash: string;
  prNumber: number;
  headSha: string;
  baseBranch: string;
}

/** The saga's context: where effects are recorded, plus the journal the Omega epoch writes to. */
export interface SagaContext extends CrewContext {
  journal: OmegaDurableTaskJournalStore;
}

export interface SagaOptions {
  /** How long to keep asking again before a "not on the base branch" answer counts. */
  visibilityWindowMs?: number;
  pollIntervalMs?: number;
  /** Writes the receipt; a throw sends the saga to compensation. Defaults to a file in the run directory. */
  writeReceipt?: (runDir: string, key: string, receipt: JsonObject) => void | Promise<void>;
  /** Called after each step's work, before the step is journaled. */
  onStep?: (stepId: string) => void;
}

/** A merge the remote refused for a reason that is not a crash (not mergeable yet, conflict, moved head). */
export class MergeRefusedError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "MergeRefusedError";
  }
}

export const STEP_IDS = ["intent", "reconcile", "merge", "verify", "receipt"] as const;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function revertMarker(input: MergeInput): string {
  const key = effectKey({ ...pick(input), action: "merge" });
  return `sunset-shift:revert:${key}`;
}

function pick(input: MergeInput) {
  return { repo: input.repo, module: input.module, patchHash: input.patchHash };
}

function windowOf(options: SagaOptions) {
  return {
    visibilityWindowMs: options.visibilityWindowMs ?? DEFAULT_VISIBILITY_WINDOW_MS,
    ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
  };
}

/** Opens the revert pull request once: `effect()` reconciles by marker, so a second call finds it. */
export async function compensateMerge(
  ctx: CrewContext,
  input: MergeInput,
  mergeCommit: string,
  remote: MergeRemote,
  options: SagaOptions = {},
): Promise<{ prNumber: number }> {
  const marker = revertMarker(input);
  const { result } = await effect<{ prNumber: number }>(ctx, {
    key: effectKey({ ...pick(input), action: "revert" }),
    action: "open_revert",
    ...windowOf(options),
    reconcile: async () => {
      const found = await remote.findRevert(marker);
      return found === undefined ? undefined : { prNumber: found.prNumber };
    },
    act: async () => {
      const opened = await remote.openRevert(mergeCommit, marker, input.baseBranch);
      return { prNumber: opened.prNumber };
    },
  });
  return { prNumber: result.prNumber };
}

function defaultWriteReceipt(runDir: string, key: string, receipt: JsonObject): void {
  const dir = join(runDir, "merge-receipts");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${key}.json`), `${JSON.stringify(receipt)}\n`);
}

function asObject(value: JsonValue | undefined): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function str(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function compensationOf(result: JsonObject): { prNumber: number } | undefined {
  const c = asObject(result.compensation);
  return typeof c.prNumber === "number" ? { prNumber: c.prNumber } : undefined;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Merges one pull request: record intent, reconcile, merge, verify, record the receipt. The Omega
 * epoch decides which step comes next; `effect()` makes the merge and the revert safe to repeat.
 * A kill between the merge and its record never reverts: the next run reconciles the merge. Only a
 * verification that answers "not on the base branch" after the visibility window, or a receipt that
 * cannot be written, opens a revert. A verification that errors parks without one.
 */
export async function runMergeSaga(
  ctx: SagaContext,
  input: MergeInput,
  remote: MergeRemote,
  options: SagaOptions = {},
): Promise<SagaOutcome> {
  const mergeKey = effectKey({ ...pick(input), action: "merge" });
  let transient: string | undefined;

  const emit = (stepId: string, data: JsonObject = {}) =>
    appendEvent(ctx.runDir, {
      ts: new Date().toISOString(),
      epoch: ctx.epoch,
      agent: ctx.agent,
      kind: `saga.${stepId}`,
      data: { key: mergeKey, prNumber: input.prNumber, ...data },
    });
  const done = (stepId: string) => {
    options.onStep?.(stepId);
  };

  const stepList: OmegaDurableTaskStepDefinition[] = [
    {
      stepId: "intent",
      stepKind: "activity",
      handler: () => {
        emit("intent", { headSha: input.headSha, base: input.baseBranch });
        done("intent");
        return { result: { key: mergeKey, prNumber: input.prNumber, headSha: input.headSha } };
      },
    },
    {
      stepId: "reconcile",
      stepKind: "activity",
      handler: async () => {
        const pr = await remote.getPullRequest(input.prNumber);
        const decision = reconcileDecision(pr, input.headSha);
        emit("reconcile", { decision });
        done("reconcile");
        return { result: { decision } };
      },
    },
    {
      stepId: "merge",
      stepKind: "activity",
      handler: async ({ priorResults }) => {
        const decision = str(asObject(priorResults.reconcile).decision);
        if (decision !== "merge" && decision !== "merged") {
          emit("merge", { skipped: true, decision });
          done("merge");
          return { result: { skipped: true } };
        }
        let outcome: Awaited<ReturnType<typeof effect<{ mergeCommit: string }>>>;
        try {
          outcome = await effect<{ mergeCommit: string }>(ctx, {
            key: mergeKey,
            action: "merge_pull_request",
            ...windowOf(options),
            reconcile: async () => {
              const pr = await remote.getPullRequest(input.prNumber);
              if (pr.state !== "merged") return undefined;
              if (pr.mergeCommit === undefined) {
                throw new Error(`pull request ${input.prNumber} is merged but has no merge commit`);
              }
              return { mergeCommit: pr.mergeCommit };
            },
            act: async () => {
              const merged = await remote.merge(input.prNumber, input.headSha);
              return { mergeCommit: merged.mergeCommit };
            },
          });
        } catch (error) {
          if (error instanceof MergeRefusedError) transient = error.reason;
          throw error;
        }
        const source = outcome.source === "reconciled" ? "reconciled" : "performed";
        emit("merge", { source });
        done("merge");
        return { result: { mergeCommit: outcome.result.mergeCommit, source } };
      },
    },
    {
      stepId: "verify",
      stepKind: "activity",
      handler: async ({ priorResults }) => {
        const mergeCommit = str(asObject(priorResults.merge).mergeCommit);
        if (mergeCommit === "") {
          emit("verify", { skipped: true });
          done("verify");
          return { result: { skipped: true } };
        }
        const win = windowOf(options);
        const deadline = Date.now() + win.visibilityWindowMs;
        const poll = win.pollIntervalMs ?? 1_000;
        let onBase = false;
        for (;;) {
          try {
            onBase = await remote.isOnBase(mergeCommit, input.baseBranch);
          } catch (error) {
            transient = `verify_unavailable: ${message(error)}`;
            throw error;
          }
          if (onBase || Date.now() >= deadline) break;
          await sleep(Math.min(poll, Math.max(0, deadline - Date.now())));
        }
        if (onBase) {
          emit("verify", { onBase: true });
          done("verify");
          return { result: { verified: true } };
        }
        const compensation = await compensateMerge(ctx, input, mergeCommit, remote, options);
        emit("verify", { onBase: false, revert: compensation.prNumber });
        done("verify");
        return { result: { verified: false, compensation } };
      },
    },
    {
      stepId: "receipt",
      stepKind: "activity",
      handler: async ({ priorResults }) => {
        const merge = asObject(priorResults.merge);
        const verify = asObject(priorResults.verify);
        const mergeCommit = str(merge.mergeCommit);
        if (mergeCommit === "" || verify.verified !== true) {
          emit("receipt", { skipped: true });
          done("receipt");
          return { result: { skipped: true } };
        }
        const receipt: JsonObject = {
          key: mergeKey,
          repo: input.repo,
          module: input.module,
          patchHash: input.patchHash,
          prNumber: input.prNumber,
          mergeCommit,
          source: str(merge.source),
        };
        try {
          await (options.writeReceipt ?? defaultWriteReceipt)(ctx.runDir, mergeKey, receipt);
        } catch (error) {
          const compensation = await compensateMerge(ctx, input, mergeCommit, remote, options);
          emit("receipt", {
            recorded: false,
            error: message(error),
            revert: compensation.prNumber,
          });
          done("receipt");
          return { result: { recorded: false, compensation } };
        }
        emit("receipt", { recorded: true });
        done("receipt");
        return { result: { recorded: true } };
      },
    },
  ];

  // Every failure of a step (a refused merge, an unavailable check, a remote error) leaves an event
  // naming the step and the reason before the error goes on to the epoch.
  const steps: OmegaDurableTaskStepDefinition[] = stepList.map((step) => ({
    ...step,
    handler: async (stepContext: Parameters<NonNullable<typeof step.handler>>[0]) => {
      try {
        return (await step.handler?.(stepContext)) ?? { result: {} };
      } catch (error) {
        emit(step.stepId, {
          failed: message(error),
          ...(transient === undefined ? {} : { transient }),
        });
        throw error;
      }
    },
  }));

  // A failed step cannot be run again inside its epoch, so each failed attempt (a refused merge, a
  // network error) is followed by a new epoch. Writes stay safe: effect() reconciles them.
  const taskId = `merge:${mergeKey}`;
  const earlier = await ctx.journal.list({ taskId });
  const failedEpochs = new Set(earlier.filter((r) => r.status === "failed").map((r) => r.epochId));
  const receipt = await runOmegaDurableTaskEpoch({
    taskId,
    epochId: `pr-${input.prNumber}-${input.headSha}-a${failedEpochs.size}`,
    steps,
    journal: ctx.journal,
    // A dead process may hold a step's claim; every write inside a step is guarded by effect().
    takeOverStepIds: [...STEP_IDS],
  });

  const result = (id: string) =>
    asObject(receipt.steps.find((s) => s.stepId === id && s.status === "succeeded")?.result);

  if (receipt.status === "failed") {
    if (transient !== undefined) return { state: "parked", reason: transient };
    const failed = receipt.steps.find((s) => s.status === "failed");
    throw new Error(
      `merge saga step ${failed?.stepId ?? "?"} failed: ${failed?.error ?? "unknown"}`,
    );
  }

  const decision = str(result("reconcile").decision);
  if (
    decision === "head_moved" ||
    decision === "merged_with_other_head" ||
    decision === "closed_externally"
  ) {
    return { state: "parked", reason: decision };
  }
  const verifyCompensation = compensationOf(result("verify"));
  if (verifyCompensation !== undefined) {
    return { state: "parked", reason: "not_on_base", compensation: verifyCompensation };
  }
  const receiptCompensation = compensationOf(result("receipt"));
  if (receiptCompensation !== undefined) {
    return { state: "parked", reason: "receipt_failed", compensation: receiptCompensation };
  }
  const merge = result("merge");
  return {
    state: "merged",
    mergeCommit: str(merge.mergeCommit),
    source: merge.source === "reconciled" ? "reconciled" : "performed",
  };
}
