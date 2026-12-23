import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CrewEvent, Refusal } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import {
  CODEMOD_SKIPPED_REASON,
  CODEMOD_SKIPPED_SENTENCE,
  type CodemodResult,
  EMPTY_PATCH_HASH,
  RESTORED_TESTS_REASON,
} from "./agents/codemod.js";
import type { GatekeeperReport } from "./agents/gatekeeper.js";
import type { MigratorResult } from "./agents/migrator.js";
import {
  checkpointFile,
  type ModuleCheckpoint,
  readCheckpoint,
  worktreePatchHash,
  writeCheckpoint,
} from "./checkpoint.js";
import {
  type CheckpointPort,
  type ModuleInput,
  type ModuleOutcome,
  type PipelineDeps,
  runModule,
} from "./pipeline.js";
import { fakeManifest } from "./test-support/characterizer.js";
import {
  captured,
  codemodResult,
  fakeDeps,
  mergedReport,
  migrated,
  moduleInput,
  needsMigrator,
  refusedReport,
} from "./test-support/pipeline.js";

const KEY = "o-a-m";

/** A step that never returns: the process was killed while it ran. */
function killedIn(): { hang: () => Promise<never>; reached: Promise<void> } {
  let reach: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return {
    reached,
    hang: () => {
      reach();
      return new Promise<never>(() => undefined);
    },
  };
}

const kinds = (events: CrewEvent[]): string[] => events.map((e) => e.kind);
const dataOf = (events: CrewEvent[], kind: string) => events.find((e) => e.kind === kind)?.data;

interface Night {
  path: string;
  /** Runs the module once with the fakes in `over`; the worktree holds `present`. */
  run: (
    over: Partial<PipelineDeps>,
    present: string,
    input?: Partial<ModuleInput>,
    port?: Partial<CheckpointPort>,
  ) => { done: Promise<unknown>; events: CrewEvent[]; calls: string[] };
}

function night(name: string): Night {
  const path = checkpointFile(scratchDir(`checkpoint ${name}`), KEY);
  return {
    path,
    run: (over, present, input = {}, port = {}) => {
      const { deps, events, calls } = fakeDeps({
        characterize: async () => {
          calls.push("characterize");
          return { ...captured, manifest: fakeManifest() };
        },
        ...over,
        checkpoint: { path, presentPatchHash: async () => present, ...port },
      });
      const wrapped: PipelineDeps = {
        ...deps,
        ...(over.migrate === undefined
          ? {}
          : {
              migrate: async (i) => {
                calls.push("migrate");
                return (over.migrate ?? (async () => migrated()))(i);
              },
            }),
        ...(over.codemod === undefined
          ? {}
          : {
              codemod: async (i) => {
                calls.push("codemod");
                return (over.codemod ?? (async () => needsMigrator()))(i);
              },
            }),
        ...(over.gatekeep === undefined
          ? {}
          : {
              gatekeep: async (i) => {
                calls.push("gatekeep");
                return (over.gatekeep ?? (async () => mergedReport()))(i);
              },
            }),
      };
      const done = runModule(moduleInput("o/a", "m", input), wrapped);
      return { done, events, calls };
    },
  };
}

/** The first run: the Migrator writes the patch of attempt 3, and the crew dies at the gates. */
async function killedAtGates(n: Night): Promise<void> {
  const kill = killedIn();
  void n.run(
    {
      codemod: async () => needsMigrator(),
      migrate: async () => migrated({ attempts: 3, patchHash: "p3", workerSessionId: "s-3" }),
      gatekeep: kill.hang,
    },
    "",
  ).done;
  await kill.reached;
}

/** The first run: the crew dies while the Migrator works on the codemod's residue. */
async function killedInMigrator(n: Night): Promise<void> {
  const kill = killedIn();
  void n.run({ codemod: async () => needsMigrator(), migrate: kill.hang }, "").done;
  await kill.reached;
}

/** The outcome a module was carried over with from an earlier night. */
function carriedFrom(extra: Partial<ModuleOutcome> = {}): ModuleOutcome {
  return {
    repo: "o/a",
    module: "m",
    state: "parked",
    reason: "environment: gone",
    carryOver: true,
    attempts: 0,
    refusals: [],
    environmentRetries: 0,
    ...extra,
  };
}

const merging = {
  codemod: async () => needsMigrator(),
  migrate: async () => migrated({ attempts: 1 }),
  gatekeep: async (): Promise<GatekeeperReport> => mergedReport(),
};

