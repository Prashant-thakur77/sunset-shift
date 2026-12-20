import { type Budget, type CrewEvent, type ModelProvider, openBudget } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EOL_PATH, EPOCH, fullNight, makeNight } from "../../report/src/test-support/fixtures.js";
import { runClerk } from "./agents/clerk.js";
import { triage } from "./agents/triage.js";
import { createRoleModel, type RoleModel, type RoleModelOptions } from "./role-model.js";

const SECRET = "test-key-value-0123456789";
const MODEL = "claude-haiku-5-5";

const open: Budget[] = [];
afterEach(() => {
  for (const budget of open.splice(0)) budget.close();
});

function budgetOf(): Budget {
  const budget = openBudget(scratchDir("role-model"), "2026-09-22", { nightUsd: 5, repoUsd: 5 });
  open.push(budget);
  return budget;
}

/** A provider that answers with `answer`, or throws, or never answers. */
function fake(behaviour: string | Error | "hang"): ModelProvider & { calls: number } {
  const provider = {
    id: MODEL,
    supports: ["text"],
    honorsMaxOutputTokens: true,
    hardBudget: { estimateInputTokens: () => 100 },
    calls: 0,
    async generate() {
      provider.calls += 1;
      if (behaviour instanceof Error) throw behaviour;
      if (behaviour === "hang") return new Promise<never>(() => undefined);
      return { content: behaviour, usage: { inputTokens: 100, outputTokens: 10 } };
    },
  };
  return provider as unknown as ModelProvider & { calls: number };
}

function make(extra: Partial<RoleModelOptions> = {}) {
  const events: CrewEvent[] = [];
  const budget = extra.budget ?? budgetOf();
  const model = createRoleModel({
    roleModel: MODEL,
    env: {},
    budget,
    epoch: "2026-09-22",
    emit: (e) => events.push(e),
    ...extra,
  });
  return { model, events, budget };
}

describe("createRoleModel", () => {
  it("gives no model, and no event, when roleModel is absent", () => {
    const { model, events } = make({
      roleModel: undefined,
      env: { MODEL_PROVIDER: "anthropic", MODEL_API_KEY: SECRET },
    });
    expect(model).toBeUndefined();
    expect(events).toEqual([]);
  });

  it.each([
    [
      "another provider",
      { MODEL_PROVIDER: "openai", MODEL_API_KEY: SECRET },
      "provider_not_anthropic",
    ],
    ["no provider", { MODEL_API_KEY: SECRET }, "provider_not_anthropic"],
    ["no key", { MODEL_PROVIDER: "anthropic" }, "MODEL_API_KEY_missing"],
  ])("gives no model for %s, and never shows the key", (_name, env, reason) => {
    const { model, events } = make({ env });
    expect(model).toBeUndefined();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "role_model_unavailable", data: { reason } });
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });

  it("gives no model for a model without a price", () => {
    const { model, events } = make({ roleModel: "claude-unpriced", provider: fake("x") });
    expect(model).toBeUndefined();
    expect(events[0]).toMatchObject({ data: { reason: "model_has_no_price" } });
  });

  it("builds the Anthropic provider with the key, and no event", () => {
    const { model, events } = make({ env: { MODEL_PROVIDER: "anthropic", MODEL_API_KEY: SECRET } });
    expect(model).toBeDefined();
    expect(events).toEqual([]);
  });

  it("answers through an Omega agent and settles the call in the budget", async () => {
    const provider = fake("retry");
    const { model, events, budget } = make({ provider });
    const answer = await (model as RoleModel).ask("triage", "what now?", 5000);
    expect(answer).toBe("retry");
    expect(provider.calls).toBe(1);
    const status = budget.status();
    expect(status.reservedUsd).toBe(0);
    expect(status.spentUsd).toBeGreaterThan(0);
    expect(events.map((e) => e.kind)).toEqual(["role_model_asked", "role_model_answered"]);
  });

  it("refuses a call the budget refuses, with an event", async () => {
    const budget = openBudget(scratchDir("role-model"), "2026-09-23", { nightUsd: 1, repoUsd: 1 });
    open.push(budget);
    await budget.reserve("held", { repo: "crew", module: "role-model" }, 0.9999);
    const provider = fake("retry");
    const { model, events } = make({ provider, budget });
    await expect((model as RoleModel).ask("triage", "x", 5000)).rejects.toThrow();
    expect(provider.calls).toBe(0);
    expect(events.at(-1)).toMatchObject({ kind: "role_model_failed" });
  });

  it("fails with an event when the provider throws, without the key", async () => {
    const { model, events } = make({
      provider: fake(new Error(`bad key ${SECRET}`)),
      env: { MODEL_API_KEY: SECRET },
    });
    await expect((model as RoleModel).ask("clerk", "x", 5000)).rejects.toThrow();
    expect(events.at(-1)).toMatchObject({ kind: "role_model_failed" });
    expect(JSON.stringify(events)).not.toContain(SECRET);
  });

  it("fails with an event when the call times out", async () => {
    const { model, events } = make({ provider: fake("hang") });
    await expect((model as RoleModel).ask("clerk", "x", 30)).rejects.toThrow("no answer within");
    expect(events.at(-1)).toMatchObject({ kind: "role_model_failed" });
  });

  it("refuses a pre-aborted signal before the provider and the budget", async () => {
    const provider = fake("retry");
    const { model, events, budget } = make({ provider });
    const controller = new AbortController();
    controller.abort();
    await expect((model as RoleModel).ask("triage", "x", 5000, controller.signal)).rejects.toThrow(
      "aborted before the call",
    );
    expect(provider.calls).toBe(0);
    const status = budget.status();
    expect(status.reservedUsd).toBe(0);
    expect(status.spentUsd).toBe(0);
    expect(events.at(-1)).toMatchObject({ kind: "role_model_failed", data: { role: "triage" } });
  });

  it("removes the abort listener it added to the caller's signal after each call", async () => {
    const { model } = make({ provider: fake("retry") });
    const added = new Set<unknown>();
    const removed = new Set<unknown>();
    const signal = {
      aborted: false,
      addEventListener: vi.fn((_type: string, listener: unknown) => added.add(listener)),
      removeEventListener: vi.fn((_type: string, listener: unknown) => removed.add(listener)),
    } as unknown as AbortSignal;
    for (let i = 0; i < 3; i += 1) {
      await (model as RoleModel).ask("triage", "x", 5000, signal);
    }
    expect(added.size).toBe(3);
    expect([...added].every((listener) => removed.has(listener))).toBe(true);
  });
});

