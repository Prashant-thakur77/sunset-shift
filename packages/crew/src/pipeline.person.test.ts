import { join } from "node:path";
import { type CrewEvent, listApprovals, resolveApproval } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatekeeperInput } from "./agents/gatekeeper.js";
import type { MigratorModule } from "./agents/migrator.js";
import { checkpointFile } from "./checkpoint.js";
import {
  type ModuleInput,
  type ModuleOutcome,
  type PipelineDeps,
  runModule,
  storeApprovals,
} from "./pipeline.js";
import { fakeManifest } from "./test-support/characterizer.js";
import { captured, fakeDeps, migrated, moduleInput } from "./test-support/pipeline.js";

afterEach(() => vi.unstubAllEnvs());

const needsApproval = {
  autonomy: {
    approval: () => ({ needed: true as const, reason: "first_merge" as const }),
    recordPass: () => true,
    recordRefusal: () => undefined,
    recordMerge: () => undefined,
  },
};

const kinds = (events: CrewEvent[]): string[] => events.map((e) => e.kind);

/** One scratch night: the approval inbox, the module's checkpoint file and the patch the worktree holds. */
function setup() {
  const dir = scratchDir("person refusals");
  vi.stubEnv("SUNSET_HOME", dir);
  const store = join(dir, "approvals", "permissions.json");
  const approvals = storeApprovals(store);
  const state = { present: "patch-1" };
  const migrateInputs: MigratorModule[] = [];
  const bodies: string[] = [];
  const run = async (
    over: Partial<PipelineDeps> = {},
    carried?: ModuleOutcome,
    extra: Partial<ModuleInput> = {},
  ) => {
    const made = fakeDeps({
      ...needsApproval,
      approvals,
      characterize: async () => ({ ...captured, manifest: fakeManifest() }),
      gatekeep: async (input: GatekeeperInput) => {
        bodies.push(input.body);
        return { ...(await fakeDeps().deps.gatekeep?.(input)), state: "ready" } as never;
      },
      checkpoint: {
        path: checkpointFile(dir, "o-a-m"),
        presentPatchHash: async () => state.present,
      },
      ...over,
    });
    const inner = made.deps.migrate;
    made.deps.migrate = async (i) => {
      migrateInputs.push(i);
      made.calls.push("migrate");
      return inner === undefined ? migrated() : inner(i);
    };
    const outcome = await runModule(
      moduleInput("o/a", "m", { ...(carried === undefined ? {} : { carried }), ...extra }),
      made.deps,
    );
    return { outcome, ...made };
  };
  const pendingIds = async (): Promise<string[]> =>
    (await listApprovals(store, { status: "pending" })).map((r) => r.id);
  const decide = async (approved: boolean, reason?: string): Promise<void> => {
    const [id] = await pendingIds();
    if (id === undefined) throw new Error("no pending approval");
    await resolveApproval(store, id, {
      approved,
      reviewerId: "person",
      ...(reason === undefined ? {} : { reason }),
    });
  };
  return { dir, store, approvals, state, migrateInputs, bodies, run, pendingIds, decide };
}

