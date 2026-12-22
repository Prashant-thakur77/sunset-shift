/**
 * Starts a pull request's scan job again by closing and reopening the pull request (task 107): the
 * crew's token may not re-run jobs. One `effect()`, whose trace is a scan check run of the head that
 * is newer than the failed one. A crash between closing and opening is mended by `reconcile`: a
 * closed, unmerged pull request is opened again, but only when this crew's own journal record says
 * it closed it. One a person closed stays closed.
 */
import { join } from "node:path";
import {
  appendEvent,
  appendJsonLine,
  type CrewContext,
  effect,
  type JsonObject,
  readJsonLines,
} from "@sunset-shift/core";
import type { CheckRun, PullRequest } from "./client.js";
import { newestScanRun, type ScanRunRef } from "./gates/sonar.js";

/** The reads and the one write a restart needs; the write is only called inside `effect()`. */
export interface ScanRestartRemote {
  repo: string;
  pullRequest(n: number): Promise<Pick<PullRequest, "state" | "headSha">>;
  setPullRequestState(n: number, state: "open" | "closed"): Promise<void>;
  checkRuns(sha: string): Promise<CheckRun[]>;
}

export interface ScanRestartSpec {
  /** The effect key: one per failed scan run, so a crash finishes the same restart. */
  key: string;
  prNumber: number;
  headSha: string;
  /** Check run names of the scan job. */
  jobNames: readonly string[];
  /** The failed scan run: the trace is a scan run newer than it. */
  failed: ScanRunRef;
}

export interface ScanRestartOptions {
  /** How long to wait after reopening for the new scan run. Default 60000 (GitHub took 15 s). */
  traceWaitMs?: number;
  /** Pause between looks for the new scan run. Default 5000. */
  tracePollMs?: number;
  /** After an interrupted restart, how long `reconcile` looks for the trace. Default 30000. */
  visibilityWindowMs?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** The trace of a restart: the new scan check run. */
export type ScanRestartTrace = { checkRunId: number; startedAt: string } & JsonObject;

/** A pull request this crew did not close is closed or merged: it is never reopened. */
export class ScanRestartRefused extends Error {}

/** The journal of pull requests the crew closed to start a scan again, in the run directory. */
export function scanRestartJournal(runDir: string): string {
  return join(runDir, "scan-restarts.jsonl");
}

interface JournalRecord {
  key: string;
  prNumber: number;
  headSha: string;
  step: string;
}

function closedByCrew(runDir: string, key: string, prNumber: number): boolean {
  return readJsonLines<JournalRecord>(scanRestartJournal(runDir)).some(
    (r) => r.key === key && r.prNumber === prNumber && r.step === "closing",
  );
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function restartScan(
  ctx: CrewContext,
  remote: ScanRestartRemote,
  spec: ScanRestartSpec,
  options: ScanRestartOptions = {},
): Promise<ScanRestartTrace> {
  const emit = (kind: string, data: JsonObject) =>
    appendEvent(ctx.runDir, {
      ts: new Date().toISOString(),
      epoch: ctx.epoch,
      agent: ctx.agent,
      kind,
      repo: remote.repo,
      data: { prNumber: spec.prNumber, headSha: spec.headSha, ...data },
    });
  const sleep = options.sleep ?? defaultSleep;
  const trace = async (): Promise<ScanRestartTrace | undefined> => {
    const run = newestScanRun(
      await remote.checkRuns(spec.headSha),
      spec.jobNames,
      spec.headSha,
      spec.failed,
    );
    return run === undefined ? undefined : { checkRunId: run.id, startedAt: run.startedAt ?? "" };
  };
  const { result } = await effect<ScanRestartTrace>(ctx, {
    key: spec.key,
    action: "restart_scan",
    visibilityWindowMs: options.visibilityWindowMs ?? 30_000,
    ...(options.pollIntervalMs === undefined ? {} : { pollIntervalMs: options.pollIntervalMs }),
    reconcile: async () => {
      const pr = await remote.pullRequest(spec.prNumber);
      if (pr.state === "closed" && closedByCrew(ctx.runDir, spec.key, spec.prNumber)) {
        // A crash between closing and opening: the crew's own closed pull request is opened.
        await remote.setPullRequestState(spec.prNumber, "open");
        emit("scan_restart.reopened_after_crash", {});
      }
      return trace();
    },
    act: async () => {
      const pr = await remote.pullRequest(spec.prNumber);
      if (pr.state !== "open") {
        emit("scan_restart.closed_by_person", { state: pr.state });
        throw new ScanRestartRefused(
          `pull request #${spec.prNumber} is ${pr.state} and the crew did not close it; it is not reopened`,
        );
      }
      // The journal record comes first: a crash after closing finds it and opens the pull request.
      appendJsonLine(scanRestartJournal(ctx.runDir), {
        ts: new Date().toISOString(),
        key: spec.key,
        prNumber: spec.prNumber,
        headSha: spec.headSha,
        step: "closing",
      });
      await remote.setPullRequestState(spec.prNumber, "closed");
      emit("scan_restart.closed", {});
      await remote.setPullRequestState(spec.prNumber, "open");
      emit("scan_restart.reopened", {});
      const waitMs = options.traceWaitMs ?? 60_000;
      const pause = options.tracePollMs ?? 5_000;
      for (let waited = 0; ; waited += pause) {
        const found = await trace();
        if (found !== undefined) return found;
        if (waited >= waitMs) break;
        await sleep(pause);
      }
      emit("scan_restart.no_new_scan", { waitedMs: waitMs });
      throw new Error(
        `no new scan check run for ${spec.headSha} within ${waitMs} ms after reopening #${spec.prNumber}`,
      );
    },
  });
  return result;
}
