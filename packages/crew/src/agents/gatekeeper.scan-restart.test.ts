import { DEFAULT_GATES, type Refusal, readEvents } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import {
  type GateResult,
  type ScanDownload,
  ScanRestartRefused,
  type ScanRestartSpec,
} from "@sunset-shift/tools";
import { afterEach, describe, expect, it } from "vitest";
import { testSagaContext } from "../../../tools/src/test-support/saga-context.js";
import {
  type GatekeeperDeps,
  type GatekeeperInput,
  gatekeep,
  SCAN_DOWNLOAD_FAILED,
  scanDownloadReason,
} from "./gatekeeper.js";

const HEAD = "da4f9b83ca480c58dca2a9d865591f8a05326b09";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

const input: GatekeeperInput = {
  repo: "fork/repo",
  module: "core",
  patchHash: "p1",
  branch: "mig",
  base: "main",
  title: "Migrate core",
  body: "Migration of core.",
  patchSource: "worker",
  workerSessionId: "s1",
  holdForApproval: true,
};

const download = (id: number): GateResult => ({
  status: "failed",
  reason: "scan_download_failed",
  detail: "scan job scan ended failure: repo.maven.apache.org answered 429",
  findings: ["[ERROR] Could not transfer artifact"],
  download: {
    host: "repo.maven.apache.org",
    status: "429",
    run: { id, startedAt: `2026-12-22T15:3${id}:00Z` },
  },
});

/** A gatekeeper whose SonarQube gate answers `answers` in turn. */
function world(answers: GateResult[], restart?: (spec: ScanRestartSpec) => Promise<void>) {
  const ctx = testSagaContext(scratchDir("gatekeeper-scan"));
  open.push(ctx);
  const sonarCalls: Array<number | undefined> = [];
  const restarts: ScanRestartSpec[] = [];
  const refusals: Refusal[][] = [];
  const heads = { now: HEAD };
  const pauses: number[] = [];
  const deps: GatekeeperDeps = {
    ctx,
    gates: DEFAULT_GATES,
    github: {
      openPullRequest: async () => ({ number: 7, headSha: HEAD }),
      comment: async () => ({ id: 1 }),
      markBody: async () => ({ changed: false }),
      lastEditedAt: async () => null,
      pullRequest: async () => ({ headSha: heads.now }),
      restartScan: async (_ctx, spec) => {
        restarts.push(spec);
        await restart?.(spec);
        return { checkRunId: spec.failed.id + 1, startedAt: "2026-12-22T15:50:00Z" };
      },
    },
    sonar: async (_n, _sha, _emit, _nb, _signal, after) => {
      sonarCalls.push(after?.id);
      return answers.shift() ?? { status: "passed", detail: "gate OK" };
    },
    gitar: async () => ({ status: "passed", detail: "approved" }),
    challenge: async () => ({ ok: true, checks: [] }),
    releaseGate: async () => ({ consolidated: true, stage: "consolidated" }),
    merge: async () => ({ state: "parked", reason: "not used" }),
    reattempt: async (_m, evidence) => {
      refusals.push([...evidence]);
    },
    scanRestartPausesMs: [0, 0],
    sleep: async (ms) => {
      pauses.push(ms);
    },
    headWatchMs: 1_000_000,
  };
  const kinds = () => readEvents(ctx.runDir).map((e) => e.kind);
  return { deps, ctx, sonarCalls, restarts, refusals, heads, pauses, kinds };
}

describe("gatekeep: a scan that failed on a download", () => {
  it("starts the scan again and goes on when the second scan passes", async () => {
    const w = world([download(1)]);
    const report = await gatekeep(w.deps, input);
    expect(report.state).toBe("ready");
    expect(w.restarts).toHaveLength(1);
    expect(w.restarts[0]).toMatchObject({ prNumber: 7, headSha: HEAD, failed: { id: 1 } });
    // The second wait ignores the old failed run.
    expect(w.sonarCalls).toEqual([undefined, 1]);
    expect(w.refusals).toEqual([]);
    expect(w.kinds()).toEqual(
      expect.arrayContaining(["gatekeeper.scan_download_failed", "gatekeeper.scan_started_again"]),
    );
  });

  it("hands a rule violation of the second scan back like today", async () => {
    const w = world([
      download(1),
      {
        status: "failed",
        reason: "scan_failed",
        detail: "scan job scan ended failure",
        findings: ["PMD Failure: Foo:12 Rule:UnusedLocalVariable"],
      },
    ]);
    const report = await gatekeep(w.deps, input);
    expect(report.state).toBe("refused");
    expect(w.refusals[0]).toEqual([
      { reason: "sonar_gate_failed", evidence: "PMD Failure: Foo:12 Rule:UnusedLocalVariable" },
    ]);
  });

  it("parks as a machine fault after two restarts and uses no attempt", async () => {
    const w = world([download(1), download(2), download(3)]);
    delete w.deps.scanRestartPausesMs;
    const report = await gatekeep(w.deps, input);
    expect(report).toMatchObject({ state: "parked", machineFault: true });
    const reason = report.state === "parked" ? report.reason : "";
    expect(reason.startsWith(`${SCAN_DOWNLOAD_FAILED}:`)).toBe(true);
    expect(reason).toContain("repo.maven.apache.org answered 429");
    expect(w.restarts).toHaveLength(2);
    expect(w.pauses.filter((ms) => ms !== 1_000_000)).toEqual([120_000, 300_000]);
    expect(w.refusals).toEqual([]);
    expect(w.kinds()).toContain("gatekeeper.scan_download_parked");
  });

  it("parks without closing a pull request a person closed", async () => {
    const w = world([download(1)], async () => {
      throw new ScanRestartRefused("pull request #7 is closed and the crew did not close it");
    });
    const report = await gatekeep(w.deps, input);
    expect(report.state).toBe("parked");
    expect(report.state === "parked" ? report.reason : "").toContain("scan_restart_failed:");
    expect(w.refusals).toEqual([]);
  });

  it("checks the new head when the head moved during the restart", async () => {
    const w = world([download(1)], async () => {
      w.heads.now = "b".repeat(40);
    });
    const report = await gatekeep(w.deps, input);
    expect(w.kinds()).toContain("gatekeeper.head_changed");
    expect(report.state).toBe("ready");
    expect(report.headSha).toBe("b".repeat(40));
  });

  it("names the host, the status and the tries in the park reason", () => {
    const d: ScanDownload = { host: "h", status: "503", run: { id: 1, startedAt: null } };
    expect(scanDownloadReason(d, HEAD, 1)).toBe(
      `scan_download_failed: h answered 503 to the scan job of ${HEAD}, also after 1 restart of the scan`,
    );
  });
});
