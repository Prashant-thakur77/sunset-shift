import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, appendJsonLine, type CrewEvent, openBudget } from "@sunset-shift/core";
import { REPO_ROOT, scratchDir } from "@sunset-shift/core/test-support";
import type { FactSources } from "../facts.js";
import { patchFile } from "../facts-extra.js";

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

/** The same event at another time of the night, by another agent. */
export function at(hhmm: string, e: CrewEvent, agent: CrewEvent["agent"] = e.agent): CrewEvent {
  const day = hhmm < "12:00" ? "2026-12-19" : "2026-12-18";
  return { ...e, agent, ts: `${day}T${hhmm}:00.000Z` };
}

/** Where `collectFacts` reads the fixture night: the window, the roster and the cap. */
export function sourcesFor(night: Night): FactSources {
  return {
    runsRoot: night.runsRoot,
    budgetDir: night.budgetDir,
    eolFile: EOL_PATH,
    capUsd: 25,
    window: { start: "22:00", end: "05:00", timeZone: "UTC" },
    roster: [{ repo: "acme/shop", packs: ["java17"] }],
  };
}

/** The refused patch of the `<b>legacy</b>` module, with markup in the hunk. */
export const LEGACY_PATCH = [
  "diff --git a/src/test/java/FooTest.java b/src/test/java/FooTest.java",
  "--- a/src/test/java/FooTest.java",
  "+++ b/src/test/java/FooTest.java",
  "@@ -37,7 +37,6 @@ class FooTest {",
  "   void total() {",
  "     var cart = new Cart();",
  "-    assertEquals(3, cart.total());",
  "+    // <script>alert(1)</script>",
  "   }",
  "",
].join("\n");

/** A full night: two merged, one refused, one parked, one skipped, two kills, a repeated effect. */
export async function fullNight(night: Night): Promise<void> {
  emit(
    night,
    at(
      "22:00",
      event("controller.planned", undefined, undefined, {
        repositories: 3,
        capUsd: 25,
        modules: 11,
        carriedOver: 0,
        retired: 0,
      }),
      "controller",
    ),
    at(
      "22:04",
      event("scout_done", "acme/shop", undefined, {
        modules: 40,
        alreadyMigrated: 12,
        testMethods: 212,
        runtime: "Java 8",
        build: "Maven",
      }),
      "scout",
    ),
    at(
      "22:31",
      event("codemod_patch", "acme/shop", "core", { pack: "java17", files: 14 }),
      "codemod",
    ),
    at("22:40", event("tests_passed", "acme/shop", "core", { tests: 212, jdk: "17" }), "codemod"),
    at(
      "22:52",
      event("module_merged", "acme/shop", "core", {
        pullRequest: "acme/shop#12",
        gate: "passed",
        gitar: "no findings",
        oracle: "passed",
        behaviour: "passed",
        releaseGate: "passed",
        receipt: "r-1",
        filesChanged: 14,
        linesAdded: 120,
        linesRemoved: 45,
        testsBefore: 212,
        testsAfter: 212,
        classVersionBefore: 52,
        classVersionAfter: 61,
      }),
    ),
    at(
      "23:10",
      event("module_merged", "acme/shop", "web", {
        pullRequest: "acme/shop#13",
        gate: "passed",
        releaseGate: "not_applicable",
      }),
    ),
    at("03:00", event("module_parked", "acme/api", "billing", { reason: "waiting for approval" })),
    at("03:12", event("process_killed", undefined, undefined, { pid: 41 }), "controller"),
    at(
      "03:13",
      event("night_restarted", "acme/shop", "web", {
        finishedSteps: 3,
        repeated: 1,
        step: 4,
        agent: "gatekeeper",
      }),
      "controller",
    ),
    at("04:00", event("process_killed", undefined, undefined, { pid: 42 }), "controller"),
    at(
      "04:26",
      event("module_refused", "acme/shop", "<b>legacy</b>", {
        reason: "assertion_removed",
        evidence: "FooTest.java:40 lost an assertEquals",
        costUsd: 1.234,
      }),
      "gatekeeper",
    ),
    at("04:30", event("module_skipped", "acme/api", "docs", { reason: "listed in skipModules" })),
    at("04:31", event("sonar_delta", "acme/shop", "core", { introduced: 3, fixed: 5 })),
    at("04:32", event("gitar_delta", "acme/shop", "core", { raised: 4, fixed: 2 })),
    at(
      "04:33",
      event("check_not_run", "acme/shop", "web", { name: "mutation run", detail: "no space left" }),
    ),
    at("04:34", event("flaky_rerun", "acme/shop", "web", { step: "tests" }), "pipeline"),
    at(
      "05:00",
      event("controller.night_ended", undefined, undefined, {
        reason: "window_end",
        merged: 2,
        refused: 1,
        parked: 1,
        skipped: 1,
        stopped: 0,
        spentUsd: 7.5,
        capUsd: 25,
      }),
      "controller",
    ),
  );
  appendJsonLine(join(night.runDir, "receipts.jsonl"), {
    repo: "acme/shop",
    module: "web",
    receipt: "r-2",
  });
  const patch = patchFile(night.runDir, "acme/shop", "<b>legacy</b>");
  mkdirSync(join(night.runDir, "patches"), { recursive: true });
  writeFileSync(patch, LEGACY_PATCH);
  appendEffects(night, ["a", "b", "b", "c"]);
  await spend(night, EPOCH, 7.5);
  await spend(night, "2026-12-17", 4.25);
}
