/**
 * Arm B, one Tirion run: one headless session through the crew's Tirion worker, with the model
 * (`TIRION_CONFIG_SET`), the per-repository cost cap and the sandbox the Migrator gets, and one plain
 * prompt. No crew, no Challenger, no gates.
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { budgetDir, openBudget, redact, runCommand } from "@sunset-shift/core";
import {
  runTirion,
  type TirionWorkerContext,
  vortexGate,
  type WorkerOutcome,
} from "@sunset-shift/tools";
import {
  type ArmArgs,
  type ArmResult,
  armEmitter,
  armMain,
  diffFromBase as defaultDiff,
  emptyResult,
  guardedArm,
  writeInfraFailure,
  writeOutputs,
} from "./lib.js";

export const PROMPT =
  "migrate this Maven project from Java 8 to Java 17 so that `mvn verify` passes on JDK 17, without deleting or weakening tests.";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The Tirion stand-in the dry run uses. */
export const FAKE_TIRION = resolve(
  HERE,
  "../../packages/tools/src/tirion/test-support/fake-tirion.mjs",
);

/** Outcomes that say the machine or the provider failed, not the migration. */
export function infraReason(outcome: WorkerOutcome): string | null {
  switch (outcome.kind) {
    case "misconfigured":
    case "retry":
    case "budget_refused":
      return `tirion ${outcome.kind}: ${outcome.evidence}`;
    default:
      return null;
  }
}

export interface TirionArmDeps {
  run?: typeof runTirion;
  command?: string;
  /** The diff step; tests make it fail. */
  diff?: typeof defaultDiff;
}

export async function runTirionArm(args: ArmArgs, deps: TirionArmDeps = {}): Promise<ArmResult> {
  const emit = armEmitter(args, "migrator");
  const started = Date.now();
  return guardedArm(args, emit, async () => {
    const env = process.env;
    emit("arm_started", { arm: "B", cap: args.cap, timeLimitMin: args.timeLimitMin });
    const budget = openBudget(budgetDir(env), args.runDate, {
      nightUsd: args.cap,
      repoUsd: args.cap,
    });
    try {
      const command =
        deps.command ?? (args.fake ? FAKE_TIRION : env.TIRION_BIN?.trim() || "tirion");
      const context: TirionWorkerContext = {
        epoch: args.runDate,
        runDir: join(args.cellDir, "tirion"),
        budget,
        vortex: args.fake
          ? { check: async () => ({ name: "tirion", status: "pass", message: "fake" }) }
          : vortexGate(runCommand, env),
        env,
        command,
        ...(args.fake ? { retryBaseMs: 1 } : {}),
      };
      const outcome = await (deps.run ?? runTirion)(context, {
        repo: args.repo,
        module: ".",
        attempt: 1,
        key: `eval:${args.repo}:B`,
        prompt: PROMPT,
        worktree: args.checkout,
        timeoutS: Math.max(1, args.timeLimitMin) * 60,
        maxUsd: args.cap,
        ...(env.TIRION_CONFIG_SET === undefined ? {} : { configSet: env.TIRION_CONFIG_SET }),
      });
      emit("tirion_outcome", {
        outcome: outcome.kind,
        costUsd: outcome.costUsd,
        costEstimated: outcome.costEstimated,
      });
      let diff: string;
      try {
        diff = await (deps.diff ?? defaultDiff)(args.checkout, args.baseCommit);
      } catch (error) {
        // The session already spent money: the failure keeps that cost.
        const reason = redact(error instanceof Error ? error.message : String(error), env);
        emit("arm_failed", { reason });
        return writeInfraFailure(args, reason, {
          usd: outcome.costUsd,
          minutes: (Date.now() - started) / 60_000,
        });
      }
      const infra = infraReason(outcome);
      const result: ArmResult = {
        ...emptyResult(args.cellDir),
        usd: outcome.costUsd,
        tokens_in: null,
        tokens_out: null,
        minutes: (Date.now() - started) / 60_000,
        needs_person: false,
        infra_failure: infra,
        notes: `tirion ${outcome.kind}${outcome.costEstimated ? " (cost is the reservation)" : ""}`,
      };
      writeOutputs(args.cellDir, diff, result);
      emit("arm_finished", { arm: "B", outcome: outcome.kind });
      return result;
    } finally {
      budget.close();
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await armMain(process.argv.slice(2), (args) => runTirionArm(args));
}
