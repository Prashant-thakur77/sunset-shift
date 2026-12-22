import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BudgetStatus,
  type CrewEvent,
  effect,
  effectKey,
  parseNightly,
  parseRoster,
} from "@sunset-shift/core";
import type { NightDeps, NightOptions } from "../night.js";
import {
  captured,
  EPOCH,
  fakeReport,
  mergedReport,
  moduleInput,
  NIGHTLY,
  refusedReport,
} from "./pipeline.js";

export { EPOCH };

/** The three fixture repositories: one merges, one is refused, one parks. */
export const REPOS = ["o/merged", "o/parked", "o/refused"] as const;

export const NIGHT_CONFIG = parseNightly(
  JSON.stringify({
    timezone: "UTC",
    start: "22:00",
    end: "05:00",
    maxModulesPerNight: 20,
    maxAttemptsPerModule: 3,
    maxEnvironmentRetries: 2,
    parallelModules: 1,
    autonomyK: NIGHTLY.autonomyK,
    firstMergeNeedsApproval: false,
  }),
);

export const OK_BUDGET: BudgetStatus = { spentUsd: 0, reservedUsd: 0, capUsd: 100, level: "ok" };

export interface FixtureRemote {
  has(key: string): Promise<boolean>;
  post(key: string): Promise<void>;
}

export interface FixtureOptions {
  home: string;
  repos?: readonly string[];
  /** `<repo>:<point>` with point `start`, `before`, `accepted` or `recorded`: SIGKILL there. */
  killAt?: string;
  budget?: () => BudgetStatus;
  now?: () => Date;
  nightly?: Partial<typeof NIGHT_CONFIG>;
  events?: CrewEvent[];
  clerk?: (epoch: string) => Promise<unknown>;
  /** Runs at the start of every module, before the agents. */
  onModule?: (repo: string) => Promise<void>;
  /**
   * A remote other than the default file one (the chaos driver passes the HTTP fake). `has` asks
   * whether a write with that key is visible; `post` writes it.
   */
  remote?: FixtureRemote;
  /**
   * Test only: the gateway's `reconcile` step finds nothing, as if the remote could not be asked.
   * It exists on this fixture alone; no product module, config or environment variable reaches it.
   */
  skipReconcile?: boolean;
  /** Called at every kill point (`start`, `before`, `accepted`, `recorded`) after `killAt`. */
  at?: (repo: string, point: string) => Promise<void>;
  /** Called at the start of the migrator step of every module that got past the characterizer. */
  onCodemod?: (repo: string) => Promise<void>;
  extraModules?: Record<string, { id: string; dependsOn?: string[] }[]>;
}

/** Reads the fake remote: the keys written so far. */
export function remoteKeys(home: string): string[] {
  const file = join(home, "remote.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => (JSON.parse(line) as { key: string }).key);
}

/** Options and deps of a night over the fixture repositories, with fake agents. */
export function nightFixture(f: FixtureOptions): { options: NightOptions; deps: NightDeps } {
  const repos = f.repos ?? REPOS;
  const roster = parseRoster(
    `repos:\n${repos.map((r) => `  - repo: ${r}\n    packs: [java17]\n`).join("")}`,
  );
  const reports = Object.fromEntries(
    repos.map((r) => [r, fakeReport(r, f.extraModules?.[r] ?? [{ id: "core" }])]),
  );
  const kill = async (repo: string, point: string): Promise<void> => {
    if (f.killAt === `${repo}:${point}`) process.kill(process.pid, "SIGKILL");
    await f.at?.(repo, point);
  };
  const remote: FixtureRemote = f.remote ?? {
    has: async (key) => remoteKeys(f.home).includes(key),
    post: async (key) =>
      appendFileSync(join(f.home, "remote.jsonl"), `${JSON.stringify({ key })}\n`),
  };
  const runDir = join(f.home, "runs", EPOCH);
  const options: NightOptions = {
    epoch: EPOCH,
    roster,
    nightly: { ...NIGHT_CONFIG, ...f.nightly },
    budget: { nightUsd: 100, repoUsd: 50 },
    reports,
    compressed: true,
    env: { SUNSET_HOME: f.home },
  };
  const deps: NightDeps = {
    lessons: { lessons: async () => [] },
    approvals: { state: async () => "none" },
    now: f.now ?? (() => new Date("2026-09-22T23:00:00Z")),
    budget: { status: f.budget ?? (() => OK_BUDGET) },
    pollMs: 10,
    heartbeatMs: 60_000,
    recoverStaleAfterMs: 400,
    graceMs: 2_000,
    clerk: f.clerk ?? (async () => undefined),
    moduleInput: (m) => moduleInput(m.repo, m.module),
    ...(f.events === undefined ? {} : { onEvent: (e) => f.events?.push(e) }),
    pipeline: (durable) => ({
      nightly: NIGHTLY,
      autonomy: {
        approval: () => ({ needed: false }),
        recordPass: () => true,
        recordRefusal: () => undefined,
        recordMerge: () => undefined,
      },
      lessons: {
        recordMerged: async () => undefined,
        recordRefused: async () => [],
        lessonSource: () => async () => [],
      },
      characterize: async (repo) => {
        await kill(repo.name, "start");
        await f.onModule?.(repo.name);
        if (repo.name === "o/parked") {
          return { state: "stopped", kind: "tests_failed", reason: "red" };
        }
        return captured;
      },
      codemod: async (input) => {
        await f.onCodemod?.(input.repo);
        return {
          patchHash: "patch-1",
          changedFiles: [],
          residue: {
            compileErrors: [],
            failingTests: [],
            dependencyConflicts: [],
            forbiddenImports: [],
          },
          restoredTestFiles: [],
          restoredWorkflowFiles: [],
          classMajors: [61],
          state: "codemod-only",
          reason: "ok",
          verdict: { ok: true, checks: [] },
          environmentRetries: 0,
        };
      },
      gatekeep: async (input) => {
        const key = effectKey({
          repo: input.repo,
          module: input.module,
          patchHash: input.patchHash,
          action: "open_pull_request",
        });
        await effect(
          {
            epoch: EPOCH,
            agent: "gatekeeper",
            runDir,
            ledger: durable.ledger,
            claims: durable.claims,
          },
          {
            key,
            action: "open_pull_request",
            visibilityWindowMs: 50,
            pollIntervalMs: 10,
            reconcile: async () =>
              f.skipReconcile !== true && (await remote.has(key)) ? { key } : undefined,
            act: async () => {
              await kill(input.repo, "before");
              await remote.post(key);
              await kill(input.repo, "accepted");
              return { key };
            },
          },
        );
        await kill(input.repo, "recorded");
        return input.repo === "o/refused"
          ? refusedReport([{ reason: "test_count_dropped", evidence: "3 tests fewer" }])
          : mergedReport();
      },
    }),
  };
  return { options, deps };
}
