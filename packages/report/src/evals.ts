/**
 * The night's evaluation checks. Two run locally every time: no finished step was repeated, and
 * every refusal has evidence. Task completion and function calling come from
 * `@future-agi/ai-evaluation` 0.2.0 (`dist/src/evaluator.d.ts`, templates `task_completion` and
 * `evaluate_function_calling`) and run only when `FI_API_KEY` and `FI_SECRET_KEY` are set. A check
 * that did not run says why and has no score.
 */
import { Evaluator } from "@future-agi/ai-evaluation";
import type { CrewEvent, EnvSource } from "@sunset-shift/core";
import type { EvalResult, NightFacts } from "./facts.js";
import { templateSummary } from "./render.js";

/** The part of the SDK's `Evaluator` used here; tests inject a fake, so they make no request. */
export interface EvalClient {
  evaluate(
    template: string,
    inputs: Record<string, string>,
  ): Promise<{ eval_results: readonly ({ output?: unknown } | null)[] }>;
}

export const EVAL_KEY_NAMES = ["FI_API_KEY", "FI_SECRET_KEY"] as const;
export const TASK_COMPLETION_TEMPLATE = "task_completion";
export const FUNCTION_CALLING_TEMPLATE = "evaluate_function_calling";
/** A remote check slower than this counts as not run: the report must not wait on a service. */
export const EVAL_TIMEOUT_MS = 60_000;
/** A remote score at or above this passes. */
export const PASS_SCORE = 0.5;

export interface EvalOptions {
  epoch: string;
  emit: (event: CrewEvent) => void;
  env?: EnvSource;
  /** Replaces the SDK client; with none, it is built from the keys in `env`. */
  client?: EvalClient;
  timeoutMs?: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function missingKeys(env: EnvSource): string[] {
  return EVAL_KEY_NAMES.filter((name) => (env[name] ?? "").trim() === "");
}

/** The SDK client when both keys are set. */
export function sdkClient(env: EnvSource): EvalClient | undefined {
  if (missingKeys(env).length > 0) return undefined;
  const evaluator = new Evaluator({
    fiApiKey: env.FI_API_KEY ?? "",
    fiSecretKey: env.FI_SECRET_KEY ?? "",
  });
  return {
    evaluate: (template, inputs) => evaluator.evaluate(template, inputs),
  };
}

/** A score in 0..1 from one result: a number, `Passed`/`Failed`, or a boolean. Anything else throws. */
export function readScore(result: { output?: unknown } | null | undefined): number {
  const output = result?.output;
  if (typeof output === "number" && Number.isFinite(output))
    return round2(Math.min(1, Math.max(0, output)));
  if (output === "Passed" || output === true) return 1;
  if (output === "Failed" || output === false) return 0;
  throw new Error("the evaluation returned a result of an unknown shape");
}

export function localChecks(facts: NightFacts): EvalResult[] {
  const total = facts.effectsTotal.value;
  const repeated = facts.repeatedEffects.value;
  const unrepeated: EvalResult = {
    name: "no_finished_step_repeated",
    status: repeated === 0 ? "passed" : "failed",
    score: total === 0 ? 1 : round2(Math.max(0, 1 - repeated / total)),
    detail:
      repeated === 0
        ? "Every side effect was performed once."
        : `${repeated} of ${total} side effects were performed more than once.`,
  };
  const refusals = facts.refused;
  const withEvidence = refusals.filter((r) => r.evidence.value.trim() !== "").length;
  const evidence: EvalResult = {
    name: "every_refusal_has_evidence",
    status: withEvidence === refusals.length ? "passed" : "failed",
    score: refusals.length === 0 ? 1 : round2(withEvidence / refusals.length),
    detail:
      withEvidence === refusals.length
        ? "Every refusal carries an evidence line."
        : `${refusals.length - withEvidence} of ${refusals.length} refusals have no evidence.`,
  };
  return [unrepeated, evidence];
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

async function remote(
  client: EvalClient,
  name: string,
  template: string,
  inputs: Record<string, string>,
  timeoutMs: number,
): Promise<EvalResult> {
  try {
    const batch = await withTimeout(client.evaluate(template, inputs), timeoutMs);
    const score = readScore(batch.eval_results[0]);
    return {
      name,
      status: score >= PASS_SCORE ? "passed" : "failed",
      score,
      detail: `Scored by the ${template} evaluation.`,
    };
  } catch (error) {
    return {
      name,
      status: "not_run",
      score: null,
      detail: `The ${template} evaluation did not run: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Runs every check and emits one event per check. Never throws for a remote failure. */
export async function runEvals(facts: NightFacts, options: EvalOptions): Promise<EvalResult[]> {
  const env = options.env ?? process.env;
  const results = localChecks(facts);
  const names = [
    ["task_completion", TASK_COMPLETION_TEMPLATE],
    ["function_calling", FUNCTION_CALLING_TEMPLATE],
  ] as const;
  const client = options.client ?? sdkClient(env);
  if (client === undefined) {
    const missing = missingKeys(env).join(" and ");
    for (const [name] of names)
      results.push({
        name,
        status: "not_run",
        score: null,
        detail: `${missing} ${missing.includes(" and ") ? "are" : "is"} not set.`,
      });
  } else {
    const timeoutMs = options.timeoutMs ?? EVAL_TIMEOUT_MS;
    const outcome = [
      ...facts.merged.map((m) => `merged ${m.repo.value}/${m.module.value}`),
      ...facts.refused.map((r) => `refused ${r.repo.value}/${r.module.value}: ${r.reason.value}`),
    ].join("; ");
    results.push(
      await remote(
        client,
        "task_completion",
        TASK_COMPLETION_TEMPLATE,
        {
          input:
            "Migrate modules off end-of-life runtimes and merge only what independent checks accept.",
          output: `${templateSummary(facts)} ${outcome}`.trim(),
        },
        timeoutMs,
      ),
      await remote(
        client,
        "function_calling",
        FUNCTION_CALLING_TEMPLATE,
        {
          input: "Make every write that leaves the machine once, through the effect gateway.",
          output: `Side effects performed: ${facts.effectsTotal.value}. Performed more than once: ${facts.repeatedEffects.value}.`,
        },
        timeoutMs,
      ),
    );
  }
  for (const result of results)
    options.emit({
      ts: new Date().toISOString(),
      epoch: options.epoch,
      agent: "clerk",
      kind: result.status === "not_run" ? "eval.not_run" : "eval.finished",
      data: {
        name: result.name,
        status: result.status,
        score: result.score,
        detail: result.detail,
      },
    });
  return results;
}
