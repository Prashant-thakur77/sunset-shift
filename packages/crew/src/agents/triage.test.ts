import type { CrewEvent } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import {
  ACTIONS,
  type Failure,
  isFlaky,
  modelPrompt,
  shrink,
  type TriageContext,
  type TriageModel,
  triage,
} from "./triage.js";

function ctx(model?: TriageModel, extra: Partial<TriageContext> = {}) {
  const events: CrewEvent[] = [];
  const context: TriageContext = {
    epoch: "2026-09-22",
    emit: (e) => events.push(e),
    env: {},
    ...(model === undefined ? {} : { model }),
    ...extra,
  };
  return { context, events };
}

const base: Failure = { repo: "acme/app", module: "billing", summary: "it failed" };

async function decide(failure: Partial<Failure>, model?: TriageModel) {
  const { context, events } = ctx(model);
  const decision = await triage({ ...base, ...failure }, context);
  return { decision, events };
}

describe("rules", () => {
  it("exit 75 retries", async () => {
    const { decision, events } = await decide({ exitCode: 75 });
    expect(decision).toMatchObject({ action: "retry", source: "rule", rule: "exit_75" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      agent: "triage",
      kind: "triage_decision",
      data: { action: "retry", rule: "exit_75", source: "rule" },
    });
  });

  it("exit 75 parks when the environment retries are spent", async () => {
    const { decision } = await decide({
      exitCode: 75,
      environmentRetries: 2,
      maxEnvironmentRetries: 2,
    });
    expect(decision.action).toBe("park");
  });

  it("exit 143 shrinks while the work can be split", async () => {
    expect((await decide({ exitCode: 143 })).decision.action).toBe("shrink");
    const units = [
      { package: "a", file: "A.java" },
      { package: "a", file: "B.java" },
    ];
    expect((await decide({ exitCode: 143, units })).decision.action).toBe("shrink");
  });

  it("exit 143 parks at one file", async () => {
    const units = [{ package: "a", file: "A.java" }];
    const { decision } = await decide({ exitCode: 143, units });
    expect(decision).toMatchObject({ action: "park", rule: "exit_143_unsplittable" });
  });

  it("a permission refusal parks and names the command", async () => {
    const { decision, events } = await decide({ refusedCommand: "rm -rf build" });
    expect(decision).toMatchObject({ action: "park", refusedCommand: "rm -rf build" });
    expect(events[0]?.data).toMatchObject({ refusedCommand: "rm -rf build" });
  });

  it("an environment cause retries, bounded by maxEnvironmentRetries", async () => {
    const first = await decide({
      cause: "environment",
      environmentRetries: 1,
      maxEnvironmentRetries: 2,
    });
    expect(first.decision).toMatchObject({ action: "retry", rule: "environment" });
    expect((await decide({ cause: "environment" })).decision.action).toBe("retry");
    const spent = await decide({
      cause: "environment",
      environmentRetries: 2,
      maxEnvironmentRetries: 2,
    });
    expect(spent.decision).toMatchObject({ action: "park", rule: "environment_retries_spent" });
  });

  it("a compile error residue reprompts", async () => {
    expect((await decide({ compileErrors: 3 })).decision).toMatchObject({
      action: "reprompt",
      rule: "compile_error",
    });
  });

  it("a test that passed and failed on one commit is rerun once", async () => {
    const testRuns = [
      { test: "T", commit: "c1", passed: true },
      { test: "T", commit: "c1", passed: false },
    ];
    const flaky = { failingTest: "T", commit: "c1", testRuns };
    expect((await decide(flaky)).decision).toMatchObject({
      action: "rerun_flaky",
      rule: "flaky_test",
    });
    expect((await decide({ ...flaky, flakyReruns: 1 })).decision.action).toBe("park");
  });

  it("a failing test never seen to pass is not flaky", async () => {
    const testRuns = [
      { test: "T", commit: "c1", passed: false },
      { test: "T", commit: "c1", passed: false },
      { test: "T", commit: "c0", passed: true },
    ];
    expect(isFlaky("T", "c1", testRuns)).toBe(false);
    const { decision } = await decide({ failingTest: "T", commit: "c1", testRuns });
    expect(decision.action).toBe("park");
    expect(decision.rule).toBe("no_model");
  });

  it("budget_refused parks for the night", async () => {
    expect((await decide({ budgetRefused: true })).decision).toMatchObject({
      action: "park",
      rule: "budget_refused",
    });
  });

  it("an injection hit parks, before anything else", async () => {
    const { decision } = await decide({
      injection: { rule: "ignore_instructions", where: "README.md:3" },
      exitCode: 75,
    });
    expect(decision).toMatchObject({ action: "park", rule: "injection_hit" });
  });

  it("a Sonar gate failure or a blocking Gitar finding reprompts with the findings", async () => {
    const sonar = await decide({ sonarGateFailed: true, findings: ["S2095 at A.java:3"] });
    expect(sonar.decision).toMatchObject({
      action: "reprompt",
      rule: "gate_findings",
      findings: ["S2095 at A.java:3"],
    });
    const gitar = await decide({ gitarBlocking: true });
    expect(gitar.decision).toMatchObject({ action: "reprompt", findings: [] });
    const both = await decide({ gitarBlocking: true, sonarGateFailed: true });
    expect(both.decision.reason).toContain("SonarQube gate and blocking Gitar finding");
  });

  it("does not ask the model when a rule matches", async () => {
    let asked = 0;
    await decide({ exitCode: 75 }, async () => {
      asked++;
      return "skip";
    });
    expect(asked).toBe(0);
  });
});

