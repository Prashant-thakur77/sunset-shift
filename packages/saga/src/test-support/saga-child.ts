/**
 * The kill test's merge saga, run in a child process. `killAt` is `<op>:<before|after>` for a remote
 * operation, or `step:<stepId>` for the moment a step has done its work. The process then sends itself
 * SIGKILL. Prints the outcome as one JSON line.
 */
import { join } from "node:path";
import { type CrewContext, openDurable } from "@sunset-shift/core";
import { type MergeInput, runMergeSaga } from "../saga.js";
import { FilePrRemote } from "./pr-remote.js";

const [caseDir, killAt = ""] = process.argv.slice(2);
if (caseDir === undefined) throw new Error("usage: saga-child <case dir> [kill at]");

const kill = () => process.kill(process.pid, "SIGKILL");
const remote = new FilePrRemote(join(caseDir, "remote.json"), {
  onCall: (op, phase) => {
    if (killAt === `${op}:${phase}`) kill();
  },
});

const input: MergeInput = {
  repo: "fixture/repo",
  module: "mod-a",
  patchHash: "p0",
  prNumber: 7,
  headSha: "h1",
  baseBranch: "main",
};

const durable = await openDurable(join(caseDir, "state"), "saga-kill-test");
const ctx: CrewContext & { journal: typeof durable.journal } = {
  epoch: "saga-kill-test",
  agent: "controller",
  runDir: join(caseDir, "run"),
  ledger: durable.ledger,
  claims: durable.claims,
  journal: durable.journal,
};

const outcome = await runMergeSaga(ctx, input, remote, {
  visibilityWindowMs: 300,
  pollIntervalMs: 50,
  onStep: (stepId) => {
    if (killAt === `step:${stepId}`) kill();
  },
});
durable.close();
process.stdout.write(`${JSON.stringify(outcome)}\n`);
