// A crew process that runs one Tirion task, for the kill tests. Arguments: run directory, budget
// directory, worktree, task text, tirion command, and an optional pause point: `before-settle`
// stops in the budget's settle, `after-return` stops after `runTirion` returned. At a pause the
// child writes `paused-<point>` next to the run directory and waits to be killed.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Budget, openBudget } from "@sunset-shift/core";
import { runTirion } from "../worker.js";

const [runDir, budgetDir, worktree, prompt, command, pause] = process.argv.slice(2);
if (
  runDir === undefined ||
  budgetDir === undefined ||
  worktree === undefined ||
  prompt === undefined ||
  command === undefined
) {
  throw new Error("usage: tirion-child <runDir> <budgetDir> <worktree> <prompt> <command>");
}
/** Marks the pause point and never resolves; the test kills the process here. */
function pauseHere(point: string): Promise<never> {
  writeFileSync(join(dirname(runDir as string), `paused-${point}`), "");
  setInterval(() => undefined, 1_000);
  return new Promise<never>(() => undefined);
}

const ledger = openBudget(budgetDir, "2026-09-22", { nightUsd: 10, repoUsd: 5 });
const budget: Budget =
  pause === "before-settle"
    ? {
        reserve: (key, scope, maxUsd) => ledger.reserve(key, scope, maxUsd),
        settle: () => pauseHere("before-settle"),
        status: () => ledger.status(),
        close: () => ledger.close(),
      }
    : ledger;
const outcome = await runTirion(
  {
    epoch: "2026-09-22",
    runDir,
    budget,
    command,
    vortex: { check: async () => ({ name: "tirion", status: "pass", message: "ready" }) },
  },
  {
    repo: "acme/app",
    module: "core",
    attempt: 1,
    key: "acme/app:core:1",
    prompt,
    worktree,
    timeoutS: 60,
    maxUsd: 1,
  },
);
if (pause === "after-return") await pauseHere("after-return");
process.stdout.write(`OUTCOME ${outcome.kind}\n`);
budget.close();