describe("a module after a crash", () => {
  it("killed at the gates with a Migrator patch, goes on at the gates and merges", async () => {
    const n = night("gates");
    await killedAtGates(n);
    const saved = JSON.parse(readFileSync(n.path, "utf8")) as ModuleCheckpoint;
    expect(saved).toMatchObject({
      stage: "gates",
      patchHash: "p3",
      attempts: 3,
      epoch: "2026-09-22",
    });

    const second = n.run(merging, "p3");
    const outcome = await second.done;
    expect(second.calls).toEqual(["gatekeep"]);
    expect(outcome).toMatchObject({ state: "merged", attempts: 3, workerSessionId: "s-3" });
    expect(dataOf(second.events, "resumed_from_checkpoint")).toMatchObject({
      stage: "gates",
      attempt: 3,
      patchHash: "p3",
    });
    expect(existsSync(n.path)).toBe(false);
  });

  it("killed during the Migrator, goes on with the Migrator without the codemod", async () => {
    const n = night("migrate");
    await killedInMigrator(n);
    expect((await readCheckpoint(n.path)).state).toBe("found");

    const second = n.run(merging, "patch-1");
    expect(await second.done).toMatchObject({ state: "merged" });
    expect(second.calls).toEqual(["migrate", "gatekeep"]);
    expect(dataOf(second.events, "resumed_from_checkpoint")).toMatchObject({
      stage: "migrate",
      attempt: 1,
    });
    expect(existsSync(n.path)).toBe(false);
  });

  describe("with 25 restored test files, killed after the codemod", () => {
    const files = Array.from(
      { length: 25 },
      (_, i) => `src/test/java/T${String(i).padStart(2, "0")}.java`,
    );
    const restored = (): CodemodResult => ({
      ...needsMigrator(),
      reason: `${RESTORED_TESTS_REASON}: the codemod changed 25 test file(s); with them restored the module does not compile`,
      restoredTestFiles: files.map((file) => ({ file, change: "modified" as const })),
    });
    const killedAfterRestore = async (n: Night): Promise<void> => {
      const kill = killedIn();
      void n.run({ codemod: async () => restored(), migrate: kill.hang }, "").done;
      await kill.reached;
    };

    it("names all 25 in the outcome after the restart", async () => {
      const n = night("restored tests");
      await killedAfterRestore(n);
      const saved = JSON.parse(readFileSync(n.path, "utf8")) as ModuleCheckpoint;
      expect(saved.restoredTestFiles).toEqual(files);

      const second = n.run(merging, "patch-1");
      expect(await second.done).toMatchObject({ state: "merged", restoredTestFiles: files });
      expect(second.calls).toEqual(["migrate", "gatekeep"]);
    });

    it("resumes a checkpoint written without the field from the evidence text", async () => {
      const n = night("restored tests old");
      await killedAfterRestore(n);
      const { restoredTestFiles: _dropped, ...old } = JSON.parse(
        readFileSync(n.path, "utf8"),
      ) as ModuleCheckpoint;
      writeFileSync(n.path, `${JSON.stringify(old)}\n`);

      const second = n.run(merging, "patch-1");
      const outcome = (await second.done) as ModuleOutcome;
      expect(outcome.state).toBe("merged");
      expect(second.calls).toEqual(["migrate", "gatekeep"]);
      expect(outcome.restoredTestFiles).toEqual(files.slice(0, 20));
    });

    it("does not use a checkpoint whose restored test files are damaged", async () => {
      const n = night("restored tests damaged");
      await killedAfterRestore(n);
      const saved = JSON.parse(readFileSync(n.path, "utf8")) as Record<string, unknown>;
      writeFileSync(n.path, `${JSON.stringify({ ...saved, restoredTestFiles: [1] })}\n`);
      expect(await readCheckpoint(n.path)).toEqual({
        state: "damaged",
        reason: "the restored test files are damaged",
      });
    });
  });

  it("killed after a failed codemod step was undone, the step is not run again and the note stays", async () => {
    const n = night("codemod skipped");
    const note = `codemod step upgrade-to-java17 failed: exited with 1; boom\n${CODEMOD_SKIPPED_SENTENCE}`;
    const skipped = (): CodemodResult => ({
      ...needsMigrator(),
      reason: `${CODEMOD_SKIPPED_REASON}: the codemods failed in step upgrade-to-java17, so the worker starts from the original code`,
      bodyNotes: [
        "The codemods failed in step upgrade-to-java17, so the worker started from the original code.",
      ],
      skippedStep: { step: "upgrade-to-java17", reason: "x", note },
    });
    const kill = killedIn();
    void n.run({ codemod: async () => skipped(), migrate: kill.hang }, "").done;
    await kill.reached;
    const saved = JSON.parse(readFileSync(n.path, "utf8")) as ModuleCheckpoint;
    expect(saved.evidence).toMatchObject([
      { attempt: 0, reason: CODEMOD_SKIPPED_REASON, evidence: note },
    ]);
    expect(saved.bodyNotes).toHaveLength(1);

    const sent: unknown[] = [];
    const bodies: string[] = [];
    const second = n.run(
      {
        ...merging,
        migrate: async (i) => {
          sent.push(i.codemodEvidence);
          return migrated({ attempts: 1 });
        },
        gatekeep: async (i) => {
          bodies.push(i.body);
          return mergedReport();
        },
      },
      "patch-1",
    );
    expect(await second.done).toMatchObject({ state: "merged" });
    expect(second.calls).toEqual(["migrate", "gatekeep"]);
    expect(sent[0]).toMatchObject([{ reason: CODEMOD_SKIPPED_REASON }]);
    expect(bodies[0]).toContain("The codemods failed in step upgrade-to-java17");
  });

  it("killed in a round sent back by a gate, the counters go on", async () => {
    const n = night("round");
    const sonar: Refusal = { reason: "sonar_gate_failed", evidence: "1 new bug" };
    const kill = killedIn();
    let migrations = 0;
    void n.run(
      {
        codemod: async () => needsMigrator(),
        migrate: async (): Promise<MigratorResult> => {
          migrations++;
          if (migrations > 1) return kill.hang();
          return migrated({ attempts: 1, patchHash: "p1", environmentRetries: 1 });
        },
        gatekeep: async () => refusedReport([sonar]),
      },
      "",
    ).done;
    await kill.reached;
    expect(JSON.parse(readFileSync(n.path, "utf8"))).toMatchObject({
      stage: "migrate",
      round: 1,
      attempts: 1,
      environmentRetries: 1,
    });

    const retries: unknown[] = [];
    const second = n.run(
      {
        ...merging,
        migrate: async (i) => {
          retries.push(i.retryFrom);
          return migrated({ attempts: 2, patchHash: "p2" });
        },
      },
      "p1",
    );
    const outcome = await second.done;
    expect(second.calls).toEqual(["migrate", "gatekeep"]);
    expect(retries[0]).toMatchObject({
      round: 1,
      attempts: 1,
      patchHash: "p1",
      evidence: [{ reason: "sonar_gate_failed", attempt: 1 }],
    });
    expect(outcome).toMatchObject({ state: "merged", attempts: 2, environmentRetries: 1 });
    expect(dataOf(second.events, "resumed_from_checkpoint")).toMatchObject({ attempt: 2 });
  });

  it("killed after the gates refused the codemod's patch, the worker still gets the findings", async () => {
    const n = night("codemod round");
    const gitar: Refusal = { reason: "gitar_blocking", evidence: "Quality: one" };
    const kill = killedIn();
    void n.run(
      {
        codemod: async () => codemodResult({ patchHash: "c1" }),
        migrate: async () => kill.hang(),
        gatekeep: async () => refusedReport([gitar]),
      },
      "",
    ).done;
    await kill.reached;

    const retries: unknown[] = [];
    const second = n.run(
      {
        ...merging,
        migrate: async (i) => {
          retries.push(i.retryFrom);
          return migrated({ attempts: 1, patchHash: "p1" });
        },
      },
      "c1",
    );
    await second.done;
    expect(retries[0]).toMatchObject({
      attempts: 0,
      patchHash: "c1",
      evidence: [{ reason: "gitar_blocking", evidence: "Quality: one" }],
    });
  });

  it("a carried module with 5 attempts starts a new night at 0 attempts and 0 environment retries", async () => {
    const n = night("carried new night");
    const gitar: Refusal = { reason: "gitar_blocking", evidence: "Quality: one" };
    let gates = 0;
    const retries: unknown[] = [];
    const run = n.run(
      {
        codemod: async () => codemodResult({ patchHash: "c1", environmentRetries: 0 }),
        migrate: async (i) => {
          retries.push(i.retryFrom);
          return migrated({ attempts: 1, patchHash: "p1" });
        },
        gatekeep: async () => (++gates === 1 ? refusedReport([gitar]) : mergedReport()),
      },
      "",
      {
        carried: carriedFrom({
          attempts: 5,
          environmentRetries: 2,
          reason: "attempt_limit: 5 of 5",
        }),
      },
    );
    const outcome = await run.done;
    expect(outcome).toMatchObject({ state: "merged", attempts: 1, environmentRetries: 0 });
    expect(retries[0]).toMatchObject({ attempts: 0, patchHash: "c1" });
    expect(run.calls).toContain("migrate");
  });

  it("a carried module with an approval decision keeps its attempts and environment retries", async () => {
    const n = night("carried approval numbers");
    const second = n.run(
      { ...merging, approvals: { state: async () => "pending", request: async () => undefined } },
      "p3",
      {
        carried: carriedFrom({
          awaiting: "approval",
          verdict: { ok: true, checks: [] },
          patchHash: "p3",
          reason: "approval: needed",
          attempts: 4,
          environmentRetries: 1,
        }),
      },
    );
    expect(await second.done).toMatchObject({ attempts: 4, environmentRetries: 1 });
  });

  it("a carried module resumed from a checkpoint keeps the checkpoint's attempts", async () => {
    const n = night("carried checkpoint numbers");
    const kill = killedIn();
    const carried = carriedFrom({ attempts: 5, environmentRetries: 2 });
    void n.run(
      {
        codemod: async () => needsMigrator(),
        migrate: async () => migrated({ attempts: 2, patchHash: "p2", workerSessionId: "s-2" }),
        gatekeep: kill.hang,
      },
      "",
      { carried },
    ).done;
    await kill.reached;
    const second = n.run(merging, "p2", { carried });
    expect(await second.done).toMatchObject({ state: "merged", attempts: 2 });
    expect(dataOf(second.events, "resumed_from_checkpoint")).toMatchObject({ stage: "gates" });
  });

  it.each([
    ["a changed worktree", "other", {}, "the worktree no longer holds its patch"],
    ["another base commit", "p3", { baseCommit: "def456" }, "another base commit"],
    ["another epoch", "p3", { epoch: "2026-09-23" }, "another epoch"],
  ] as const)("with %s starts over", async (_name, present, input, reason) => {
    const n = night(`over ${_name}`);
    await killedAtGates(n);
    const second = n.run(merging, present, input);
    expect(await second.done).toMatchObject({ state: "merged" });
    expect(second.calls).toEqual(["characterize", "codemod", "migrate", "gatekeep"]);
    expect(String(dataOf(second.events, "checkpoint_not_used")?.reason)).toContain(reason);
    expect(kinds(second.events)).not.toContain("resumed_from_checkpoint");
  });

  it("with a damaged file starts over", async () => {
    const n = night("damaged");
    await killedAtGates(n);
    writeFileSync(n.path, "{ half");
    const second = n.run(merging, "p3");
    expect(await second.done).toMatchObject({ state: "merged" });
    expect(second.calls[0]).toBe("characterize");
    expect(String(dataOf(second.events, "checkpoint_not_used")?.reason)).toContain("damaged");
  });

  it("with a worktree made new starts the Migrator's stage over", async () => {
    const n = night("new");
    await killedInMigrator(n);
    const second = n.run(merging, EMPTY_PATCH_HASH);
    await second.done;
    expect(second.calls).toEqual(["characterize", "codemod", "migrate", "gatekeep"]);
    expect(dataOf(second.events, "checkpoint_not_used")?.reason).toBe("the worktree was made new");
  });

  it("never goes to the gates with a patch the Challenger did not accept", async () => {
    const n = night("unaccepted");
    await killedAtGates(n);
    const saved = JSON.parse(readFileSync(n.path, "utf8")) as ModuleCheckpoint;
    await writeCheckpoint(n.path, { ...saved, verdict: { ok: false, refusals: [], checks: [] } });
    const second = n.run(merging, "p3");
    await second.done;
    expect(second.calls[0]).toBe("characterize");
    expect(String(dataOf(second.events, "checkpoint_not_used")?.reason)).toContain("Challenger");
  });

  it("a carried module killed at the gates goes on at the gates", async () => {
    const n = night("carried gates");
    const kill = killedIn();
    void n.run(
      {
        codemod: async () => needsMigrator(),
        migrate: async () => migrated({ attempts: 2, patchHash: "p2", workerSessionId: "s-2" }),
        gatekeep: kill.hang,
      },
      "",
      { carried: carriedFrom({ attempts: 1 }) },
    ).done;
    await kill.reached;
    expect(JSON.parse(readFileSync(n.path, "utf8"))).toMatchObject({ stage: "gates", attempts: 2 });

    const second = n.run(merging, "p2", { carried: carriedFrom({ attempts: 1 }) });
    expect(await second.done).toMatchObject({ state: "merged", attempts: 2 });
    expect(second.calls).toEqual(["gatekeep"]);
    expect(dataOf(second.events, "resumed_from_checkpoint")).toMatchObject({ stage: "gates" });
  });

  it("a carried module killed in the Migrator's second attempt goes on there, no codemod again", async () => {
    const n = night("carried migrate");
    const kill = killedIn();
    const carried = carriedFrom({ attempts: 1, workerSessionId: "s-1", patchSource: "worker" });
    void n.run({ codemod: async () => needsMigrator(), migrate: kill.hang }, "", { carried }).done;
    await kill.reached;
    expect(JSON.parse(readFileSync(n.path, "utf8"))).toMatchObject({
      stage: "migrate",
      // A new night counts from 0, not from the carried 1.
      attempts: 0,
    });

    const resets: number[] = [];
    const second = n.run(
      { ...merging, migrate: async () => migrated({ attempts: 2, patchHash: "p2" }) },
      "patch-1",
      { carried },
      { resetToBase: async () => resets.push(1) },
    );
    expect(await second.done).toMatchObject({ state: "merged", attempts: 2 });
    expect(second.calls).toEqual(["migrate", "gatekeep"]);
    expect(resets).toEqual([]);
    expect(dataOf(second.events, "resumed_from_checkpoint")).toMatchObject({
      stage: "migrate",
      attempt: 1,
    });
  });

  it("a carried module with an approval decision ignores the checkpoint and its worktree", async () => {
    const n = night("carried approval");
    await killedAtGates(n);
    const resets: number[] = [];
    const second = n.run(
      {
        ...merging,
        approvals: { state: async () => "pending", request: async () => undefined },
      },
      "p3",
      {
        carried: carriedFrom({
          awaiting: "approval",
          verdict: { ok: true, checks: [] },
          patchHash: "p3",
          reason: "approval: needed",
        }),
      },
      { resetToBase: async () => resets.push(1) },
    );
    expect(await second.done).toMatchObject({ awaiting: "approval" });
    expect(second.calls).toEqual([]);
    expect(resets).toEqual([]);
    expect(kinds(second.events)).not.toContain("resumed_from_checkpoint");
    expect(kinds(second.events)).not.toContain("checkpoint_not_used");
  });

  it("a damaged checkpoint with a dirty worktree starts clean at the base commit", async () => {
    const n = night("damaged dirty");
    await killedAtGates(n);
    writeFileSync(n.path, "{ half");
    // The worktree still holds the edits of Tirion's attempt: the codemod's patch would carry them.
    let dirty = true;
    const order: string[] = [];
    const patches: { source: string | undefined }[] = [];
    const second = n.run(
      {
        codemod: async () => {
          order.push("codemod");
          return codemodResult({ patchHash: dirty ? "codemod+old-edits" : "codemod-only" });
        },
        gatekeep: async (i) => {
          patches.push({ source: i.patchSource });
          return { ...mergedReport(), patchHash: i.patchHash };
        },
      },
      "p3",
      { carried: carriedFrom({ attempts: 1, workerSessionId: "s-1", patchSource: "worker" }) },
      {
        resetToBase: async () => {
          order.push("reset");
          dirty = false;
          return 4;
        },
      },
    );
    expect(await second.done).toMatchObject({ state: "merged" });
    expect(order).toEqual(["reset", "codemod"]);
    expect(String(dataOf(second.events, "checkpoint_not_used")?.reason)).toContain("damaged");
    expect(dataOf(second.events, "worktree_started_clean")).toEqual({ removed: 4 });
    expect(second.calls).toEqual(["characterize", "codemod", "gatekeep"]);
    // Reset and shown clean: the patch is the codemod's alone.
    expect(patches).toEqual([{ source: "codemod" }]);
  });

  it("a reset that finds nothing says nothing, and a failed reset parks the module", async () => {
    const n = night("reset quiet");
    const quiet = n.run(merging, "", {}, { resetToBase: async () => 0 });
    expect(await quiet.done).toMatchObject({ state: "merged" });
    expect(kinds(quiet.events)).not.toContain("worktree_started_clean");

    const failed = n.run(
      merging,
      "",
      {},
      {
        resetToBase: async () => {
          throw new Error("index.lock exists");
        },
      },
    );
    expect(await failed.done).toMatchObject({ state: "parked", machineFault: true });
    expect(failed.calls).toEqual([]);
    expect(dataOf(failed.events, "worktree_reset_failed")).toEqual({
      reason: "index.lock exists",
    });
  });

  it.each([
    ["a carried module a Migrator worked on", { carried: carriedFrom({ attempts: 1 }) }, false],
    ["a module whose checkpoint was not used", {}, true],
  ] as const)(
    "never calls a patch the codemod's without a reset: %s",
    async (_n, input, damaged) => {
      const n = night(`unproven ${_n}`);
      if (damaged) {
        mkdirSync(dirname(n.path), { recursive: true });
        writeFileSync(n.path, "{ half");
      }
      const sources: string[] = [];
      const run = n.run(
        {
          codemod: async () => codemodResult(),
          gatekeep: async (i) => {
            sources.push(i.patchSource);
            return mergedReport();
          },
        },
        "",
        input,
      );
      await run.done;
      expect(sources).toEqual(["worker"]);
      expect(kinds(run.events)).toContain("patch_source_unproven");
    },
  );

  it("ended without a crash leaves no file, and a kept outcome keeps it", async () => {
    const n = night("plain");
    const first = n.run(merging, "");
    expect(await first.done).toMatchObject({ state: "merged" });
    expect(kinds(first.events)).toEqual(expect.arrayContaining(["checkpoint_written"]));
    expect(existsSync(n.path)).toBe(false);

    const { deps } = fakeDeps({
      characterize: async () => ({ ...captured, manifest: fakeManifest() }),
      codemod: async () => needsMigrator(),
      migrate: async () => ({ ...migrated(), state: "parked", reason: "x", machineFault: true }),
      checkpoint: {
        path: n.path,
        presentPatchHash: async () => "",
        keep: (o) => o.machineFault === true,
      },
    });
    expect(await runModule(moduleInput("o/a", "m"), deps)).toMatchObject({ state: "parked" });
    expect((await readCheckpoint(n.path)).state).toBe("found");
  });
});