describe("the Clerk's line", () => {
  async function clerkWith(answer: (line: string) => string | Error) {
    const night = makeNight();
    await fullNight(night);
    const provider = {
      ...fake("x"),
      async generate(request: { messages: { role: string; content: unknown }[] }) {
        const user = request.messages.findLast((m) => m.role === "user");
        const result = answer(String(user?.content ?? ""));
        if (result instanceof Error) throw result;
        return { content: result, usage: { inputTokens: 100, outputTokens: 10 } };
      },
    } as unknown as ModelProvider;
    const { model, budget } = make({ provider });
    const result = await runClerk({
      epoch: EPOCH,
      runsRoot: night.runsRoot,
      budgetDir: night.budgetDir,
      eolFile: EOL_PATH,
      capUsd: 25,
      env: {},
      evalClient: { evaluate: async () => ({ eval_results: [{ output: 0.9 }] }) },
      rephrase: (line) => (model as RoleModel).ask("clerk", line, 5000),
    });
    return { result, budget };
  }

  it("comes from the model when its numbers match", async () => {
    const { result, budget } = await clerkWith((line) => `Good morning. ${line}`);
    expect(result.summary.source).toBe("model");
    expect(budget.status().spentUsd).toBeGreaterThan(0);
  });

  it("is the template line when the model's numbers differ or the call fails", async () => {
    const differ = await clerkWith(() => "All good, 99 merged.");
    expect(differ.result.summary.source).toBe("template");
    expect(differ.result.summary.rejected).toBeDefined();
    const failed = await clerkWith(() => new Error("down"));
    expect(failed.result.summary.source).toBe("template");
    expect(failed.result.summary.rejected).toContain("rephrasing failed");
  });
});

describe("Triage with the model", () => {
  async function decide(behaviour: string | Error | "hang", timeoutMs = 5000) {
    const provider = fake(behaviour);
    const { model, events, budget } = make({ provider });
    const triageEvents: CrewEvent[] = [];
    const decision = await triage(
      { repo: "acme/app", module: "billing", summary: "it failed" },
      {
        epoch: "2026-09-22",
        emit: (e) => triageEvents.push(e),
        env: {},
        // Triage's own limit is the longer one, so the model's timeout event is written first.
        modelTimeoutMs: timeoutMs + 500,
        model: ({ prompt, signal }) =>
          (model as RoleModel).ask("triage", prompt, timeoutMs, signal),
      },
    );
    return { decision, events, budget };
  }

  it("takes the model's action when it is in the list", async () => {
    const { decision, budget } = await decide("retry");
    expect(decision).toMatchObject({ source: "model", action: "retry" });
    expect(budget.status().spentUsd).toBeGreaterThan(0);
  });

  it("parks when the action is not in the list", async () => {
    const { decision } = await decide("delete everything");
    expect(decision).toMatchObject({ action: "park", rule: "model_answer_outside_list" });
  });

  it("parks, with an event, when the provider throws or times out", async () => {
    const thrown = await decide(new Error("down"));
    expect(thrown.decision).toMatchObject({ action: "park", rule: "model_failed" });
    expect(thrown.events.at(-1)).toMatchObject({ kind: "role_model_failed" });
    const slow = await decide("hang", 30);
    expect(slow.decision).toMatchObject({ action: "park", rule: "model_failed" });
    expect(slow.events.at(-1)).toMatchObject({ kind: "role_model_failed" });
  });
});
