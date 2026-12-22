import { readEvents } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { testSagaContext } from "../test-support/saga-context.js";
import type { CheckRun } from "./client.js";
import { restartScan, ScanRestartRefused, type ScanRestartRemote } from "./scan-restart.js";

const HEAD = "da4f9b83ca480c58dca2a9d865591f8a05326b09";
const FAILED = { id: 1, startedAt: "2026-12-22T15:30:00Z" };

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

const scanRun = (id: number, startedAt: string): CheckRun => ({
  id,
  url: "",
  name: "scan",
  appSlug: "github-actions",
  headSha: HEAD,
  status: "queued",
  conclusion: null,
  startedAt,
  completedAt: null,
});

/** A pull request whose reopening starts a new scan run; `failAfter` throws after that write. */
function remote(state: "open" | "closed" = "open") {
  const pr = { state: state as "open" | "closed" | "merged", headSha: HEAD };
  const runs: CheckRun[] = [scanRun(1, FAILED.startedAt)];
  const writes: string[] = [];
  let failAfter: string | undefined;
  const r: ScanRestartRemote = {
    repo: "fork/repo",
    pullRequest: async () => ({ ...pr }),
    setPullRequestState: async (_n, next) => {
      writes.push(next);
      pr.state = next;
      if (next === "open") runs.push(scanRun(runs.length + 1, "2026-12-22T15:40:00Z"));
      if (failAfter === next) {
        failAfter = undefined;
        throw new Error(`killed after ${next}`);
      }
    },
    checkRuns: async () => [...runs],
  };
  return {
    r,
    pr,
    writes,
    failAfter: (w: string) => {
      failAfter = w;
    },
  };
}

function context() {
  const ctx = testSagaContext(scratchDir("scan-restart"));
  open.push(ctx);
  return ctx;
}

const spec = { key: "k1", prNumber: 7, headSha: HEAD, jobNames: ["scan"], failed: FAILED };
const fast = { traceWaitMs: 0, tracePollMs: 1, visibilityWindowMs: 20, pollIntervalMs: 5 };

describe("restartScan", () => {
  it("closes and reopens the pull request once and returns the new scan run", async () => {
    const ctx = context();
    const w = remote();
    const trace = await restartScan(ctx, w.r, spec, fast);
    expect(trace).toEqual({ checkRunId: 2, startedAt: "2026-12-22T15:40:00Z" });
    expect(w.writes).toEqual(["closed", "open"]);
    // Asked again (a restart of the crew), the ledger answers; nothing is written again.
    await restartScan(ctx, w.r, spec, fast);
    expect(w.writes).toEqual(["closed", "open"]);
    const kinds = readEvents(ctx.runDir).map((e) => e.kind);
    expect(kinds).toContain("scan_restart.closed");
    expect(kinds).toContain("scan_restart.reopened");
  });

  it("opens the pull request it closed before a crash between closing and opening", async () => {
    const ctx = context();
    const w = remote();
    w.failAfter("closed");
    await expect(restartScan(ctx, w.r, spec, fast)).rejects.toThrow("killed after closed");
    expect(w.pr.state).toBe("closed");
    const trace = await restartScan(ctx, w.r, spec, fast);
    expect(w.pr.state).toBe("open");
    expect(trace.checkRunId).toBe(2);
    expect(w.writes).toEqual(["closed", "open"]);
    expect(readEvents(ctx.runDir).map((e) => e.kind)).toContain(
      "scan_restart.reopened_after_crash",
    );
  });

  it("never reopens a pull request a person closed", async () => {
    const ctx = context();
    const w = remote("closed");
    await expect(restartScan(ctx, w.r, spec, fast)).rejects.toThrow(ScanRestartRefused);
    expect(w.writes).toEqual([]);
    expect(w.pr.state).toBe("closed");
    expect(readEvents(ctx.runDir).map((e) => e.kind)).toContain("scan_restart.closed_by_person");
  });

  it("fails when no new scan run shows after reopening", async () => {
    const ctx = context();
    const w = remote();
    const quiet: ScanRestartRemote = {
      ...w.r,
      checkRuns: async () => [scanRun(1, FAILED.startedAt)],
    };
    await expect(
      restartScan(ctx, quiet, spec, { ...fast, traceWaitMs: 2, sleep: async () => {} }),
    ).rejects.toThrow("no new scan check run");
    expect(readEvents(ctx.runDir).map((e) => e.kind)).toContain("scan_restart.no_new_scan");
  });
});
