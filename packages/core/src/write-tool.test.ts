import { join } from "node:path";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { afterEach, describe, expect, it } from "vitest";
import { durablePaths } from "./durable.js";
import { type CrewContext, EffectClaims } from "./effect.js";
import { scratchDir } from "./test-support/harness.js";
import { defineWriteTool } from "./write-tool.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

function context(): CrewContext {
  const dir = scratchDir("write-tool");
  const paths = durablePaths(join(dir, "state"));
  const claims = new EffectClaims(paths.claims);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  open.push(claims, ledger);
  return { epoch: "e1", agent: "gatekeeper", runDir: join(dir, "run"), ledger, claims };
}

describe("defineWriteTool", () => {
  it("adds an idempotencyKey, sets the repeat policy and runs the body through effect()", async () => {
    const remote = new Map<string, { id: string }>();
    let acts = 0;
    const comment = defineWriteTool<{ body: string }, { id: string }>(context(), {
      name: "post_comment",
      description: "Post a comment.",
      properties: { body: { type: "string" } },
      visibilityWindowMs: 0,
      pollIntervalMs: 0,
      reconcile: async ({ idempotencyKey }) => remote.get(idempotencyKey),
      act: async ({ idempotencyKey }) => {
        acts += 1;
        const written = { id: `c${acts}` };
        remote.set(idempotencyKey, written);
        return written;
      },
    });
    expect(comment.inputSchema).toEqual({
      type: "object",
      properties: { body: { type: "string" }, idempotencyKey: { type: "string", minLength: 1 } },
      required: ["body", "idempotencyKey"],
      additionalProperties: false,
    });
    expect(comment.annotations?.repeatPolicy).toBe("reuse-until-mutation");
    const call = { body: "hi", idempotencyKey: "key-1" };
    expect(await comment.execute(call, undefined as never)).toEqual({ id: "c1" });
    expect(await comment.execute(call, undefined as never)).toEqual({ id: "c1" });
    expect(acts).toBe(1);
  });

  it("uses the effect defaults when no timing options are given", async () => {
    const remote = new Map<string, { id: string }>();
    const ping = defineWriteTool<{ body: string }, { id: string }>(context(), {
      name: "ping",
      description: "Ping.",
      properties: { body: { type: "string" } },
      reconcile: async ({ idempotencyKey }) => remote.get(idempotencyKey),
      act: async ({ idempotencyKey }) => {
        const written = { id: "p1" };
        remote.set(idempotencyKey, written);
        return written;
      },
    });
    const call = { body: "hi", idempotencyKey: "key-2" };
    expect(await ping.execute(call, undefined as never)).toEqual({ id: "p1" });
  });

  it("refuses a schema that declares idempotencyKey itself", () => {
    expect(() =>
      defineWriteTool(context(), {
        name: "x",
        description: "x",
        properties: { idempotencyKey: { type: "string" } },
        reconcile: async () => undefined,
        act: async () => ({}),
      }),
    ).toThrow("idempotencyKey is added by defineWriteTool");
  });
});
