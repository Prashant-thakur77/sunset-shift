import { type ToolDefinition, tool } from "@future-agi/omega-core";
import { type CrewContext, effect } from "./effect.js";
import type { JsonObject } from "./types.js";

/** The input every write tool takes besides its own: the effect key, from `effectKey()`. */
export type WriteToolInput<TArgs extends JsonObject> = TArgs & { idempotencyKey: string };

export interface WriteToolOptions<TArgs extends JsonObject, TResult extends JsonObject> {
  name: string;
  description: string;
  /** JSON Schema of each argument except `idempotencyKey`. Every argument is required. */
  properties: Record<string, JsonObject>;
  /** Has the remote already got the write named by this key? */
  reconcile: (input: WriteToolInput<TArgs>) => Promise<TResult | undefined>;
  /** The write. It must leave a trace `reconcile` can find. */
  act: (input: WriteToolInput<TArgs>) => Promise<TResult>;
  visibilityWindowMs?: number;
  pollIntervalMs?: number;
}

/**
 * The only way to declare a write tool. The tool takes an `idempotencyKey`, repeats within one run
 * are suppressed by `repeatPolicy`, and every call runs through `effect()`, which covers restarts.
 */
export function defineWriteTool<TArgs extends JsonObject, TResult extends JsonObject>(
  ctx: CrewContext,
  options: WriteToolOptions<TArgs, TResult>,
): ToolDefinition<WriteToolInput<TArgs>, TResult> {
  if ("idempotencyKey" in options.properties) {
    throw new TypeError(`write tool ${options.name}: idempotencyKey is added by defineWriteTool`);
  }
  const inputSchema: JsonObject = {
    type: "object",
    properties: { ...options.properties, idempotencyKey: { type: "string", minLength: 1 } },
    required: [...Object.keys(options.properties), "idempotencyKey"],
    additionalProperties: false,
  };
  return tool<WriteToolInput<TArgs>, TResult>({
    name: options.name,
    description: options.description,
    inputSchema,
    // In 1.4.2 `repeatPolicy` and `idempotencyKeyArgument` are annotations, not top-level tool fields.
    annotations: {
      readOnly: false,
      idempotent: true,
      repeatPolicy: "reuse-until-mutation",
      idempotencyKeyArgument: "idempotencyKey",
    },
    execute: async (input) => {
      const { result } = await effect<TResult>(ctx, {
        key: input.idempotencyKey,
        action: options.name,
        reconcile: () => options.reconcile(input),
        act: () => options.act(input),
        ...(options.visibilityWindowMs === undefined
          ? {}
          : { visibilityWindowMs: options.visibilityWindowMs }),
        ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
      });
      return result;
    },
  });
}
