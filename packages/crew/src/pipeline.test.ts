import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { appendEvent, type CrewEvent, type Refusal, resolveApproval } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { collectFacts } from "@sunset-shift/report";
import { untrusted } from "@sunset-shift/tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storeManifest } from "./agents/characterizer.js";
import { type CodemodResult, EMPTY_PATCH_HASH, RESTORED_TESTS_REASON } from "./agents/codemod.js";
import type { AttemptEvidence } from "./agents/migrator.js";
import type { TriageContext } from "./agents/triage.js";
import {
  gateFindingOf,
  type ModuleOutcome,
  type PipelineDeps,
  runModule,
  storeApprovals,
  unchangedEvidence,
  workflowNote,
} from "./pipeline.js";
import { fakeManifest, fakeMemory } from "./test-support/characterizer.js";
import {
  captured,
  codemodResult,
  EPOCH,
  fakeDeps,
  mergedReport,
  migrated,
  migratedWithoutVerdict,
  moduleInput,
  needsMigrator,
  OK,
  refusedReport,
} from "./test-support/pipeline.js";

afterEach(() => vi.unstubAllEnvs());

const REFUSAL: Refusal = { reason: "test_count_dropped", evidence: "3 tests fewer" };

function home(): string {
  const dir = scratchDir("pipeline");
  vi.stubEnv("SUNSET_HOME", dir);
  return dir;
}

const kinds = (events: CrewEvent[]): string[] => events.map((e) => e.kind);

