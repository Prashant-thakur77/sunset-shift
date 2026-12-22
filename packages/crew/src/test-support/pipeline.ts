import { join } from "node:path";
import type { CrewEvent, Refusal, Verdict } from "@sunset-shift/core";
import type { CharacterizeResult } from "../agents/characterizer.js";
import type { CodemodResult } from "../agents/codemod.js";
import type { GatekeeperReport } from "../agents/gatekeeper.js";
import type { MigratorResult } from "../agents/migrator.js";
import type { ScoutReport } from "../agents/scout.js";
import { type ModuleInput, type PipelineDeps, runModule, storeApprovals } from "../pipeline.js";
import type { RecipePack } from "../recipes/pack.js";

export const EPOCH = "2026-09-22";
export const OK: Verdict = { ok: true, checks: [] };

export const NIGHTLY = {
  maxAttemptsPerModule: 3,
  maxEnvironmentRetries: 2,
  autonomyK: 1,
  firstMergeNeedsApproval: false,
} as const;

export const PACK = {
  name: "java17",
  dir: "recipes/java17",
  applies: { build: "maven" },
  requires: [],
  codemod: [],
  guide: { path: "guide.md", text: "" },
  checks: { classMajor: 61, forbiddenImports: [] },
} as RecipePack;

export function moduleInput(
  repo: string,
  module: string,
  extra: Partial<ModuleInput> = {},
): ModuleInput {
  return {
    epoch: EPOCH,
    repo,
    module,
    modulePath: module,
    repoPath: `/repos/${repo}`,
    baseCommit: "abc123",
    dir: `/work/${repo}/${module}`,
    pack: PACK,
    base: "main",
    branch: `sunset/${module}`,
    moduleType: "jar",
    frozenTests: ["src/test/java/FooTest.java"],
    ...extra,
  };
}

export const captured: CharacterizeResult = {
  state: "captured",
  manifest: {} as never,
  hash: "h",
  path: "p",
  baseCommit: "abc123",
  created: true,
};

export function codemodResult(extra: Partial<CodemodResult> = {}): CodemodResult {
  return {
    patchHash: "patch-1",
    changedFiles: [],
    residue: { compileErrors: [], failingTests: [], dependencyConflicts: [], forbiddenImports: [] },
    restoredTestFiles: [],
    restoredWorkflowFiles: [],
    classMajors: [61],
    state: "codemod-only",
    reason: "ok",
    verdict: OK,
    environmentRetries: 0,
    ...extra,
  };
}

/** A codemod result that hands the module to the Migrator: no verdict yet. */
export function needsMigrator(): CodemodResult {
  const { verdict: _verdict, ...rest } = codemodResult();
  return { ...rest, state: "migrator" };
}

/** A Migrator result that passed without a verdict. */
export function migratedWithoutVerdict(): MigratorResult {
  const { verdict: _verdict, ...rest } = migrated();
  return rest;
}

export function mergedReport(): GatekeeperReport {
  return {
    prNumber: 7,
    headSha: "sha",
    checks: [
      { name: "sonar", status: "passed", detail: "" },
      { name: "gitar", status: "passed", detail: "" },
    ],
    notRun: [{ name: "vortex", reason: "not available" }],
    state: "merged",
    mergeCommit: "merge-sha",
    receiptHash: "receipt-1",
  };
}

export function refusedReport(refusals: Refusal[]): GatekeeperReport {
  return { prNumber: 8, headSha: "sha", checks: [], notRun: [], state: "refused", refusals };
}

export const migrated = (extra: Partial<MigratorResult> = {}): MigratorResult => ({
  state: "passed",
  reason: "ok",
  attempts: 1,
  environmentRetries: 0,
  patchHash: "patch-2",
  verdict: OK,
  ...extra,
});

/** Fakes for every agent; each call is recorded in `calls`. */
export function fakeDeps(overrides: Partial<PipelineDeps> = {}): {
  deps: PipelineDeps;
  events: CrewEvent[];
  calls: string[];
} {
  const events: CrewEvent[] = [];
  const calls: string[] = [];
  const deps: PipelineDeps = {
    nightly: NIGHTLY,
    emit: (e) => events.push(e),
    autonomy: {
      approval: () => ({ needed: false }),
      recordPass: () => true,
      recordRefusal: () => undefined,
      recordMerge: () => undefined,
    },
    characterize: async () => {
      calls.push("characterize");
      return captured;
    },
    codemod: async () => {
      calls.push("codemod");
      return codemodResult();
    },
    migrate: async () => {
      calls.push("migrate");
      return migrated();
    },
    gatekeep: async (input) => {
      calls.push("gatekeep");
      const report = mergedReport();
      // Like the real Gatekeeper: a hold, or a head nobody approved, ends in `ready`.
      const held =
        input.holdForApproval === true ||
        (input.approvedHeads !== undefined && !input.approvedHeads.includes(report.headSha));
      return held ? { ...report, state: "ready" } : report;
    },
    ...overrides,
  };
  return { deps, events, calls };
}

/**
 * The `approval_requested` event the real pipeline writes for a first merge on `o/a`, module `m`.
 * `home` is a scratch directory the caller has set as `SUNSET_HOME`.
 */
export async function firstMergeApprovalEvent(home: string): Promise<CrewEvent> {
  const { deps, events } = fakeDeps({
    approvals: storeApprovals(join(home, "approvals", "permissions.json")),
    autonomy: {
      approval: () => ({ needed: true, reason: "first_merge" }),
      recordPass: () => true,
      recordRefusal: () => undefined,
      recordMerge: () => undefined,
    },
  });
  await runModule(moduleInput("o/a", "m"), deps);
  const event = events.find((e) => e.kind === "approval_requested");
  if (event === undefined) throw new Error("the pipeline wrote no approval_requested event");
  return event;
}

/** A Scout report with the fields the Dispatcher reads. */
export function fakeReport(
  repo: string,
  modules: { id: string; dependsOn?: string[]; path?: string }[],
  extra: { testMethods?: number; coverage?: number[]; build?: boolean } = {},
): ScoutReport {
  return {
    repo,
    buildSystem: extra.build === false ? "unknown" : "maven",
    java: null,
    modules: modules.map((m) => ({
      id: m.id,
      path: m.path ?? m.id,
      packaging: "jar",
      dependsOn: m.dependsOn ?? [],
      mainFiles: 1,
      testFiles: 1,
      testMethods: 1,
      testParseErrors: 0,
    })),
    edges: [],
    order: modules.map((m) => m.id),
    units: modules.map((m) => [m.id]),
    cycles: [],
    totals: { mainFiles: 1, testFiles: 1, testMethods: extra.testMethods ?? 10 },
    problems: [],
    sonar: {
      coverage:
        extra.coverage === undefined
          ? { status: "unavailable", reason: "none" }
          : {
              status: "ok",
              data: extra.coverage.map((c, i) => ({ path: `f${i}` as never, coverage: c })),
            },
    },
  } as unknown as ScoutReport;
}
