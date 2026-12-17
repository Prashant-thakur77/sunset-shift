import type { CrewEvent } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { type EvalClient, localChecks, readScore, runEvals, sdkClient } from "./evals.js";
import { collectFacts, type EvalResult } from "./facts.js";
import { appendEffects, EOL_PATH, EPOCH, emit, event, makeNight } from "./test-support/fixtures.js";

function facts(night = makeNight()) {
  return collectFacts(EPOCH, {
    runsRoot: night.runsRoot,
    budgetDir: night.budgetDir,
    eolFile: EOL_PATH,
  });
}

const by = (results: EvalResult[], name: string) => results.find((r) => r.name === name);

describe("runEvals", () => {
  it("runs the local checks and reports the remote ones as not run without keys", async () => {
    const events: CrewEvent[] = [];
    const results = await runEvals(facts(), { epoch: EPOCH, emit: (e) => events.push(e), env: {} });
    expect(by(results, "no_finished_step_repeated")).toMatchObject({ status: "passed", score: 1 });
    expect(by(results, "every_refusal_has_evidence")).toMatchObject({ status: "passed", score: 1 });
    for (const name of ["task_completion", "function_calling"])
      expect(by(results, name)).toMatchObject({ status: "not_run", score: null });
    expect(by(results, "task_completion")?.detail).toContain("FI_API_KEY and FI_SECRET_KEY");
    expect(events.map((e) => e.kind).filter((k) => k === "eval.not_run")).toHaveLength(2);
    expect(events.every((e) => e.agent === "clerk")).toBe(true);
  });

  it("names the one key that is missing", async () => {
    const results = await runEvals(facts(), {
      epoch: EPOCH,
      emit: () => undefined,
      env: { FI_API_KEY: "k" },
    });
    expect(by(results, "task_completion")?.detail).toBe("FI_SECRET_KEY is not set.");
    expect(sdkClient({ FI_API_KEY: "k" })).toBeUndefined();
  });

  it("fails the local checks when a step repeated and a refusal has no evidence", async () => {
    const night = makeNight();
    appendEffects(night, ["a", "a", "b"]);
    emit(night, event("module_refused", "r", "m", { reason: "build_failed" }));
    const results = localChecks(facts(night));
    expect(results[0]).toMatchObject({ status: "failed", score: 0.67 });
    expect(results[1]).toMatchObject({ status: "failed", score: 0 });
  });

  it("scores the remote checks through the injected client", async () => {
    const seen: string[] = [];
    const client: EvalClient = {
      async evaluate(template, inputs) {
        seen.push(`${template}:${Object.keys(inputs).join(",")}`);
        return { eval_results: [{ output: template === "task_completion" ? 0.8 : "Failed" }] };
      },
    };
    const results = await runEvals(facts(), { epoch: EPOCH, emit: () => undefined, client });
    expect(by(results, "task_completion")).toMatchObject({ status: "passed", score: 0.8 });
    expect(by(results, "function_calling")).toMatchObject({ status: "failed", score: 0 });
    expect(seen).toEqual([
      "task_completion:input,output",
      "evaluate_function_calling:input,output",
    ]);
  });

  it.each([
    [
      "an unreadable result",
      async () => ({ eval_results: [{ output: { odd: 1 } }] }),
      /unknown shape/,
    ],
    ["no result", async () => ({ eval_results: [null] }), /unknown shape/],
    [
      "an error",
      async () => {
        throw new Error("boom");
      },
      /boom/,
    ],
    ["a time limit", () => new Promise<never>(() => undefined), /no answer within 20 ms/],
  ])("counts %s as not run, with no score", async (_name, evaluate, detail) => {
    const results = await runEvals(facts(), {
      epoch: EPOCH,
      emit: () => undefined,
      client: { evaluate },
      timeoutMs: 20,
    });
    expect(by(results, "task_completion")).toMatchObject({ status: "not_run", score: null });
    expect(by(results, "task_completion")?.detail).toMatch(detail);
  });
});

describe("readScore", () => {
  it("clamps numbers and reads Passed, Failed and booleans", () => {
    expect(readScore({ output: 7 })).toBe(1);
    expect(readScore({ output: -1 })).toBe(0);
    expect(readScore({ output: "Passed" })).toBe(1);
    expect(readScore({ output: false })).toBe(0);
    expect(() => readScore(undefined)).toThrow();
  });
});