describe("runModule: characterize", () => {
  it("ends skipped, parked for a merge and parked for a stop", async () => {
    const skipped = fakeDeps({
      characterize: async () => ({ state: "skipped", reason: "build fails on the old JDK" }),
    });
    const a = await runModule(moduleInput("o/a", "m"), skipped.deps);
    expect(a).toMatchObject({ state: "skipped", reason: "build fails on the old JDK" });

    const waiting = fakeDeps({
      characterize: async () => ({ state: "awaiting_merge", pullRequest: "12" }),
    });
    const b = await runModule(moduleInput("o/a", "m"), waiting.deps);
    expect(b).toMatchObject({ state: "parked", awaiting: "merge", carryOver: true });

    const stopped = fakeDeps({
      characterize: async () => ({ state: "stopped", kind: "tests_failed", reason: "red" }),
    });
    const c = await runModule(moduleInput("o/a", "m"), stopped.deps);
    expect(c).toMatchObject({ state: "parked", carryOver: true, nightsCarried: 0 });
    expect(c.reason).toMatch(/^tests_failed/);

    const budget = fakeDeps({
      characterize: async () => ({
        state: "stopped",
        kind: "test_keeper_failed",
        reason: "the budget refused the run",
      }),
    });
    const d = await runModule(moduleInput("o/a", "m"), budget.deps);
    expect(d).toMatchObject({ state: "parked", awaiting: "budget", carryOver: true });
  });

  it("runs the characterizer again after a machine fault, bounded by the environment retries", async () => {
    let n = 0;
    const once = fakeDeps({
      characterize: async () => {
        n++;
        return n === 1
          ? { state: "stopped", kind: "environment", reason: "no session started" }
          : { state: "skipped", reason: "build fails on the old JDK" };
      },
    });
    const a = await runModule(moduleInput("o/a", "m"), once.deps);
    expect(a).toMatchObject({ state: "skipped", environmentRetries: 1 });
    expect(n).toBe(2);
    expect(kinds(once.events)).toContain("step_retry");

    let runs = 0;
    const forever = fakeDeps({
      characterize: async () => {
        runs++;
        return { state: "stopped", kind: "environment", reason: "no session started" };
      },
    });
    const b = await runModule(moduleInput("o/a", "m"), forever.deps);
    expect(b.state).toBe("parked");
    expect(b.reason).toMatch(/^environment/);
    expect(b.environmentRetries).toBeGreaterThan(0);
    expect(runs).toBe(b.environmentRetries + 1);
    // A provider outage is not counted as this machine's fault.
    expect(b.machineFault).toBeUndefined();
  });

  it("marks a machine fault when the retries run out on a worker without a session", async () => {
    const reason = "test-keeper ended retry: worker error: store key refused";
    const { deps } = fakeDeps({
      characterize: async () => ({
        state: "stopped",
        kind: "environment",
        reason,
        noSession: true,
      }),
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome).toMatchObject({
      state: "parked",
      reason: `environment: ${reason}`,
      machineFault: true,
    });
  });
});

describe("runModule: codemod", () => {
  it("merges a codemod-only module", async () => {
    const { deps, calls, events } = fakeDeps();
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome).toMatchObject({
      state: "merged",
      pullRequest: 7,
      mergeCommit: "merge-sha",
      patchHash: "patch-1",
      carryOver: false,
    });
    expect(calls).toEqual(["characterize", "codemod", "gatekeep"]);
    expect(kinds(events)).toContain("check_not_run");
    for (const e of events) expect(e.agent).toBe("pipeline");
  });

  it("names the lowest observed class version as the old Java in the pull request body", async () => {
    const bodies: string[] = [];
    const { deps } = fakeDeps({
      characterize: async () => ({
        ...captured,
        manifest: { classVersion: { observed: [52, 53] } } as never,
      }),
      gatekeep: async (input) => {
        bodies.push(input.body);
        return mergedReport();
      },
    });
    await runModule(moduleInput("o/a", "m"), deps);
    expect(bodies[0]).toContain("from Java 8 to");
  });

  it("counts the failed calls of a parameterised test, not its id, in the pull request body", async () => {
    const bodies: string[] = [];
    // One method, 3 calls, 2 of them fail: 1 call passed, 2 more failed (one id in failingBefore).
    const id = "com.example.CalcTest#adds";
    const manifest = {
      totals: { executed: 3, passed: 1, failed: 2, skipped: 0 },
      results: { [id]: { executed: 3, passed: 1, failed: 2, skipped: 0 } },
      failingBefore: [id],
    };
    const { deps } = fakeDeps({
      characterize: async () => ({ ...captured, manifest: manifest as never }),
      gatekeep: async (input) => {
        bodies.push(input.body);
        return mergedReport();
      },
    });
    await runModule(moduleInput("o/a", "m"), deps);
    expect(bodies[0]).toContain("the 1 test that passed before");
    expect(bodies[0]).toContain("(2 more already failed before it)");
  });

  it("names the workflow files a person should update in the pull request body, only when there are some", async () => {
    const bodies: string[] = [];
    const withFiles = fakeDeps({
      codemod: async () => ({
        ...needsMigrator(),
        restoredWorkflowFiles: [".github/workflows/release.yml", ".github/workflows/ci.yml"],
      }),
      migrate: async () => ({
        ...migrated(),
        restoredWorkflowFiles: [".github/workflows/ci.yml"],
      }),
      gatekeep: async (input) => {
        bodies.push(input.body);
        return mergedReport();
      },
    });
    await runModule(moduleInput("o/a", "m"), withFiles.deps);
    expect(bodies[0]).toContain("Sunset Shift migrates m ");
    expect(bodies[0]).toContain("On purpose:");
    expect(
      bodies[0]?.endsWith(
        "\n\nPlease update these workflow files to the new JDK by hand: `.github/workflows/ci.yml`, `.github/workflows/release.yml`.\n",
      ),
    ).toBe(true);
    const plain = fakeDeps({
      gatekeep: async (input) => {
        bodies.push(input.body);
        return mergedReport();
      },
    });
    await runModule(moduleInput("o/a", "m"), plain.deps);
    expect(bodies[1]).toContain("Not checked: the application was not started");
    expect(bodies[1]).not.toContain("Please update");
    expect(workflowNote([".github/workflows/ci.yml"])).toBe(
      "\nPlease update this workflow file to the new JDK by hand: `.github/workflows/ci.yml`.\n",
    );
  });

  it("starts the pull request from the lowest observed class version", async () => {
    const bodies: string[] = [];
    const manifest = {
      ...fakeManifest(),
      classVersion: { observed: [52, 53], target: 61, sourceClasses: [] },
    };
    const { deps } = fakeDeps({
      characterize: async () => ({ ...captured, manifest }),
      gatekeep: async (input) => {
        bodies.push(input.body);
        return mergedReport();
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("merged");
    expect(bodies[0]).toContain("from Java 8 to Java 17");
  });

  it("sends a refusal of the codemod's output to the Migrator with its error lines", async () => {
    const sent: unknown[] = [];
    const lines = "[ERROR] repackage failed\n[ERROR] -> [Help 1]";
    const { deps, events } = fakeDeps({
      codemod: async () =>
        codemodResult({
          state: "migrator",
          verdict: {
            ok: false,
            refusals: [{ reason: "package_failed", evidence: lines }],
            checks: [],
          },
        }),
      migrate: async (input) => {
        sent.push(input.codemodEvidence);
        return migrated();
      },
    });
    await runModule(moduleInput("o/a", "m"), deps);
    expect(sent).toEqual([
      [{ attempt: 0, kind: "refused", reason: "package_failed", evidence: lines }],
    ]);
    expect(events.map((e) => e.kind)).toContain("codemod_refusals_sent");
  });

  it("passes the test and cause of a codemod refusal on to the Migrator", async () => {
    const sent: unknown[] = [];
    const refusal = {
      reason: "build_failed" as const,
      evidence: "a.CutTest: its test report cannot be read",
      test: "a.CutTest",
      cause: "java.lang.reflect.InaccessibleObjectException: Unable to make field accessible",
      file: "pom.xml",
      line: 3,
    };
    const { deps } = fakeDeps({
      codemod: async () =>
        codemodResult({
          state: "migrator",
          verdict: { ok: false, refusals: [refusal], checks: [] },
        }),
      migrate: async (input) => {
        sent.push(input.codemodEvidence);
        return migrated();
      },
    });
    await runModule(moduleInput("o/a", "m"), deps);
    expect(sent).toEqual([[{ attempt: 0, kind: "refused", ...refusal }]]);
  });

  it("parks codemod-only without an ok verdict, parked codemod, and a missing verdict", async () => {
    const bad = fakeDeps({
      codemod: async () =>
        codemodResult({ verdict: { ok: false, refusals: [REFUSAL], checks: [] } }),
    });
    expect((await runModule(moduleInput("o/a", "m"), bad.deps)).state).toBe("parked");
    const parked = fakeDeps({
      codemod: async () => codemodResult({ state: "parked", reason: "x" }),
    });
    expect((await runModule(moduleInput("o/a", "m"), parked.deps)).reason).toBe("x");
    const none = fakeDeps({
      codemod: async () => codemodResult({ state: "awaiting_approval" }),
    });
    expect((await runModule(moduleInput("o/a", "m"), none.deps)).state).toBe("parked");
  });

  it("ends an empty patch as unchanged without the Gatekeeper", async () => {
    for (const state of ["codemod-only", "awaiting_approval"] as const) {
      const { deps, calls, events } = fakeDeps({
        codemod: async () => codemodResult({ state, patchHash: EMPTY_PATCH_HASH }),
      });
      const outcome = await runModule(moduleInput("o/a", "m"), deps);
      expect(outcome).toMatchObject({
        state: "skipped",
        reason: "unchanged: the patch is empty",
        carryOver: false,
      });
      expect(calls).toEqual(["characterize"]);
      expect(events.find((e) => e.kind === "module_unchanged")?.data).toEqual({
        reason: "the patch is empty",
      });
    }
    const migratedEmpty = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => migrated({ patchHash: EMPTY_PATCH_HASH }),
    });
    const outcome = await runModule(moduleInput("o/a", "m"), migratedEmpty.deps);
    expect(outcome.state).toBe("skipped");
    expect(migratedEmpty.calls).toEqual(["characterize"]);
    expect(kinds(migratedEmpty.events)).toContain("module_unchanged");
  });

  it("reruns the codemod on retry with its environment count, then parks when it never ends", async () => {
    const counts: (number | undefined)[] = [];
    let n = 0;
    const { deps } = fakeDeps({
      codemod: async (i) => {
        counts.push(i.environmentRetries);
        n++;
        return n < 3 ? codemodResult({ state: "retry", environmentRetries: n }) : codemodResult();
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("merged");
    expect(counts).toEqual([0, 1, 2]);

    const forever = fakeDeps({
      codemod: async () => codemodResult({ state: "retry", environmentRetries: 1 }),
    });
    const parked = await runModule(moduleInput("o/a", "m"), forever.deps);
    expect(parked.state).toBe("parked");
    expect(parked.reason).toMatch(/^environment/);
  });
});

describe("runModule: migrate", () => {
  it("marks a machine fault for a worker that failed before a session, and for an error", async () => {
    const worker = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () =>
        migrated({
          state: "parked",
          reason:
            "environment: 2 environment retries, more than 1; the worker failed before a session: worker error: x",
          machineFault: true,
        }),
    });
    const parked = await runModule(moduleInput("o/a", "m"), worker.deps);
    expect(parked).toMatchObject({ state: "parked", machineFault: true });
    const thrown = fakeDeps({
      codemod: async () => {
        throw new Error("disk full");
      },
    });
    const error = await runModule(moduleInput("o/a", "m"), thrown.deps);
    expect(error).toMatchObject({
      state: "parked",
      reason: "error: disk full",
      machineFault: true,
    });
    const capped = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => migrated({ state: "parked", reason: "attempt_limit: 3 of 3" }),
    });
    expect((await runModule(moduleInput("o/a", "m"), capped.deps)).machineFault).toBeUndefined();
  });

  it("goes to the Gatekeeper when the Migrator passes", async () => {
    const { deps, calls } = fakeDeps({ codemod: async () => needsMigrator() });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome).toMatchObject({ state: "merged", patchHash: "patch-2", attempts: 1 });
    expect(calls).toEqual(["characterize", "migrate", "gatekeep"]);
  });

  it("passes frozen tests and the module to the Migrator", async () => {
    let seen: { frozenTests: readonly string[]; module: string } | undefined;
    const { deps } = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async (i) => {
        seen = { frozenTests: i.frozenTests, module: i.module };
        return migrated();
      },
    });
    await runModule(moduleInput("o/a", "m"), deps);
    expect(seen).toEqual({ frozenTests: ["src/test/java/FooTest.java"], module: "m" });
  });

  it("hands restored tests that do not compile to the Migrator and names them in the outcome", async () => {
    const restoredResult = (): CodemodResult => ({
      ...needsMigrator(),
      reason: `${RESTORED_TESTS_REASON}: the codemod changed 2 test file(s); with them restored the module does not compile`,
      restoredTestFiles: [
        { file: "src/test/java/b/BTest.java", change: "modified" },
        { file: "src/test/java/a/ATest.java", change: "deleted" },
      ],
      residue: {
        compileErrors: [
          { file: "src/test/java/a/ATest.java", line: 3, message: untrusted("cannot find symbol") },
        ],
        failingTests: [],
        dependencyConflicts: [],
        forbiddenImports: [],
      },
    });
    let evidence: readonly AttemptEvidence[] = [];
    const { deps, events } = fakeDeps({
      codemod: async () => restoredResult(),
      migrate: async (i) => {
        evidence = i.codemodEvidence ?? [];
        return migrated({ state: "parked", reason: "attempt_limit: 3 of 3" });
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.reason).toBe(RESTORED_TESTS_REASON);
    expect(evidence[0]?.evidence).toContain(
      "- src/test/java/a/ATest.java (deleted by the recipes)",
    );
    expect(evidence[0]?.evidence).toContain("src/test/java/a/ATest.java:3: cannot find symbol");
    expect(outcome).toMatchObject({
      state: "parked",
      restoredTestFiles: ["src/test/java/a/ATest.java", "src/test/java/b/BTest.java"],
    });
    expect(events.map((e) => e.kind)).toContain("restored_tests_sent");
  });

  it("lets the Migrator ask how many modules of the repository are not finished", async () => {
    let open: number | undefined;
    const asked: string[] = [];
    const { deps } = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async (i) => {
        open = i.openModules?.();
        return migrated();
      },
    });
    await runModule(moduleInput("o/a", "m"), {
      ...deps,
      openModules: (repo) => {
        asked.push(repo);
        return 3;
      },
    });
    expect(open).toBe(3);
    expect(asked).toEqual(["o/a"]);
  });

  it("gives the Gatekeeper the worker session of a Migrator patch, and none for a codemod-only one", async () => {
    const sessions: Array<string | undefined> = [];
    const gatekeep = async (i: { workerSessionId?: string; patchSource: string }) => {
      sessions.push(`${i.patchSource}:${i.workerSessionId}`);
      return mergedReport();
    };
    const viaMigrator = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => migrated({ workerSessionId: "worker-9" }),
      gatekeep,
    });
    const outcome = await runModule(moduleInput("o/a", "m"), viaMigrator.deps);
    expect(outcome).toMatchObject({ state: "merged", workerSessionId: "worker-9" });
    const alone = fakeDeps({ gatekeep });
    expect((await runModule(moduleInput("o/a", "m"), alone.deps)).state).toBe("merged");
    expect(sessions).toEqual(["worker:worker-9", "codemod:undefined"]);
  });

  it("parks when the Migrator parks or passes without a verdict", async () => {
    const parked = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => migrated({ state: "parked", reason: "attempt_limit: 3 of 3" }),
    });
    expect((await runModule(moduleInput("o/a", "m"), parked.deps)).reason).toBe(
      "attempt_limit: 3 of 3",
    );
    const noVerdict = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => migratedWithoutVerdict(),
    });
    expect((await runModule(moduleInput("o/a", "m"), noVerdict.deps)).state).toBe("parked");
  });

  it("reruns on retry within the counts, and parks past them", async () => {
    let n = 0;
    const ok = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => {
        n++;
        return n < 2 ? migrated({ state: "retry", environmentRetries: 1 }) : migrated();
      },
    });
    expect((await runModule(moduleInput("o/a", "m"), ok.deps)).state).toBe("merged");
    const spent = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => migrated({ state: "retry", environmentRetries: 3 }),
    });
    expect((await runModule(moduleInput("o/a", "m"), spent.deps)).reason).toMatch(/^environment/);
    const endless = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () => migrated({ state: "retry", environmentRetries: 0 }),
    });
    expect((await runModule(moduleInput("o/a", "m"), endless.deps)).reason).toBe(
      "migrator retry limit reached",
    );
    const budget = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () =>
        migrated({ state: "retry", reason: "tirion budget_refused; not counted" }),
    });
    expect(await runModule(moduleInput("o/a", "m"), budget.deps)).toMatchObject({
      state: "parked",
      awaiting: "budget",
      carryOver: true,
    });
  });
});

