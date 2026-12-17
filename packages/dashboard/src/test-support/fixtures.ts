import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CrewEvent } from "@sunset-shift/core";
import { REPO_ROOT, scratchDir } from "@sunset-shift/core/test-support";

export const EPOCH = "2026-12-18";
export const EOL_FILE = join(REPO_ROOT, "config", "eol.json");

export interface Scratch {
  root: string;
  runsDir: string;
  runDir: string;
  budgetDir: string;
  approvalStore: string;
}

export function makeScratch(epoch: string = EPOCH): Scratch {
  const root = scratchDir("dashboard");
  const runsDir = join(root, "runs");
  const runDir = join(runsDir, epoch);
  mkdirSync(runDir, { recursive: true });
  return {
    root,
    runsDir,
    runDir,
    budgetDir: join(root, "budget"),
    approvalStore: join(root, "approvals", "permissions.json"),
  };
}

export function ev(
  kind: string,
  offsetSeconds: number,
  repo?: string,
  module?: string,
  data?: CrewEvent["data"],
  attempt?: number,
): CrewEvent {
  return {
    ts: new Date(Date.parse(`${EPOCH}T02:00:00Z`) + offsetSeconds * 1000).toISOString(),
    epoch: EPOCH,
    agent: "dispatcher",
    kind,
    ...(repo === undefined ? {} : { repo }),
    ...(module === undefined ? {} : { module }),
    ...(attempt === undefined ? {} : { attempt }),
    ...(data === undefined ? {} : { data }),
  };
}

export function writeEvents(dir: string, events: readonly CrewEvent[]): void {
  writeFileSync(join(dir, "events.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join(""));
}

/** A small night: every state once, a kill, a resume, a journal hit and links. */
export function smallNight(): CrewEvent[] {
  return [
    ev("module_queued", 0, "acme/shop", "core", { dependsOn: [] }),
    ev("module_queued", 0, "acme/shop", "web", { dependsOn: ["acme/shop/core"] }),
    ev("module_queued", 0, "acme/api", "db", { dependsOn: [] }),
    ev("module_queued", 0, "acme/api", "auth", { dependsOn: [] }),
    ev("module_queued", 0, "acme/api", "docs", { dependsOn: [] }),
    ev("module_started", 10, "acme/shop", "core", undefined, 1),
    ev("module_merged", 60, "acme/shop", "core", {
      pullRequest: "https://example.test/pr/1",
      traceUrl: "https://trace.example.test/t/1",
      gitarUrl: "javascript:alert(1)",
    }),
    ev("process_killed", 70),
    ev("night_restarted", 75),
    ev("controller.resubmitted", 76, "acme/api", "db"),
    ev("effect.reused", 77),
    ev("module_started", 80, "acme/api", "db", undefined, 1),
    ev("module_refused", 120, "acme/api", "db", {
      reason: "tests failed",
      evidence: "<img src=x onerror=alert(1)>",
    }),
    ev("module_parked", 130, "acme/api", "auth", { reason: "needs a person" }),
    ev("module_skipped", 140, "acme/api", "docs", { reason: "no code" }),
    ev("module_started", 150, "acme/shop", "web", undefined, 2),
    ev("controller.heartbeat", 160, undefined, undefined, {
      inProgress: [{ module: "acme/shop/web", step: "codemod" }],
      spentUsd: 1,
      timeLeftMs: 1000,
    }),
  ];
}

export function writeEffects(dir: string, keys: readonly string[]): void {
  writeFileSync(
    join(dir, "effects.jsonl"),
    keys.map((key) => `${JSON.stringify({ key, action: "push" })}\n`).join(""),
  );
}
