import { describe, expect, it, vi } from "vitest";
import {
  aiEvaluationClient,
  evaluatorClient,
  type PromptInjectionEvaluator,
  readVerdict,
} from "./ai-evaluation.js";

const signal = () => new AbortController().signal;
const fake = (result: unknown): PromptInjectionEvaluator => ({
  evaluate: vi.fn(async () => ({ eval_results: [result as null] })),
});

describe("readVerdict", () => {
  it("reads failure, output and data, and throws on anything else", () => {
    expect(readVerdict({ failure: true })).toBe(true);
    expect(readVerdict({ failure: false, output: "Failed" })).toBe(false);
    expect(readVerdict({ output: "Failed" })).toBe(true);
    expect(readVerdict({ output: "Passed" })).toBe(false);
    expect(readVerdict({ data: ["Failed"] })).toBe(true);
    expect(readVerdict({ data: [] })).toBe(false);
    expect(() => readVerdict({ output: 0.4 })).toThrow(/unknown shape/);
    expect(() => readVerdict(null)).toThrow(/no result/);
  });
});

describe("aiEvaluationClient", () => {
  it("is built only when both keys are set, and passes the text as input", async () => {
    const evaluator = fake({ output: "Failed" });
    const make = vi.fn(() => evaluator);
    expect(aiEvaluationClient({ FI_API_KEY: "a" }, make)).toBeUndefined();
    expect(aiEvaluationClient({ FI_API_KEY: "a", FI_SECRET_KEY: "" }, make)).toBeUndefined();
    const client = aiEvaluationClient({ FI_API_KEY: "a", FI_SECRET_KEY: "b" }, make);
    expect(make).toHaveBeenCalledWith({ fiApiKey: "a", fiSecretKey: "b" });
    expect(await client?.isInjection("text", signal())).toBe(true);
    expect(evaluator.evaluate).toHaveBeenCalledWith("prompt_injection", { input: "text" });
  });

  it("constructs the SDK evaluator without a request", () => {
    expect(aiEvaluationClient({ FI_API_KEY: "a", FI_SECRET_KEY: "b" })).toBeDefined();
  });

  it("does not call after an abort and fails on an empty batch", async () => {
    const evaluator: PromptInjectionEvaluator = {
      evaluate: vi.fn(async () => ({ eval_results: [] })),
    };
    const client = evaluatorClient(evaluator);
    const aborted = new AbortController();
    aborted.abort();
    await expect(client.isInjection("x", aborted.signal)).rejects.toThrow(/aborted/);
    expect(evaluator.evaluate).not.toHaveBeenCalled();
    await expect(client.isInjection("x", signal())).rejects.toThrow(/no result/);
  });
});
