import { existsSync } from "node:fs";
import { join } from "node:path";
import { InMemoryOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { compareCodeUnits, durablePaths, EffectClaims, readEvents } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import {
  compensateMerge,
  type MergeInput,
  MergeRefusedError,
  runMergeSaga,
  type SagaContext,
  type SagaOptions,
} from "./saga.js";
import { FilePrRemote } from "./test-support/pr-remote.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

const input: MergeInput = {
  repo: "fixture/repo",
  module: "mod-a",
  patchHash: "p0",
  prNumber: 7,
  headSha: "h1",
  baseBranch: "main",
};
const fast: SagaOptions = { visibilityWindowMs: 120, pollIntervalMs: 20 };

function setup(prHead = "h1", state: "open" | "closed" = "open") {
  const dir = scratchDir("saga");
  const paths = durablePaths(join(dir, "state"));
  const claims = new EffectClaims(paths.claims);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  open.push(claims, ledger);
  const file = join(dir, "remote.json");
  FilePrRemote.seed(file, { number: 7, headSha: prHead, state });
  const ctx: SagaContext = {
    epoch: "e1",
    agent: "controller",
    runDir: join(dir, "run"),
    ledger,
    claims,
    journal: new InMemoryOmegaDurableTaskJournalStore(),
  };
  return { dir, file, ctx };
}

describe("runMergeSaga", () => {
  it("merges once and writes the receipt", async () => {
    const { dir, file, ctx } = setup();
    const out = await runMergeSaga(ctx, input, new FilePrRemote(file), fast);
    expect(out).toEqual({ state: "merged", mergeCommit: "m1", source: "performed" });
    expect(FilePrRemote.read(file).merges).toBe(1);
    expect(existsSync(join(dir, "run", "merge-receipts"))).toBe(true);
  });

  it("answers a second run from the journal without another merge", async () => {
    const { file, ctx } = setup();
    const remote = new FilePrRemote(file);
    await runMergeSaga(ctx, input, remote, fast);
    const again = await runMergeSaga(ctx, input, remote, fast);
    expect(again).toMatchObject({ state: "merged", mergeCommit: "m1" });
    expect(FilePrRemote.read(file).merges).toBe(1);
  });

  it("ends as reconciled when the merge succeeded but the response was lost", async () => {
    const { file, ctx } = setup();
    await expect(
      runMergeSaga(ctx, input, new FilePrRemote(file, { loseMergeResponse: true }), fast),
    ).rejects.toThrow(/merge/);
    const out = await runMergeSaga(ctx, input, new FilePrRemote(file), fast);
    expect(out).toEqual({ state: "merged", mergeCommit: "m1", source: "reconciled" });
    const state = FilePrRemote.read(file);
    expect(state.merges).toBe(1);
    expect(state.reverts).toEqual([]);
  });

  it("parks with head_moved and does not merge", async () => {
    const { file, ctx } = setup("h2");
    const out = await runMergeSaga(ctx, input, new FilePrRemote(file), fast);
    expect(out).toEqual({ state: "parked", reason: "head_moved" });
    expect(FilePrRemote.read(file).merges).toBe(0);
  });

  it("parks with merged_with_other_head when the merged head is not the checked one", async () => {
    const { file, ctx } = setup();
    FilePrRemote.update(file, 7, { state: "merged", headSha: "h2", mergeCommit: "mx" });
    const out = await runMergeSaga(ctx, input, new FilePrRemote(file), fast);
    expect(out).toEqual({ state: "parked", reason: "merged_with_other_head" });
    expect(FilePrRemote.read(file).merges).toBe(0);
    expect(FilePrRemote.read(file).reverts).toEqual([]);
  });

  it("parks with closed_externally and does not merge", async () => {
    const { file, ctx } = setup("h1", "closed");
    const out = await runMergeSaga(ctx, input, new FilePrRemote(file), fast);
    expect(out).toEqual({ state: "parked", reason: "closed_externally" });
    expect(FilePrRemote.read(file).merges).toBe(0);
    const kinds = readEvents(ctx.runDir).map((e) => e.kind);
    expect(kinds).toContain("saga.merge");
    expect(kinds).toContain("saga.verify");
    expect(kinds).toContain("saga.receipt");
    const skipped = readEvents(ctx.runDir).filter((e) => e.data?.skipped === true);
    expect(skipped.map((e) => e.kind).sort(compareCodeUnits)).toEqual([
      "saga.merge",
      "saga.receipt",
      "saga.verify",
    ]);
  });

  it("opens the revert against the saga's base branch", async () => {
    const { file, ctx } = setup();
    const release = { ...input, baseBranch: "release/x" };
    await runMergeSaga(ctx, release, new FilePrRemote(file, { neverOnBase: true }), fast);
    expect(FilePrRemote.read(file).reverts[0]?.base).toBe("release/x");
  });

  it("parks with the remote's reason when the merge is refused", async () => {
    const { file, ctx } = setup();
    class Refusing extends FilePrRemote {
      override merge(): never {
        throw new MergeRefusedError("merge_refused_405", "not mergeable");
      }
    }
    const out = await runMergeSaga(ctx, input, new Refusing(file), fast);
    expect(out).toEqual({ state: "parked", reason: "merge_refused_405" });
    const failed = readEvents(ctx.runDir).find((e) => e.kind === "saga.merge");
    expect(failed?.data?.failed).toBe("not mergeable");
    expect(failed?.data?.transient).toBe("merge_refused_405");
  });

  it("opens one revert when the merge never shows on the base branch, also when run twice", async () => {
    const { file, ctx } = setup();
    const remote = new FilePrRemote(file, { neverOnBase: true });
    const first = await runMergeSaga(ctx, input, remote, fast);
    expect(first).toMatchObject({ state: "parked", reason: "not_on_base" });
    const second = await runMergeSaga(ctx, input, remote, fast);
    expect(second).toEqual(first);
    expect(FilePrRemote.read(file).reverts).toHaveLength(1);
  });

  it("opens one revert when compensation runs twice directly", async () => {
    const { file, ctx } = setup();
    const remote = new FilePrRemote(file);
    const a = await compensateMerge(ctx, input, "m1", remote, fast);
    const b = await compensateMerge(ctx, input, "m1", remote, fast);
    expect(b).toEqual(a);
    expect(FilePrRemote.read(file).reverts).toHaveLength(1);
  });

  it("parks without a revert when verification errors", async () => {
    const { file, ctx } = setup();
    const out = await runMergeSaga(
      ctx,
      input,
      new FilePrRemote(file, { isOnBaseThrows: true }),
      fast,
    );
    expect(out).toMatchObject({ state: "parked" });
    expect(out.state === "parked" && out.reason).toMatch(/^verify_unavailable: ECONNRESET/);
    expect(FilePrRemote.read(file).reverts).toEqual([]);
    const failed = readEvents(ctx.runDir).find((e) => e.kind === "saga.verify");
    expect(String(failed?.data?.failed)).toMatch(/ECONNRESET/);
    // The next run, with the network back, verifies and finishes.
    const later = await runMergeSaga(ctx, input, new FilePrRemote(file), fast);
    expect(later).toMatchObject({ state: "merged" });
    expect(FilePrRemote.read(file).merges).toBe(1);
  });

  it("opens a revert when the receipt cannot be written", async () => {
    const { file, ctx } = setup();
    const out = await runMergeSaga(ctx, input, new FilePrRemote(file), {
      ...fast,
      writeReceipt: () => {
        throw new Error("disk full");
      },
    });
    expect(out).toMatchObject({ state: "parked", reason: "receipt_failed" });
    expect(FilePrRemote.read(file).reverts).toHaveLength(1);
  });
});
