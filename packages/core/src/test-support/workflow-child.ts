/**
 * The kill test's workflow, run in a child process: four steps, each a write tool on the fake
 * remote. `killAt` is `<step>:<point>` with point `before` (the write not yet sent), `accepted`
 * (the remote answered, nothing recorded) or `recorded` (the effect committed); the process then
 * sends itself SIGKILL. `STUB_RECONCILE=1` makes reconcile always answer `undefined`.
 */
import {
  AgentWorkflowRunner,
  defineWorkflow,
  inputStep,
  OmegaRuntime,
  outputStep,
  ToolRegistry,
  toolStep,
} from "@future-agi/omega-core";
import { openDurable } from "../durable.js";
import { type CrewContext, effectKey } from "../effect.js";
import { defineWriteTool, type WriteToolInput } from "../write-tool.js";
import { remoteRead, remoteWrite } from "./harness.js";

const [stateDir, runDir, portArg, caseId, killAt = ""] = process.argv.slice(2);
if (
  stateDir === undefined ||
  runDir === undefined ||
  portArg === undefined ||
  caseId === undefined
) {
  throw new Error("usage: workflow-child <state dir> <run dir> <port> <case id> [kill at]");
}
const port = Number(portArg);
const stubReconcile = process.env.STUB_RECONCILE === "1";

export const STEPS = ["1", "2", "3", "4"] as const;
export const keyOf = (id: string, step: string) =>
  effectKey({
    repo: "fixture/repo",
    module: `case-${id}`,
    patchHash: "p0",
    action: `write_${step}`,
  });

function maybeKill(step: string, point: string): void {
  if (killAt === `${step}:${point}`) process.kill(process.pid, "SIGKILL");
}

const durable = await openDurable(stateDir, `kill-test-${caseId}`);
const ctx: CrewContext = {
  epoch: "kill-test",
  agent: "controller",
  runDir,
  ledger: durable.ledger,
  claims: durable.claims,
};

const tools = new ToolRegistry();
for (const step of STEPS) {
  const write = defineWriteTool<{ step: string }, { id: string; key: string; step: string }>(ctx, {
    name: `write_${step}`,
    description: `Write step ${step} to the remote.`,
    properties: { step: { type: "string" } },
    visibilityWindowMs: 1_500,
    pollIntervalMs: 100,
    reconcile: async ({ idempotencyKey }) =>
      stubReconcile ? undefined : remoteRead(port, idempotencyKey),
    act: async ({ idempotencyKey }) => {
      maybeKill(step, "before");
      const written = await remoteWrite(port, idempotencyKey, step);
      maybeKill(step, "accepted");
      return written;
    },
  });
  tools.register({
    ...write,
    execute: async (input, context) => {
      const result = await write.execute(input as WriteToolInput<{ step: string }>, context);
      maybeKill(step, "recorded");
      return result;
    },
  });
}

const workflow = defineWorkflow({
  id: `kill-test-${caseId}`,
  name: "Kill test",
  steps: [
    inputStep(),
    ...STEPS.map((step) =>
      toolStep(`s${step}`, `write_${step}`, {
        arguments: { step, idempotencyKey: keyOf(caseId, step) },
      }),
    ),
    outputStep("final", { inputFrom: "nodes.s4.content" }),
  ],
}).workflow;

const runner = new AgentWorkflowRunner({ runtime: new OmegaRuntime({ tools }) });
const result = await runner.run(workflow, { input: {} });
durable.close();
process.stdout.write(`${JSON.stringify({ status: result.status })}\n`);
process.exitCode = result.status === "succeeded" ? 0 : 1;