describe("runModule: a person's written refusal", () => {
  it("sends a refusal with a reason back to the Migrator the same night and asks again for the new patch", async () => {
    const t = setup();
    const first = await t.run();
    expect(first.outcome).toMatchObject({ state: "parked", awaiting: "approval" });
    await t.decide(false, "use the new API\nkeep the tests");

    const second = await t.run(
      { migrate: async () => migrated({ patchHash: "patch-2", attempts: 1 }) },
      first.outcome,
    );
    expect(second.calls).toEqual(["migrate"]);
    expect(t.bodies).toHaveLength(2);
    const sent = t.migrateInputs[0];
    expect(sent?.retryFrom).toMatchObject({ round: 1, patchHash: "patch-1" });
    expect(sent?.retryFrom?.evidence[0]?.evidence).toContain("use the new API\nkeep the tests");
    expect(sent?.personRefusals).toEqual(["use the new API\nkeep the tests"]);
    expect(kinds(second.events)).toContain("approval_denied_returned");
    expect(second.events.find((e) => e.kind === "approval_denied_returned")?.data).toMatchObject({
      round: 1,
    });
    expect(second.outcome).toMatchObject({
      state: "parked",
      awaiting: "approval",
      patchHash: "patch-2",
      personRounds: { epoch: "2026-09-22", count: 1 },
    });
    // A new patch, a new request: the one of patch-1 stays denied.
    expect(await t.pendingIds()).toHaveLength(1);
    expect(t.bodies.at(-1)).toContain(
      "A person refused an earlier patch of this module: use the new API keep the tests",
    );
  });

  it("ends a denial without a written reason, and one with a blank reason", async () => {
    for (const reason of [undefined, "   "]) {
      const t = setup();
      const first = await t.run();
      await t.decide(false, reason);
      const next = await t.run({}, first.outcome);
      expect(next.outcome).toMatchObject({ state: "refused", carryOver: false });
      expect(next.outcome.reason).toMatch(/^approval_denied/);
      expect(next.calls).toEqual([]);
      expect(kinds(next.events)).not.toContain("approval_denied_returned");
    }
  });

  it("ends at the third denial: two rounds per module and night", async () => {
    const t = setup();
    const first = await t.run();
    await t.decide(false, "one");
    const second = await t.run(
      { migrate: async () => migrated({ patchHash: "patch-2", attempts: 1 }) },
      first.outcome,
    );
    t.state.present = "patch-2";
    await t.decide(false, "two");
    const third = await t.run(
      { migrate: async () => migrated({ patchHash: "patch-3", attempts: 2 }) },
      second.outcome,
    );
    expect(third.outcome).toMatchObject({
      state: "parked",
      awaiting: "approval",
      patchHash: "patch-3",
      personRounds: { count: 2 },
    });
    expect(t.migrateInputs.at(-1)?.personRefusals).toEqual(["two", "one"]);
    t.state.present = "patch-3";
    await t.decide(false, "three");
    const end = await t.run({}, third.outcome);
    expect(end.outcome).toMatchObject({ state: "refused", carryOver: false });
    expect(end.outcome.reason).toMatch(/^approval_denied/);
    expect(end.calls).toEqual([]);
    expect(kinds(end.events).filter((k) => k === "approval_denied_returned")).toHaveLength(0);
    expect(kinds(end.events)).toContain("approval_denied_not_returned");
  });

  it("hands a clean codemod to the Migrator when people refused an earlier patch", async () => {
    const t = setup();
    const first = await t.run();
    await t.decide(false, "keep the public API");
    const night = await t.run(
      { migrate: async () => migrated({ patchHash: "patch-9" }) },
      undefined,
      { epoch: "2026-09-23" },
    );
    expect(night.calls).toContain("migrate");
    expect(night.events.find((e) => e.kind === "handed_to_migrator")?.data).toEqual({
      reason: "a person refused an earlier patch",
    });
    expect(t.migrateInputs[0]?.personRefusals).toEqual(["keep the public API"]);
    expect(first.outcome.state).toBe("parked");
    // Without a refusal a clean codemod does not reach the Migrator.
    const clean = setup();
    const plain = await clean.run();
    expect(plain.calls).not.toContain("migrate");
  });

  it("does not ask a person about the patch a person refused with a reason", async () => {
    const t = setup();
    await t.run();
    await t.decide(false, "do not touch the build file");
    // The Migrator hands in the same patch again and again.
    const night = await t.run(
      { migrate: async () => migrated({ patchHash: "patch-1", attempts: 1 }) },
      undefined,
      { epoch: "2026-09-23" },
    );
    expect(night.outcome).toMatchObject({
      state: "refused",
      reason: "the patch is the one a person refused",
    });
    expect(await t.pendingIds()).toEqual([]);
    expect(night.calls.filter((c) => c === "migrate")).toHaveLength(3);
    expect(kinds(night.events).filter((k) => k === "approval_denied_returned")).toHaveLength(2);
    expect(kinds(night.events)).not.toContain("approval_requested");
  });

  it("goes on in a round that began before a restart, without losing the count or running it twice", async () => {
    const t = setup();
    const first = await t.run();
    await t.decide(false, "use the new API");

    // The process dies inside the Migrator of the round.
    let reach: () => void = () => undefined;
    const reached = new Promise<void>((done) => {
      reach = done;
    });
    void t.run(
      {
        migrate: () => {
          reach();
          return new Promise<never>(() => undefined);
        },
      },
      first.outcome,
    );
    await reached;

    const again = await t.run(
      { migrate: async () => migrated({ patchHash: "patch-2", attempts: 1 }) },
      first.outcome,
    );
    // The same round again, not a second one, and not the first one lost.
    expect(t.migrateInputs.map((i) => i.retryFrom?.round)).toEqual([1, 1]);
    expect(again.outcome).toMatchObject({
      state: "parked",
      awaiting: "approval",
      patchHash: "patch-2",
      personRounds: { count: 1 },
    });
    expect(kinds(again.events)).not.toContain("approval_denied_returned");
    expect(await t.pendingIds()).toHaveLength(1);
  });

  it("finishes as before when the module's place cannot be restored", async () => {
    const t = setup();
    const first = await t.run();
    await t.decide(false, "use the new API");
    t.state.present = "something else";
    const next = await t.run({}, first.outcome);
    expect(next.outcome).toMatchObject({ state: "refused", carryOver: false });
    expect(next.calls).toEqual([]);
    expect(next.events.find((e) => e.kind === "approval_denied_not_returned")?.data).toMatchObject({
      reason: "no_checkpoint",
    });
  });

  it("works with a port that cannot read refusals", async () => {
    const t = setup();
    const { personRefusals: _unused, ...port } = t.approvals;
    const first = await t.run({ approvals: port });
    await t.decide(false, "use the new API");
    const next = await t.run({ approvals: port }, first.outcome);
    expect(next.outcome.state).toBe("refused");
    expect(next.calls).toEqual([]);
  });
});
