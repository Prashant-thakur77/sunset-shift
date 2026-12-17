import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, appendJsonLine, type CrewEvent, openBudget } from "@sunset-shift/core";
import { REPO_ROOT, scratchDir } from "@sunset-shift/core/test-support";

export const EPOCH = "2026-12-18";
export const EOL_PATH = join(REPO_ROOT, "config", "eol.json");

export interface Night {
  root: string;
  runsRoot: string;
  runDir: string;
  budgetDir: string;
  stateDir: string;
}

export function makeNight(epoch: string = EPOCH): Night {
  const root = scratchDir("report");
  const runsRoot = join(root, "runs");
  const runDir = join(runsRoot, epoch);
  mkdirSync(runDir, { recursive: true });
  return {
    root,
    runsRoot,
    runDir,
    budgetDir: join(root, "budget"),
    stateDir: join(root, "state"),
  };
}

export function event(
  kind: string,
  repo: string | undefined,
  module: string | undefined,
  data?: CrewEvent["data"],
  epoch: string = EPOCH,
): CrewEvent {
  return {
    ts: "2026-12-18T03:00:00.000Z",
    epoch,
    agent: "dispatcher",
    kind,
    ...(repo === undefined ? {} : { repo }),
    ...(module === undefined ? {} : { module }),
    ...(data === undefined ? {} : { data }),
  };
}

export function emit(night: Night, ...events: CrewEvent[]): void {
  for (const e of events) appendEvent(night.runDir, e, {});
}

export function appendEffects(night: Night, keys: readonly string[]): void {
  for (const key of keys)
    appendJsonLine(join(night.runDir, "effects.jsonl"), { key, action: "push", pid: 1 });
}

export async function spend(night: Night, epoch: string, usd: number): Promise<void> {
  const budget = openBudget(night.budgetDir, epoch, { nightUsd: 25, repoUsd: 25 });
  try {
    const key = `${epoch}-spend`;
    await budget.reserve(key, { repo: "acme/shop", module: "core" }, usd);
    await budget.settle(key, usd, {});
  } finally {
    budget.close();
  }
}

/** A full night: two merged, one refused, one parked, one skipped, a repeated effect. */
export async function fullNight(night: Night): Promise<void> {
  emit(
    night,
    event("module_merged", "acme/shop", "core", {
      pullRequest: "acme/shop#12",
      gate: "passed",
      gitar: "no findings",
      releaseGate: "passed",
      receipt: "r-1",
    }),
    event("module_merged", "acme/shop", "web", {
      pullRequest: "acme/shop#13",
      gate: "passed",
      releaseGate: "not_applicable",
    }),
    event("module_refused", "acme/shop", "<b>legacy</b>", {
      reason: "assertion_removed",
      evidence: "FooTest.java:40 lost an assertEquals",
      costUsd: 1.234,
    }),
    event("module_parked", "acme/api", "billing", { reason: "waiting for approval" }),
    event("module_skipped", "acme/api", "docs", { reason: "listed in skipModules" }),
    event("process_killed", undefined, undefined),
    event("process_killed", undefined, undefined),
    event("night_restarted", undefined, undefined),
    event("sonar_delta", "acme/shop", "core", { introduced: 3, fixed: 5 }),
    event("gitar_delta", "acme/shop", "core", { raised: 4, fixed: 2 }),
    event("check_not_run", "acme/shop", "web", { name: "mutation run", detail: "no space left" }),
  );
  appendJsonLine(join(night.runDir, "receipts.jsonl"), {
    repo: "acme/shop",
    module: "web",
    receipt: "r-2",
  });
  appendEffects(night, ["a", "b", "b", "c"]);
  await spend(night, EPOCH, 7.5);
  await spend(night, "2026-12-17", 4.25);
}