describe("the checkpoint file", () => {
  it("reads none, damaged and found", async () => {
    const dir = scratchDir("checkpoint file");
    const path = join(dir, "c.json");
    expect(await readCheckpoint(path)).toEqual({ state: "none" });
    writeFileSync(path, "[]");
    expect(await readCheckpoint(path)).toMatchObject({ state: "damaged" });
    writeFileSync(path, JSON.stringify({ version: 1, epoch: "e" }));
    expect(await readCheckpoint(path)).toMatchObject({
      state: "damaged",
      reason: "the file has no repo",
    });
    const n = night("file");
    await killedAtGates(n);
    const saved = JSON.parse(readFileSync(n.path, "utf8")) as ModuleCheckpoint;
    writeFileSync(path, JSON.stringify({ ...saved, manifestHash: "x" }));
    expect(await readCheckpoint(path)).toMatchObject({
      reason: "the manifest does not hash to the recorded hash",
    });
    writeFileSync(path, JSON.stringify({ ...saved, stage: "codemod" }));
    expect(await readCheckpoint(path)).toMatchObject({ reason: "the file has no stage" });
    writeFileSync(path, JSON.stringify({ ...saved, round: -1 }));
    expect(await readCheckpoint(path)).toMatchObject({ reason: "the file has no round" });
    writeFileSync(path, JSON.stringify({ ...saved, evidence: {} }));
    expect(await readCheckpoint(path)).toMatchObject({ reason: "the file has no evidence" });
    writeFileSync(path, JSON.stringify({ ...saved, pullRequest: "7" }));
    expect(await readCheckpoint(path)).toMatchObject({ reason: "the pull request is damaged" });
  });

  it("hashes the worktree by the codemod's rule", async () => {
    const dir = scratchDir("checkpoint tree");
    const base = "a".repeat(40);
    expect(await worktreePatchHash(dir, base, async () => "")).toBe(EMPTY_PATCH_HASH);
    writeFileSync(join(dir, "A.java"), "class A {}");
    const changed = await worktreePatchHash(dir, base, async (_cwd, args) =>
      args[0] === "diff" ? "A.java\0" : "",
    );
    expect(changed).not.toBe(EMPTY_PATCH_HASH);
  });
});