describe("runModule: gatekeeper and triage", () => {
  const migratorDeps = {
    codemod: async () => needsMigrator(),
  };

  it("refuses when triage parks a refusal, and records the refusal", async () => {
    const refused: string[] = [];
    const { deps, events } = fakeDeps({
      gatekeep: async () => refusedReport([REFUSAL]),
      lessons: {
        recordMerged: async () => undefined,
        recordRefused: async (repo, module) => {
          refused.push(`${repo}/${module}`);
          return [];
        },
        lessonSource: () => async () => [],
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome).toMatchObject({ state: "refused", carryOver: true });
    expect(outcome.refusals).toEqual([REFUSAL]);
    expect(refused).toEqual(["o/a/m"]);
    expect(kinds(events)).toContain("triage_followed");
  });

  it("sends the gates' findings against the codemod's patch to the worker's first input", async () => {
    const gitar: Refusal = { reason: "gitar_blocking", evidence: "Quality: one" };
    const reports = [refusedReport([gitar]), mergedReport()];
    const retries: unknown[] = [];
    const { deps } = fakeDeps({
      codemod: async () => codemodResult({ patchHash: "codemod-patch" }),
      gatekeep: async () => reports.shift() ?? mergedReport(),
      migrate: async (i) => {
        retries.push(i.retryFrom);
        return migrated({ attempts: 1, patchHash: "p1" });
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("merged");
    expect(retries[0]).toMatchObject({
      attempts: 0,
      patchHash: "codemod-patch",
      evidence: [{ reason: "gitar_blocking", evidence: "Quality: one", kind: "refused" }],
    });
  });

  it("sends the module back to the Migrator on gate findings, within the attempt limit", async () => {
    const sonar: Refusal = { reason: "sonar_gate_failed", evidence: "1 new bug" };
    const reports = [refusedReport([sonar]), mergedReport()];
    const retries: unknown[] = [];
    const { deps } = fakeDeps({
      ...migratorDeps,
      gatekeep: async () => reports.shift() ?? mergedReport(),
      migrate: async (i) => {
        retries.push(i.retryFrom);
        return migrated({
          attempts: (i.retryFrom?.attempts ?? 0) + 1,
          patchHash: `p${retries.length}`,
        });
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("merged");
    expect(retries[1]).toMatchObject({
      round: 1,
      attempts: 1,
      evidence: [{ reason: "sonar_gate_failed", evidence: "1 new bug", kind: "refused" }],
    });

    const limited = fakeDeps({
      ...migratorDeps,
      gatekeep: async () => refusedReport([sonar]),
      migrate: async () => migrated({ attempts: 3 }),
    });
    const end = await runModule(moduleInput("o/a", "m"), limited.deps);
    expect(end.state).toBe("refused");
    expect(end.reason).toMatch(/^attempt_limit/);

    // After an approval the module was not migrated tonight, so it cannot be sent back.
    const carried: ModuleOutcome = {
      repo: "o/a",
      module: "m",
      state: "parked",
      reason: "approval",
      carryOver: true,
      awaiting: "approval",
      patchHash: "p1",
      verdict: OK,
      attempts: 1,
      refusals: [],
      environmentRetries: 0,
    };
    const inline = fakeDeps({
      gatekeep: async () => refusedReport([sonar]),
      approvals: { state: async () => "approved", request: async () => undefined },
    });
    const parked = await runModule(moduleInput("o/a", "m", { carried }), inline.deps);
    expect(parked.state).toBe("parked");
    expect(parked.reason).toMatch(/cannot send back/);
  });

  describe("a patch Tirion left unchanged after a gate's finding", () => {
    const sonar: Refusal = { reason: "sonar_gate_failed", evidence: "1 new bug\nat Foo.java:3" };

    /** Gatekeeper fake: refuses `p1` for the SonarQube finding, merges anything else. */
    const gates = (seen: string[]) => async (i: { patchHash: string }) => {
      seen.push(i.patchHash);
      return i.patchHash === "p1"
        ? {
            ...refusedReport([sonar]),
            checks: [{ name: "sonar" as const, status: "failed" as const, detail: "1 new bug" }],
          }
        : mergedReport();
    };

    it("is not pushed again: the Migrator gets one more attempt with the news", async () => {
      const gated: string[] = [];
      const sent: Parameters<NonNullable<PipelineDeps["migrate"]>>[0][] = [];
      const hashes = ["p1", "p1", "p2"];
      const { deps, events } = fakeDeps({
        ...migratorDeps,
        gatekeep: gates(gated),
        migrate: async (i) => {
          sent.push(i);
          return migrated({
            attempts: sent.length,
            patchHash: hashes[sent.length - 1] ?? "p9",
            answer: "nothing needs to change",
          });
        },
      });
      const outcome = await runModule(moduleInput("o/a", "m"), deps);
      expect(outcome).toMatchObject({ state: "merged", attempts: 3, patchHash: "p2" });
      // p1 was checked once; the unchanged p1 never reached the Gatekeeper.
      expect(gated).toEqual(["p1", "p2"]);
      const unchanged = events.filter((e) => e.kind === "unchanged_patch");
      expect(unchanged).toHaveLength(1);
      expect(unchanged[0]?.data).toMatchObject({ patchHash: "p1", gate: "SonarQube", attempts: 2 });
      const third = sent[2]?.retryFrom;
      expect(third).toMatchObject({ round: 2, attempts: 2, patchHash: "p1" });
      const news = third?.evidence[0];
      expect(news).toMatchObject({ reason: "unchanged_patch", kind: "refused", attempt: 2 });
      expect(news?.evidence).toContain("The patch did not change");
      expect(news?.evidence).toContain("still blocks the merge");
      expect(news?.evidence).toContain("Finding: 1 new bug");
      expect(news?.evidence).toContain("Tirion's last answer: nothing needs to change");
      // The gate's own finding is still handed on after the news.
      expect(third?.evidence[1]).toMatchObject({ reason: "sonar_gate_failed" });
    });

    it("parks the module, in a plain sentence, when the patch stays unchanged twice", async () => {
      const gated: string[] = [];
      let n = 0;
      const { deps, events } = fakeDeps({
        ...migratorDeps,
        gatekeep: gates(gated),
        migrate: async () => {
          n++;
          // The Migrator's own repeat check parks a judged patch: the same news either way.
          return n === 3
            ? migrated({
                state: "parked",
                reason: "same_patch: attempt 3 gave the patch of attempt 2",
                attempts: 3,
                patchHash: "p1",
              })
            : migrated({ attempts: n, patchHash: "p1" });
        },
      });
      const outcome = await runModule(moduleInput("o/a", "m"), deps);
      expect(gated).toEqual(["p1"]);
      expect(outcome.state).toBe("parked");
      expect(outcome.reason).toBe(
        'SonarQube still blocks the merge with the finding "1 new bug", and Tirion left the patch unchanged twice.',
      );
      expect(outcome.attempts).toBe(3);
      expect(outcome.pullRequest).toBe(8);
      expect(events.filter((e) => e.kind === "unchanged_patch")).toHaveLength(2);
    });

    it("ends at the attempt limit, never later", async () => {
      const gated: string[] = [];
      let n = 0;
      const { deps } = fakeDeps({
        ...migratorDeps,
        gatekeep: gates(gated),
        migrate: async () => {
          n++;
          return migrated({ attempts: n === 1 ? 1 : 3, patchHash: "p1" });
        },
      });
      const outcome = await runModule(moduleInput("o/a", "m"), deps);
      expect(outcome.state).toBe("refused");
      expect(outcome.reason).toMatch(/^attempt_limit/);
      expect(n).toBe(2);
      expect(gated).toEqual(["p1"]);
    });

    it("checks the same patch again after a failed scan job, a refusal that is not a gate's, or for a waiting approval", async () => {
      const scanFailed = {
        ...refusedReport([{ reason: "sonar_gate_failed", evidence: "scan job failed" }]),
        checks: [
          { name: "sonar" as const, status: "failed" as const, detail: "scan_failed: job failed" },
        ],
      };
      for (const first of [scanFailed, refusedReport([REFUSAL])]) {
        const reports = [first, mergedReport()];
        const gated: string[] = [];
        const { deps, events } = fakeDeps({
          ...migratorDeps,
          triage: async () => ({
            action: "reprompt",
            source: "rule",
            rule: "gate_findings",
            reason: "r",
          }),
          gatekeep: async (i) => {
            gated.push(i.patchHash);
            return reports.shift() ?? mergedReport();
          },
          migrate: async (i) =>
            migrated({ attempts: (i.retryFrom?.attempts ?? 0) + 1, patchHash: "p1" }),
        });
        const outcome = await runModule(moduleInput("o/a", "m"), deps);
        expect(outcome.state).toBe("merged");
        expect(gated).toEqual(["p1", "p1"]);
        expect(kinds(events)).not.toContain("unchanged_patch");
      }
    });

    it("gives a held first merge with an unchanged patch the second attempt, then parks with the finding", async () => {
      const held: boolean[] = [];
      const { deps, events } = fakeDeps({
        ...migratorDeps,
        autonomy: {
          approval: () => ({ needed: true, reason: "first_merge" }),
          recordPass: () => true,
          recordRefusal: () => undefined,
          recordMerge: () => undefined,
        },
        approvals: { state: async () => "none", request: async () => undefined },
        gatekeep: async (i) => {
          held.push(i.holdForApproval === true);
          return held.length === 1
            ? {
                ...refusedReport([sonar]),
                checks: [{ name: "sonar" as const, status: "failed" as const, detail: "1 bug" }],
              }
            : { ...mergedReport(), state: "ready" as const };
        },
        migrate: async (i) =>
          migrated({ attempts: (i.retryFrom?.attempts ?? 0) + 1, patchHash: "p1" }),
      });
      const outcome = await runModule(moduleInput("o/a", "m"), deps);
      // Nothing approved, nothing pushed again: the unchanged patch never reached the Gatekeeper.
      expect(held).toEqual([true]);
      expect(events.filter((e) => e.kind === "unchanged_patch")).toHaveLength(2);
      expect(outcome.state).toBe("parked");
      expect(outcome.reason).toBe(
        'SonarQube still blocks the merge with the finding "1 new bug", and Tirion left the patch unchanged twice.',
      );
    });
  });

  it("names a gate's finding only for a refusal of SonarQube or Gitar that a patch can answer", () => {
    const failed = (name: "sonar" | "gitar", detail: string) => ({
      name,
      status: "failed" as const,
      detail,
    });
    const sonar: Refusal = { reason: "sonar_gate_failed", evidence: "1 new bug\ndetail" };
    const gitar: Refusal = { reason: "gitar_blocking", evidence: "rename this" };
    const both = {
      ...refusedReport([sonar, gitar]),
      checks: [failed("sonar", "1 new bug"), failed("gitar", "blocks")],
    };
    expect(gateFindingOf(both, "p1", "abc")).toEqual({
      patchHash: "p1",
      baseCommit: "abc",
      gate: "Gitar and SonarQube",
      finding: "1 new bug; rename this",
    });
    expect(gateFindingOf(both, "", "abc")).toBeUndefined();
    expect(gateFindingOf(mergedReport(), "p1", "abc")).toBeUndefined();
    expect(gateFindingOf(refusedReport([]), "p1", "abc")).toBeUndefined();
    expect(gateFindingOf(refusedReport([sonar, REFUSAL]), "p1", "abc")).toBeUndefined();
    const scan = { ...refusedReport([sonar]), checks: [failed("sonar", "scan_failed: job")] };
    expect(gateFindingOf(scan, "p1", "abc")).toBeUndefined();
    const notRun = {
      ...refusedReport([sonar]),
      checks: [{ name: "sonar" as const, status: "not_run" as const, detail: "" }],
    };
    expect(gateFindingOf(notRun, "p1", "abc")).toBeUndefined();
    const found = gateFindingOf(refusedReport([sonar]), "p1", "abc");
    expect(found?.gate).toBe("SonarQube");
    if (found === undefined) throw new Error("no finding");
    expect(unchangedEvidence(found, 2, undefined).evidence).toContain(
      "Tirion's last answer: none recorded",
    );
  });

  it("reruns once as flaky and follows retry", async () => {
    const decide = (action: "rerun_flaky" | "retry") =>
      vi.fn(async () => ({ action, source: "rule" as const, rule: "r", reason: "r" }));
    let flaky = 0;
    const first = fakeDeps({
      triage: decide("rerun_flaky"),
      gatekeep: async () => (flaky++ === 0 ? refusedReport([REFUSAL]) : mergedReport()),
    });
    expect((await runModule(moduleInput("o/a", "m"), first.deps)).state).toBe("merged");

    const twice = fakeDeps({
      triage: decide("rerun_flaky"),
      gatekeep: async () => refusedReport([REFUSAL]),
    });
    expect((await runModule(moduleInput("o/a", "m"), twice.deps)).reason).toMatch(
      /^flaky_rerun_spent/,
    );

    let again = 0;
    const retry = fakeDeps({
      triage: decide("retry"),
      gatekeep: async () => (again++ === 0 ? refusedReport([REFUSAL]) : mergedReport()),
    });
    expect((await runModule(moduleInput("o/a", "m"), retry.deps)).state).toBe("merged");

    const spent = fakeDeps({
      triage: decide("retry"),
      gatekeep: async () => refusedReport([REFUSAL]),
    });
    expect((await runModule(moduleInput("o/a", "m"), spent.deps)).reason).toMatch(/^environment/);
  });

  it("parks, not refuses, when triage parks for the budget", async () => {
    const { deps } = fakeDeps({
      triage: async () => ({
        action: "park",
        source: "rule",
        rule: "budget_refused",
        reason: "the budget refused the work",
      }),
      gatekeep: async () => refusedReport([REFUSAL]),
    });
    expect(await runModule(moduleInput("o/a", "m"), deps)).toMatchObject({
      state: "parked",
      awaiting: "budget",
      carryOver: true,
    });
  });

  it("parks with awaiting merge when the Gatekeeper parks", async () => {
    const { deps } = fakeDeps({
      gatekeep: async () => ({
        prNumber: 9,
        headSha: "s",
        checks: [],
        notRun: [],
        state: "parked",
        reason: "sonar did not answer",
      }),
    });
    expect(await runModule(moduleInput("o/a", "m"), deps)).toMatchObject({
      state: "parked",
      awaiting: "merge",
      carryOver: true,
      pullRequest: 9,
    });
  });

  it("uses the real triage by default and parks an unknown refusal as refused", async () => {
    const ctx: Omit<TriageContext, "epoch" | "emit"> = {};
    const { deps } = fakeDeps({
      gatekeep: async () => refusedReport([REFUSAL]),
      contexts: { triage: ctx },
    });
    expect((await runModule(moduleInput("o/a", "m"), deps)).state).toBe("refused");
  });

  it("passes the pack's challenge mode to the Gatekeeper", async () => {
    let mode: string | undefined;
    const { deps } = fakeDeps({
      gatekeep: async (i) => {
        mode = i.challengeMode;
        return mergedReport();
      },
    });
    const input = moduleInput("o/a", "m");
    await runModule({ ...input, pack: { ...input.pack, challengeMode: "test-migration" } }, deps);
    expect(mode).toBe("test-migration");
  });
});

describe("runModule: budget", () => {
  it("parks before characterize when the budget is past its soft stop", async () => {
    const { deps, calls } = fakeDeps({
      budget: { status: () => ({ spentUsd: 8, reservedUsd: 0, capUsd: 10, level: "soft_stop" }) },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome).toMatchObject({ state: "parked", awaiting: "budget", carryOver: true });
    expect(calls).toEqual([]);
  });

  it("goes on while the budget is ok", async () => {
    const { deps } = fakeDeps({
      budget: { status: () => ({ spentUsd: 1, reservedUsd: 0, capUsd: 10, level: "ok" }) },
    });
    expect((await runModule(moduleInput("o/a", "m"), deps)).state).toBe("merged");
  });
});

describe("runModule: approval", () => {
  const needsApproval = {
    autonomy: {
      approval: () => ({ needed: true as const, reason: "first_merge" as const }),
      recordPass: () => true,
      recordRefusal: () => undefined,
      recordMerge: () => undefined,
    },
  };

  async function pending(store: string): Promise<string> {
    const { listApprovals } = await import("@sunset-shift/core");
    const [record] = await listApprovals(store, { status: "pending" });
    if (record === undefined) throw new Error("no pending approval");
    return record.id;
  }

  it("parks before the merge, files one request, and merges on the next night once granted", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const first = fakeDeps({ ...needsApproval, approvals });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    expect(parked).toMatchObject({ state: "parked", awaiting: "approval", carryOver: true });
    expect(parked.verdict).toEqual(OK);
    // The pull request is opened and checked first; the request names it.
    expect(first.calls).toEqual(["characterize", "codemod", "gatekeep"]);
    expect(parked.pullRequest).toBeUndefined();
    // A restart files no second request.
    await runModule(moduleInput("o/a", "m"), first.deps);
    const { listApprovals } = await import("@sunset-shift/core");
    const filed = await listApprovals(store, {});
    expect(filed).toHaveLength(1);
    expect(filed[0]?.arguments).toMatchObject({ pr: 7, head: "sha" });
    expect(filed[0]?.reason).toBe(
      "merge needs a person (first_merge): review https://github.com/o/a/pull/7, SonarQube gate passed, Gitar approved",
    );

    // Still undecided: parked again without new agent calls.
    const waiting = fakeDeps({ ...needsApproval, approvals });
    const still = await runModule(moduleInput("o/a", "m", { carried: parked }), waiting.deps);
    expect(still).toMatchObject({ state: "parked", awaiting: "approval" });
    expect(waiting.calls).toEqual([]);

    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    const next = fakeDeps({ ...needsApproval, approvals });
    const merged = await runModule(moduleInput("o/a", "m", { carried: parked }), next.deps);
    expect(merged.state).toBe("merged");
    expect(next.calls).toEqual(["gatekeep"]);
  });

  it("names the Challenger checks that did not run in the reason of the request", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const held = fakeDeps({
      ...needsApproval,
      approvals,
      gatekeep: async () => ({
        ...mergedReport(),
        state: "ready" as const,
        notRun: [
          { name: "vortex", reason: "not available" },
          { name: "challenger.framework_reads_classes", reason: "no class path" },
        ],
      }),
    });
    await runModule(moduleInput("o/a", "m"), held.deps);
    const { listApprovals } = await import("@sunset-shift/core");
    const filed = await listApprovals(store, {});
    expect(filed[0]?.reason).toBe(
      "merge needs a person (first_merge): review https://github.com/o/a/pull/7, SonarQube gate passed, Gitar approved, not checked: framework_reads_classes",
    );
  });

  it("names a package opened for the tests only in the reason and the pull request text", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const settings = (argLine: string[]) => ({
      flags: [],
      lists: { "pom.xml:argLine": argLine },
      modules: [],
      files: {},
    });
    const bodies: string[] = [];
    const run = async (before: string[]) => {
      const held = fakeDeps({
        ...needsApproval,
        approvals: storeApprovals(store),
        characterize: async () => ({
          ...captured,
          manifest: { settings: settings(before) } as never,
        }),
        readSettings: async () =>
          settings(["--add-opens java.base/java.lang=ALL-UNNAMED"]) as never,
        gatekeep: async (input) => {
          bodies.push(input.body);
          return { ...mergedReport(), state: "ready" as const };
        },
      });
      await runModule(moduleInput("o/a", "m"), held.deps);
    };
    await run([]);
    expect(bodies[0]).toContain("The tests run with java.base/java.lang opened (--add-opens).");
    const { listApprovals } = await import("@sunset-shift/core");
    const filed = await listApprovals(store, {});
    expect(filed[0]?.reason).toContain(", opened for the tests only: java.base/java.lang");
    // An opening of the base commit is not named.
    await run(["--add-opens java.base/java.lang=ALL-UNNAMED"]);
    expect(bodies[1]).not.toContain("The tests run with");
  });

  const requested = (events: CrewEvent[]): CrewEvent | undefined =>
    events.find((e) => e.kind === "approval_requested");

  it("names the cause of the request apart from its sentence", async () => {
    const never = {
      recordPass: () => true,
      recordRefusal: () => undefined,
      recordMerge: () => undefined,
    };
    for (const reason of ["first_merge", "not_earned"] as const) {
      const dir = home();
      const run = fakeDeps({
        approvals: storeApprovals(join(dir, "approvals", "permissions.json")),
        autonomy: { approval: () => ({ needed: true, reason }), ...never },
      });
      await runModule(moduleInput("o/a", "m"), run.deps);
      expect(requested(run.events)?.data).toMatchObject({ cause: reason });
      expect(requested(run.events)?.data?.reason).toMatch(
        new RegExp(`^merge needs a person \\(${reason}\\): review `),
      );
    }

    const dir = home();
    const all = fakeDeps({ approvals: storeApprovals(join(dir, "approvals", "permissions.json")) });
    await runModule(moduleInput("o/a", "m", { overrides: { approveEverything: true } }), all.deps);
    expect(requested(all.events)?.data).toMatchObject({ cause: "approve_everything" });
  });

  it("names head_moved as the cause when the head moved after the approval", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const first = fakeDeps({ ...needsApproval, approvals });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    const moved = fakeDeps({
      ...needsApproval,
      approvals,
      gatekeep: async () => ({ ...mergedReport(), headSha: "sha2", state: "ready" as const }),
    });
    await runModule(moduleInput("o/a", "m", { carried: parked }), moved.deps);
    expect(requested(moved.events)?.data).toMatchObject({ cause: "head_moved", head: "sha2" });
  });

  it("does not merge on an approval when the head moved after it", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const first = fakeDeps({ ...needsApproval, approvals });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });

    const moved = fakeDeps({
      ...needsApproval,
      approvals,
      gatekeep: async (input) => {
        const report = { ...mergedReport(), headSha: "sha2" };
        return input.approvedHeads?.includes("sha2") === true
          ? report
          : { ...report, state: "ready" as const };
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m", { carried: parked }), moved.deps);
    expect(outcome).toMatchObject({ state: "parked", awaiting: "approval" });
    expect(outcome.reason).toMatch(/head moved/);
    const { listApprovals } = await import("@sunset-shift/core");
    const open = await listApprovals(store, { status: "pending" });
    expect(open).toHaveLength(1);
    expect(open[0]?.arguments).toMatchObject({ pr: 7, head: "sha2" });

    // Approving the new head merges it on the night after.
    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    const next = await runModule(moduleInput("o/a", "m", { carried: parked }), moved.deps);
    expect(next.state).toBe("merged");
  });

  /** A module parked for approval of pull request 7 at head `sha`, and its store. */
  async function parkedForApproval() {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const parked = await runModule(
      moduleInput("o/a", "m"),
      fakeDeps({ ...needsApproval, approvals }).deps,
    );
    return { dir, store, approvals, parked };
  }

  it("records a pull request a person merged at the head asked about, and pushes nothing", async () => {
    const { approvals, parked } = await parkedForApproval();
    const read = vi.fn(async () => ({
      state: "merged" as const,
      headSha: "sha",
      mergeCommit: "m9",
    }));
    const next = fakeDeps({ ...needsApproval, approvals, pullRequest: read });
    const outcome = await runModule(moduleInput("o/a", "m", { carried: parked }), next.deps);
    expect(outcome).toMatchObject({
      state: "merged",
      mergedBy: "person",
      pullRequest: 7,
      mergeCommit: "m9",
      carryOver: false,
    });
    expect(next.calls).toEqual([]);
    expect(read).toHaveBeenCalledWith("o/a", 7);
    expect(next.events.find((e) => e.kind === "merged_by_person")?.data).toEqual({
      pullRequest: 7,
      mergeCommit: "m9",
      head: "sha",
    });
    expect(next.events.find((e) => e.kind === "module_merged")?.data?.mergedBy).toBe("person");
  });

  it("parks a pull request merged at another head, and refuses one closed by a person", async () => {
    const { approvals, parked } = await parkedForApproval();
    const other = fakeDeps({
      ...needsApproval,
      approvals,
      pullRequest: async () => ({ state: "merged", headSha: "sha2", mergeCommit: "m9" }),
    });
    const moved = await runModule(moduleInput("o/a", "m", { carried: parked }), other.deps);
    expect(moved.state).toBe("parked");
    expect(moved.reason).toMatch(/^merged outside the crew at another head: pull request 7/);
    expect(other.calls).toEqual([]);

    const noCommit = fakeDeps({
      ...needsApproval,
      approvals,
      pullRequest: async () => ({ state: "merged", headSha: "sha" }),
    });
    const odd = await runModule(moduleInput("o/a", "m", { carried: parked }), noCommit.deps);
    expect(odd.reason).toMatch(/no merge commit/);

    const closed = fakeDeps({
      ...needsApproval,
      approvals,
      pullRequest: async () => ({ state: "closed", headSha: "sha" }),
    });
    const refused = await runModule(moduleInput("o/a", "m", { carried: parked }), closed.deps);
    expect(refused).toMatchObject({ state: "refused", carryOver: false });
    expect(refused.reason).toMatch(/^approval_denied: a person closed pull request 7/);
  });

  it("does not merge an approved module whose pull request cannot be read", async () => {
    const { store, approvals, parked } = await parkedForApproval();
    const failing = async (): Promise<never> => {
      throw new Error("gh: network down");
    };
    const waiting = fakeDeps({ ...needsApproval, approvals, pullRequest: failing });
    const still = await runModule(moduleInput("o/a", "m", { carried: parked }), waiting.deps);
    expect(still).toMatchObject({ state: "parked", awaiting: "approval" });
    expect(kinds(waiting.events)).toContain("pull_request_look_failed");

    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    const approved = fakeDeps({ ...needsApproval, approvals, pullRequest: failing });
    const held = await runModule(moduleInput("o/a", "m", { carried: parked }), approved.deps);
    expect(held.reason).toMatch(/could not be read before the merge/);
    expect(approved.calls).toEqual([]);

    // Open at the head asked about: the merge goes on as before.
    const open = fakeDeps({
      ...needsApproval,
      approvals,
      pullRequest: async () => ({ state: "open", headSha: "sha" }),
    });
    const merged = await runModule(moduleInput("o/a", "m", { carried: parked }), open.deps);
    expect(merged.state).toBe("merged");
    expect(merged.mergedBy).toBeUndefined();
  });

  it("copies the manifest of an earlier night before the Gatekeeper, or starts over without one", async () => {
    const { dir, store, approvals, parked } = await parkedForApproval();
    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    const input = moduleInput("o/a", "m", { carried: parked });
    const module = { id: input.module, path: input.modulePath };
    const key = { repo: input.repo, module: input.module, baseCommit: input.baseCommit };
    const tonight = join(dir, "runs", EPOCH);
    const contexts = (memory: ReturnType<typeof fakeMemory>) =>
      ({ characterizer: { memory, runDir: tonight } }) as unknown as NonNullable<
        PipelineDeps["contexts"]
      >;

    // No record: characterized again from the start.
    const fresh = fakeDeps({ ...needsApproval, approvals, contexts: contexts(fakeMemory()) });
    await runModule(input, fresh.deps);
    expect(fresh.calls[0]).toBe("characterize");
    expect(kinds(fresh.events)).toContain("manifest_missing");

    // A record without its file: parked, the recorded behaviour is missing.
    const lost = fakeMemory();
    await lost.putFirst(key, "a".repeat(64));
    const gone = fakeDeps({ ...needsApproval, approvals, contexts: contexts(lost) });
    const parkedAgain = await runModule(input, gone.deps);
    expect(parkedAgain.state).toBe("parked");
    expect(parkedAgain.reason).toMatch(/^the recorded behaviour is missing/);
    expect(gone.calls).toEqual([]);

    // The file of an earlier night with the recorded hash: copied here, then the Gatekeeper.
    const memory = fakeMemory();
    const earlier = { memory, runDir: join(dir, "runs", "2026-09-21") };
    const first = await storeManifest(earlier, module, key, fakeManifest("a"));
    const found = fakeDeps({ ...needsApproval, approvals, contexts: contexts(memory) });
    const merged = await runModule(input, found.deps);
    expect(merged.state).toBe("merged");
    expect(found.calls).toEqual(["gatekeep"]);
    expect(found.events.find((e) => e.kind === "manifest_restored")?.data).toEqual({
      fromEpoch: "2026-09-21",
    });
    expect(existsSync(join(tonight, "manifests", basename(first.path)))).toBe(true);
  });

  it("says so when neither a manifest store nor a characterizer context is set", async () => {
    const { store, approvals, parked } = await parkedForApproval();
    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    const input = moduleInput("o/a", "m", { carried: parked });
    const bare = fakeDeps({ ...needsApproval, approvals });
    await runModule(input, bare.deps);
    expect(kinds(bare.events)).toContain("manifest_store_missing");
  });

  it("does not ask again while the approval for the moved head is pending", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const first = fakeDeps({ ...needsApproval, approvals });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    const movedGate = async (input: { approvedHeads?: readonly string[] | undefined }) => {
      const report = { ...mergedReport(), headSha: "sha2" };
      return input.approvedHeads?.includes("sha2") === true
        ? report
        : { ...report, state: "ready" as const };
    };
    await runModule(
      moduleInput("o/a", "m", { carried: parked }),
      fakeDeps({ ...needsApproval, approvals, gatekeep: movedGate }).deps,
    );
    const second = fakeDeps({ ...needsApproval, approvals, gatekeep: movedGate });
    const outcome = await runModule(moduleInput("o/a", "m", { carried: parked }), second.deps);
    expect(outcome).toMatchObject({ state: "parked", awaiting: "approval", carryOver: true });
    expect(kinds(second.events)).toContain("approval_head_pending");
    expect(kinds(second.events)).not.toContain("approval_head_moved");
    expect(kinds(second.events)).not.toContain("approval_requested");
    const { listApprovals } = await import("@sunset-shift/core");
    expect(await listApprovals(store, { status: "pending" })).toHaveLength(1);
  });

  it("parks awaiting approval and carried over when the head moves on every round", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const first = fakeDeps({ ...needsApproval, approvals });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    await resolveApproval(store, await pending(store), { approved: true, reviewerId: "p" });
    let n = 0;
    const chasing = fakeDeps({
      ...needsApproval,
      approvals: {
        ...approvals,
        state: async () => "approved" as const,
      },
      gatekeep: async () => {
        n += 1;
        return { ...mergedReport(), headSha: `s${n}`, state: "ready" as const };
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m", { carried: parked }), chasing.deps);
    expect(outcome).toMatchObject({ state: "parked", awaiting: "approval", carryOver: true });
    expect(outcome.reason).toMatch(/head kept moving/);
  });

  it("keeps a filed request and emits an event when the notifier throws", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const events: CrewEvent[] = [];
    const approvals = storeApprovals(
      store,
      async () => {
        throw new Error("post to https://hooks.example/secret failed\nsecond line");
      },
      (e) => events.push(e),
    );
    await expect(
      approvals.request({
        key: "k",
        epoch: EPOCH,
        repo: "o/a",
        module: "m",
        reason: "r",
        patchHash: "h",
      }),
    ).resolves.toBeUndefined();
    const { listApprovals } = await import("@sunset-shift/core");
    expect(await listApprovals(store, { status: "pending" })).toHaveLength(1);
    expect(kinds(events)).toEqual(["chat_approval_failed"]);
    const text = JSON.stringify(events);
    expect(text).toContain("post to <url> failed");
    expect(text).not.toContain("hooks.example");
    expect(text).not.toContain("second line");
  });

  it("ends refused when the approval is denied", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const first = fakeDeps({ ...needsApproval, approvals });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    await resolveApproval(store, await pending(store), { approved: false, reviewerId: "p" });
    const next = fakeDeps({ ...needsApproval, approvals });
    const outcome = await runModule(moduleInput("o/a", "m", { carried: parked }), next.deps);
    expect(outcome.state).toBe("refused");
    expect(outcome.reason).toMatch(/^approval_denied/);
    expect(next.calls).toEqual([]);
  });

  it("files the request again when it is not on file", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const carried: ModuleOutcome = {
      repo: "o/a",
      module: "m",
      state: "parked",
      reason: "approval: x",
      carryOver: true,
      awaiting: "approval",
      patchHash: "p1",
      verdict: OK,
      attempts: 0,
      refusals: [],
      environmentRetries: 0,
    };
    const { deps } = fakeDeps({ approvals: storeApprovals(store) });
    const outcome = await runModule(moduleInput("o/a", "m", { carried }), deps);
    expect(outcome).toMatchObject({ state: "parked", awaiting: "approval" });
    expect((await pending(store)).length).toBeGreaterThan(0);
  });

  it("parks a test-migration module for approval and keeps its verdict", async () => {
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const verdict = { ...OK, mode: "test-migration" as const, requiresApproval: true as const };
    const { deps, calls } = fakeDeps({
      approvals: storeApprovals(store),
      codemod: async () => codemodResult({ state: "awaiting_approval", verdict }),
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome).toMatchObject({ state: "parked", awaiting: "approval", carryOver: true });
    expect(outcome.verdict).toEqual(verdict);
    expect(calls).not.toContain("gatekeep");
  });
});

describe("runModule: errors", () => {
  it("parks with the first line of the error, redacted, and never throws", async () => {
    const { deps, events } = fakeDeps({
      codemod: async () => {
        throw new Error("boom with ghp_abcdefghijklmnopqrstuvwxyz0123456789AB\nsecond line");
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("parked");
    expect(outcome.reason).toMatch(/^error: boom with /);
    expect(outcome.reason).not.toContain("ghp_");
    expect(outcome.reason).not.toContain("second line");
    expect(kinds(events)).toEqual(expect.arrayContaining(["module_error", "module_parked"]));
  });

  it("parks when an agent context is missing and when the event sink fails", async () => {
    const { deps } = fakeDeps();
    const { characterize: _real, ...bare } = deps;
    const outcome = await runModule(moduleInput("o/a", "m"), bare);
    expect(outcome.reason).toBe("error: the characterizer context is not configured");

    let n = 0;
    const failing = fakeDeps({
      emit: () => {
        if (n++ > 0) throw new Error("disk full");
      },
    });
    const sinkFailed = await runModule(moduleInput("o/a", "m"), failing.deps);
    expect(sinkFailed).toMatchObject({ state: "parked", reason: "error: disk full" });
  });

  it("parks a lessons failure without stopping the module", async () => {
    const { deps, events } = fakeDeps({
      lessons: {
        recordMerged: async () => {
          throw new Error("memory down");
        },
        recordRefused: async () => [],
        lessonSource: () => async () => [],
      },
    });
    expect((await runModule(moduleInput("o/a", "m"), deps)).state).toBe("merged");
    expect(kinds(events)).toContain("lessons_failed");
  });
});

describe("carry-over of parked and refused modules", () => {
  const earlier = (extra: Partial<ModuleOutcome> = {}): ModuleOutcome => ({
    repo: "o/a",
    module: "m",
    state: "refused",
    reason: "x",
    carryOver: true,
    nightsCarried: 1,
    attempts: 0,
    refusals: [],
    environmentRetries: 0,
    ...extra,
  });
  const decide = (rule: string) => async () => ({
    action: "park" as const,
    source: "rule" as const,
    rule,
    reason: rule,
  });

  it("counts the nights: a try uses one, a fresh failure starts at 0", async () => {
    const failing = { gatekeep: async () => refusedReport([REFUSAL]) };
    const fresh = await runModule(moduleInput("o/a", "m"), fakeDeps(failing).deps);
    expect(fresh).toMatchObject({ state: "refused", carryOver: true, nightsCarried: 0 });
    const again = await runModule(
      moduleInput("o/a", "m", { carried: earlier() }),
      fakeDeps(failing).deps,
    );
    expect(again.nightsCarried).toBe(2);
  });

  it("does not use up a night while waiting for a decision or for the budget", async () => {
    const dir = home();
    const approvals = storeApprovals(join(dir, "approvals", "permissions.json"));
    const first = fakeDeps({
      approvals,
      autonomy: {
        approval: () => ({ needed: true, reason: "first_merge" }),
        recordPass: () => true,
        recordRefusal: () => undefined,
        recordMerge: () => undefined,
      },
    });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    const waiting = { ...parked, nightsCarried: 2 };
    const still = await runModule(
      moduleInput("o/a", "m", { carried: waiting }),
      fakeDeps({ approvals }).deps,
    );
    expect(still).toMatchObject({ awaiting: "approval", nightsCarried: 2 });
    const budget = fakeDeps({
      budget: { status: () => ({ spentUsd: 9, reservedUsd: 0, capUsd: 10, level: "hard_stop" }) },
    });
    const held = await runModule(moduleInput("o/a", "m", { carried: earlier() }), budget.deps);
    expect(held).toMatchObject({ awaiting: "budget", nightsCarried: 1 });
  });

  it("never carries over an injection or permission refusal, or a denied approval", async () => {
    for (const rule of ["injection_hit", "permission_refused"]) {
      const { deps } = fakeDeps({
        triage: decide(rule),
        gatekeep: async () => refusedReport([REFUSAL]),
      });
      expect(await runModule(moduleInput("o/a", "m"), deps)).toMatchObject({
        state: "parked",
        carryOver: false,
      });
    }
    const injected = fakeDeps({
      codemod: async () => needsMigrator(),
      migrate: async () =>
        migrated({ state: "parked", reason: "prompt_injection: x at README.md:2" }),
    });
    expect(await runModule(moduleInput("o/a", "m"), injected.deps)).toMatchObject({
      state: "parked",
      carryOver: false,
    });
    const dir = home();
    const store = join(dir, "approvals", "permissions.json");
    const approvals = storeApprovals(store);
    const asked = fakeDeps({
      approvals,
      autonomy: {
        approval: () => ({ needed: true, reason: "first_merge" }),
        recordPass: () => true,
        recordRefusal: () => undefined,
        recordMerge: () => undefined,
      },
    });
    const parked = await runModule(moduleInput("o/a", "m"), asked.deps);
    const { listApprovals } = await import("@sunset-shift/core");
    const [request] = await listApprovals(store, { status: "pending" });
    await resolveApproval(store, request?.id ?? "", { approved: false, reviewerId: "p" });
    const denied = await runModule(
      moduleInput("o/a", "m", { carried: parked }),
      fakeDeps({ approvals }).deps,
    );
    expect(denied).toMatchObject({ state: "refused", carryOver: false });
  });
});

describe("events the Clerk reads", () => {
  it("gives facts for a merged, a refused and a parked module", async () => {
    const dir = scratchDir("pipeline-facts");
    const runsRoot = join(dir, "runs");
    const sink = (e: CrewEvent) => appendEvent(join(runsRoot, EPOCH), e);
    const merged = fakeDeps({ emit: sink });
    await runModule(moduleInput("o/a", "merged-m"), merged.deps);
    const refused = fakeDeps({ emit: sink, gatekeep: async () => refusedReport([REFUSAL]) });
    await runModule(moduleInput("o/b", "refused-m"), refused.deps);
    const parked = fakeDeps({
      emit: sink,
      budget: { status: () => ({ spentUsd: 9, reservedUsd: 0, capUsd: 10, level: "hard_stop" }) },
    });
    await runModule(moduleInput("o/c", "parked-m"), parked.deps);
    const skipped = fakeDeps({
      emit: sink,
      characterize: async () => ({ state: "skipped", reason: "nothing to migrate" }),
    });
    await runModule(moduleInput("o/d", "skipped-m"), skipped.deps);

    const facts = collectFacts(EPOCH, {
      runsRoot,
      budgetDir: join(dir, "budget"),
      eolFile: join(dir, "eol.json"),
    });
    expect(facts.counts.merged.value).toBe(1);
    expect(facts.counts.refused.value).toBe(1);
    expect(facts.counts.parked.value).toBe(1);
    expect(facts.counts.skipped.value).toBe(1);
    expect(facts.merged[0]).toMatchObject({
      pullRequest: { value: "7" },
      gate: { value: "passed" },
      gitar: { value: "passed" },
      receipt: { value: "receipt-1" },
    });
    expect(facts.refused[0]?.reason.value).toMatch(/test_count_dropped/);
    expect(facts.refused[0]?.evidence.value).toBe("test_count_dropped: 3 tests fewer");
    expect(facts.needsPerson[0]?.reason.value).toMatch(/^budget: hard_stop/);
    expect(facts.notRun.map((n) => n.name.value)).toContain("vortex");
  });
});

describe("runModule: standing refusals of the Challenger", () => {
  const reader = (n: number): AttemptEvidence => ({
    attempt: n,
    kind: "refused",
    reason: "class_reader_too_old",
    evidence: "Guice 3.0 cannot create an injected object on Java 17\nat Foo.java:3",
  });
  const environment: AttemptEvidence = {
    attempt: 2,
    kind: "refused",
    reason: "build_failed",
    evidence: "timeout after 600s",
  };
  const finding: Refusal = { reason: "gitar_blocking", evidence: "Guice jump is untested" };

  it("hands the earlier refusals to the next round and names them in the pull request text", async () => {
    const reports = [refusedReport([finding]), mergedReport()];
    const seen: { standing: readonly string[] | undefined; round: number | undefined }[] = [];
    const bodies: string[] = [];
    const withMoves: string[] = [];
    const { deps } = fakeDeps({
      codemod: async () => needsMigrator(),
      gatekeep: async (input) => {
        bodies.push(input.body);
        withMoves.push(
          input.bodyFor?.(
            "diff --git a/pom.xml b/pom.xml\n--- a/pom.xml\n+++ b/pom.xml\n@@ -1,3 +1,3 @@\n <artifactId>jacoco-maven-plugin</artifactId>\n-<version>0.8.3</version>\n+<version>0.8.16</version>\n",
          ) ?? "",
        );
        return reports.shift() ?? mergedReport();
      },
      migrate: async (i) => {
        seen.push({ standing: i.standingRefusals, round: i.retryFrom?.round });
        return migrated({
          attempts: (i.retryFrom?.attempts ?? 0) + 2,
          patchHash: `p${seen.length}`,
          attemptRefusals: i.retryFrom === undefined ? [reader(1), reader(2), environment] : [],
        });
      },
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("merged");
    expect(seen[0]?.standing).toBeUndefined();
    expect(seen[1]).toEqual({
      round: 1,
      standing: ["class_reader_too_old: Guice 3.0 cannot create an injected object on Java 17"],
    });
    expect(bodies[0]).toContain(
      'an earlier attempt was refused with "Guice 3.0 cannot create an injected object on Java 17". This patch passes the same checks.',
    );
    expect(bodies[0]).not.toContain("timeout");
    expect(bodies[1]).toContain("Asked for by the crew's own checks");
    expect(bodies[0]).not.toContain("Against the base branch");
    expect(withMoves[0]).toContain(
      "Against the base branch, the POM files move these versions: jacoco-maven-plugin 0.8.3 to 0.8.16. ",
    );
    expect(withMoves[0]).toContain("Asked for by the crew's own checks");
  });

  it("keeps the newest five", async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      ...reader(i + 1),
      evidence: `refusal ${i + 1}`,
    }));
    const reports = [refusedReport([finding]), mergedReport()];
    const seen: (readonly string[] | undefined)[] = [];
    const { deps } = fakeDeps({
      codemod: async () => needsMigrator(),
      gatekeep: async () => reports.shift() ?? mergedReport(),
      migrate: async (i) => {
        seen.push(i.standingRefusals);
        return migrated({ attempts: 1, attemptRefusals: i.retryFrom ? [] : many });
      },
    });
    await runModule(moduleInput("o/a", "m"), deps);
    expect(seen[1]).toEqual([3, 4, 5, 6, 7].map((n) => `class_reader_too_old: refusal ${n}`));
  });
});
