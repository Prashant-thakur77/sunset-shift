/**
 * The remote half of the injection guard: the `prompt_injection` evaluation of
 * `@future-agi/ai-evaluation` 0.2.0 (`dist/src/evaluator.d.ts`, `templates.js`). Built only when
 * `FI_API_KEY` and `FI_SECRET_KEY` are both set; `scanUntrusted` applies its own time limit and
 * treats any error as `not_run`.
 */
import { Evaluator } from "@future-agi/ai-evaluation";
import type { EnvSource } from "@sunset-shift/core";
import { type PromptInjectionClient, REMOTE_KEY_NAMES } from "./injection.js";

/** The part of the SDK's `Evaluator` the guard uses. */
export interface PromptInjectionEvaluator {
  evaluate(
    template: string,
    inputs: Record<string, string>,
  ): Promise<{ eval_results: readonly (EvalResultShape | null)[] }>;
}

interface EvalResultShape {
  output?: unknown;
  failure?: unknown;
  data?: unknown;
}

export const PROMPT_INJECTION_TEMPLATE = "prompt_injection";

/**
 * Reads one result. The SDK's own `Protect` treats `Failed` in `data` as a hit, and results carry
 * `output` `Passed`/`Failed` and `failure`. Any other shape throws, so the check counts as not run.
 */
export function readVerdict(result: EvalResultShape | null | undefined): boolean {
  if (result === null || result === undefined) throw new Error("the evaluation returned no result");
  if (typeof result.failure === "boolean") return result.failure;
  if (result.output === "Failed") return true;
  if (result.output === "Passed") return false;
  if (Array.isArray(result.data)) return result.data.includes("Failed");
  throw new Error("the evaluation returned a result of an unknown shape");
}

/** A client over an evaluator; the evaluator is injected in tests, so they make no request. */
export function evaluatorClient(evaluator: PromptInjectionEvaluator): PromptInjectionClient {
  return {
    async isInjection(text: string, signal: AbortSignal): Promise<boolean> {
      if (signal.aborted) throw new Error("aborted before the request");
      const batch = await evaluator.evaluate(PROMPT_INJECTION_TEMPLATE, { input: text });
      return readVerdict(batch.eval_results[0]);
    },
  };
}

/** The SDK client when both keys are set, else `undefined`. Errors name the variables only. */
export function aiEvaluationClient(
  env: EnvSource = process.env,
  make: (keys: { fiApiKey: string; fiSecretKey: string }) => PromptInjectionEvaluator = (keys) =>
    new Evaluator(keys),
): PromptInjectionClient | undefined {
  const [apiName, secretName] = REMOTE_KEY_NAMES;
  const fiApiKey = env[apiName] ?? "";
  const fiSecretKey = env[secretName] ?? "";
  if (fiApiKey === "" || fiSecretKey === "") return undefined;
  return evaluatorClient(make({ fiApiKey, fiSecretKey }));
}
