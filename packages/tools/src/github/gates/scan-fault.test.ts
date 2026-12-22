import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CheckRun } from "../client.js";
import { hostOf, scanDownloadFault } from "./scan-fault.js";
import { newestScanRun, SonarGate } from "./sonar.js";

const LOG_429 = readFileSync(
  join(import.meta.dirname, "../fixtures/scan-download-429.log"),
  "utf8",
);
const HEAD = "da4f9b83ca480c58dca2a9d865591f8a05326b09";
const T = "2026-12-22T15:31:19.1195761Z ";

describe("scanDownloadFault", () => {
  it("finds Maven Central's 429 in the log of 22 December", () => {
    expect(scanDownloadFault(LOG_429)).toEqual({ host: "repo.maven.apache.org", status: "429" });
  });

  it("finds a 5xx answer", () => {
    const log = `${T}[ERROR] Could not transfer artifact a:b:pom:1 from/to central (https://repo1.example.org/m2): status code: 503, reason phrase: Service Unavailable`;
    expect(scanDownloadFault(log)).toEqual({ host: "repo1.example.org", status: "503" });
  });

  it("blames the patch for an artifact that does not exist", () => {
    const log = [
      `${T}[ERROR] Failed to execute goal on project app: Could not resolve dependencies: Could not find artifact org.acme:lib:jar:9.9 in central (https://repo.maven.apache.org/maven2/)`,
    ].join("\n");
    expect(scanDownloadFault(log)).toBeUndefined();
  });

  it("does not take a 404 transfer for a service fault", () => {
    const log = `${T}[ERROR] Could not transfer artifact a:b:pom:1 from/to central (https://repo.maven.apache.org/maven2/): status code: 404`;
    expect(scanDownloadFault(log)).toBeUndefined();
  });

  it("blames the patch for a PMD violation", () => {
    const log = `${T}[INFO] PMD Failure: com.acme.Foo:12 Rule:UnusedLocalVariable Priority:3 Avoid unused local variables.`;
    expect(scanDownloadFault(log)).toBeUndefined();
  });

  it("blames the patch when a mixed log also shows a rule violation or a test failure", () => {
    const pmd = `${LOG_429}\n${T}[INFO] PMD Failure: com.acme.Foo:12 Rule:UnusedLocalVariable`;
    expect(scanDownloadFault(pmd)).toBeUndefined();
    const tests = `${T}[ERROR] Tests run: 4, Failures: 1, Errors: 0, Skipped: 0\n${LOG_429}`;
    expect(scanDownloadFault(tests)).toBeUndefined();
    const compile = `${T}[ERROR] COMPILATION ERROR :\n${LOG_429}`;
    expect(scanDownloadFault(compile)).toBeUndefined();
  });

  it("does not blame passing tests", () => {
    const log = `${T}[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0\n${LOG_429}`;
    expect(scanDownloadFault(log)).toEqual({ host: "repo.maven.apache.org", status: "429" });
  });

  it("finds connection faults and the runner's own loss", () => {
    expect(
      scanDownloadFault(`${T}[ERROR] Connection reset by peer (https://plugins.gradle.org/m2)`),
    ).toEqual({ host: "plugins.gradle.org", status: "connection_reset" });
    expect(scanDownloadFault(`${T}java.net.UnknownHostException: repo`)).toEqual({
      host: "unknown",
      status: "unknown_host",
    });
    expect(scanDownloadFault(`${T}##[error]The runner has received a shutdown signal.`)).toEqual({
      host: "github-runner",
      status: "runner_lost",
    });
    expect(
      scanDownloadFault(
        `${T}[ERROR] Connect timed out\n${T}[ERROR] Connection refused (https://sonarcloud.io/api)`,
      ),
    ).toEqual({ host: "sonarcloud.io", status: "connection_refused" });
  });

  it("finds nothing in a log without a fault", () => {
    expect(scanDownloadFault(`${T}[ERROR] something else\n\n`)).toBeUndefined();
    expect(hostOf("no address")).toBeUndefined();
    expect(hostOf("at https:// nothing")).toBeUndefined();
  });
});

const run = (over: Partial<CheckRun> = {}): CheckRun => ({
  id: 1,
  url: "",
  name: "scan",
  appSlug: "github-actions",
  headSha: HEAD,
  status: "completed",
  conclusion: "failure",
  startedAt: "2026-12-22T15:30:00Z",
  completedAt: null,
  ...over,
});

function gate(runs: () => CheckRun[], logs: Record<number, string>) {
  return new SonarGate({
    token: "t",
    projectKey: "p",
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ pullRequests: [] }) }),
    scan: {
      jobNames: ["scan"],
      checkRuns: async () => runs(),
      jobLog: async (id) => logs[id] ?? "",
    },
  });
}

const noSleep = { sleep: async () => {}, initialDelayMs: 1, timeoutMs: 5 };

describe("SonarGate with a download fault", () => {
  it("ends the wait as scan_download_failed with the failed run", async () => {
    const events: string[] = [];
    const result = await gate(() => [run()], { 1: LOG_429 }).waitFor(1, HEAD, noSleep, (k) =>
      events.push(k),
    );
    expect(result).toMatchObject({
      status: "failed",
      reason: "scan_download_failed",
      download: {
        host: "repo.maven.apache.org",
        status: "429",
        run: { id: 1, startedAt: "2026-12-22T15:30:00Z" },
      },
    });
    expect(events).toContain("sonar.scan_download_fault");
  });

  it("ignores the old failed run once the scan was started again", async () => {
    const result = await gate(() => [run()], { 1: LOG_429 }).waitFor(
      1,
      HEAD,
      noSleep,
      () => undefined,
      { id: 1, startedAt: "2026-12-22T15:30:00Z" },
    );
    expect(result).toMatchObject({ status: "parked", reason: "sonar_timeout" });
  });

  it("reads the newest scan run after a restart", async () => {
    const runs = [run(), run({ id: 2, startedAt: "2026-12-22T15:40:00Z", conclusion: "failure" })];
    const pmd = `${T}[INFO] PMD Failure: com.acme.Foo:12 Rule:UnusedLocalVariable`;
    const result = await gate(() => runs, { 1: LOG_429, 2: pmd }).waitFor(
      1,
      HEAD,
      noSleep,
      () => undefined,
      { id: 1, startedAt: "2026-12-22T15:30:00Z" },
    );
    expect(result).toMatchObject({ status: "failed", reason: "scan_failed" });
    expect(
      newestScanRun(runs, ["scan"], HEAD, { id: 2, startedAt: "2026-12-22T15:40:00Z" }),
    ).toBeUndefined();
    expect(newestScanRun(runs, ["scan"], HEAD)?.id).toBe(2);
  });
});