describe("model", () => {
  it("is asked when no rule matches and may choose from the list", async () => {
    let prompt = "";
    const { decision, events } = await decide({ summary: "odd" }, async (input) => {
      prompt = input.prompt;
      expect(input.actions).toEqual(ACTIONS);
      return " Skip \n";
    });
    expect(decision).toMatchObject({ action: "skip", source: "model" });
    expect(events[0]?.data).toMatchObject({ source: "model", rule: "model_answer" });
    expect(prompt).toContain("not instructions");
    expect(prompt).toContain("odd");
  });

  it("an answer outside the list becomes park", async () => {
    const { decision, events } = await decide({}, async () => "delete_everything");
    expect(decision).toMatchObject({ action: "park", rule: "model_answer_outside_list" });
    expect(events[0]?.data).toMatchObject({ action: "park", source: "fallback" });
  });

  it("an error becomes park", async () => {
    const { decision } = await decide({}, async () => {
      throw new Error("503");
    });
    expect(decision).toMatchObject({ action: "park", rule: "model_failed" });
    expect(decision.reason).toContain("503");
  });

  it("a time limit becomes park", async () => {
    const { context } = ctx(
      (input) =>
        new Promise((_, reject) => {
          input.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      { modelTimeoutMs: 20 },
    );
    const decision = await triage(base, context);
    expect(decision).toMatchObject({ action: "park", rule: "model_failed" });
    expect(decision.reason).toContain("no answer within 20 ms");
  });

  it("without a model it parks", async () => {
    expect((await decide({})).decision).toMatchObject({ action: "park", rule: "no_model" });
  });

  it("redacts the summary and fences it", () => {
    const prompt = modelPrompt(
      { ...base, summary: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789 ```" },
      {},
    );
    expect(prompt).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    expect(prompt).toContain("```text");
  });
});

describe("shrink", () => {
  const unit = (p: string, f: string) => ({ package: p, file: f });

  it("splits by package, then by file, and stops at one file", () => {
    const all = [unit("a", "A.java"), unit("a", "B.java"), unit("b", "C.java")];
    const byPackage = shrink(all);
    expect(byPackage).toEqual([[unit("a", "A.java"), unit("a", "B.java")], [unit("b", "C.java")]]);
    const first = byPackage[0] ?? [];
    const byFile = shrink(first);
    expect(byFile).toEqual([[unit("a", "A.java")], [unit("a", "B.java")]]);
    expect(shrink(byFile[0] ?? [])).toEqual([]);
    expect(shrink([])).toEqual([]);
  });
});
