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
const S = "2026-12-22T15:27:31.0000000Z ";

/** The scan log of 22 December in which SonarQube Cloud answered `code`. */
function sonarLog(code: string): string {
  return [
    `${S}[ERROR] Error during SonarScanner Engine execution`,
    `${S}org.springframework.beans.factory.BeanCreationException: Error creating bean with name 'jdk.internal.loader.ClassLoaders$AppClassLoader@66238be2-org.sonar.scanner.bootstrap.ScannerPluginRepository': Fail to load the list of plugins installed on the server: HTTP code ${code}`,
    `${S}[INFO] BUILD FAILURE`,
    `${S}[ERROR] Failed to execute goal org.sonarsource.scanner.maven:sonar-maven-plugin:5.9.0.7382:sonar (default-cli) on project kotlin-aspectj-example: The scanner analysis has failed! See the logs for more details. -> [Help 1]`,
  ].join("\n");
}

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

  it("blames the patch when a mixed log also shows a rule violation or a compiler error", () => {
    const pmd = `${LOG_429}\n${T}[INFO] PMD Failure: com.acme.Foo:12 Rule:UnusedLocalVariable`;
    expect(scanDownloadFault(pmd)).toBeUndefined();
    const compile = `${T}[ERROR] COMPILATION ERROR :\n${LOG_429}`;
    expect(scanDownloadFault(compile)).toBeUndefined();
  });

  it("still finds a 429 download fault after a failed test: tests never end the scan job", () => {
    const tests = [
      `${T}[ERROR] Tests run: 4, Failures: 1, Errors: 0, Skipped: 0`,
      `${T}[ERROR] There are test failures.`,
      `${T}[ERROR] Tests in error:`,
      LOG_429,
    ].join("\n");
    expect(scanDownloadFault(tests)).toEqual({ host: "repo.maven.apache.org", status: "429" });
  });

  it("finds SonarQube Cloud's 502 in the log of 22 December", () => {
    expect(scanDownloadFault(sonarLog("502"))).toEqual({ host: "sonarcloud.io", status: "502" });
    expect(scanDownloadFault(sonarLog("429"))).toEqual({ host: "sonarcloud.io", status: "429" });
  });

  it("does not take the scanner's 401, 403 or 404 for a service fault", () => {
    for (const code of ["401", "403", "404"])
      expect(scanDownloadFault(sonarLog(code))).toBeUndefined();
  });

  it("ignores a test's network errors when the scan failed for another reason", () => {
    const log = [
      `${T}[ERROR] testFetch(com.acme.ClientTest)  Time elapsed: 0.1 s  <<< ERROR!`,
      `${T}java.net.ConnectException: Connection refused`,
      `${T}[ERROR] Server answered HTTP code 503 Too Many Requests`,
      `${T}[ERROR] Tests run: 4, Failures: 0, Errors: 1, Skipped: 0`,
      `${T}[ERROR] Failed to execute goal org.sonarsource.scanner.maven:sonar-maven-plugin:5.9.0.7382:sonar (default-cli) on project app: Quality profile not found -> [Help 1]`,
    ].join("\n");
    expect(scanDownloadFault(log)).toBeUndefined();
  });

  it("blames the patch for a 429 next to a compiler error", () => {
    const log = `${LOG_429}\n${T}[ERROR] /home/runner/work/app/src/main/java/Foo.java:[12,5] cannot find symbol`;
    expect(scanDownloadFault(log)).toBeUndefined();
  });

  it("does not blame passing tests", () => {
    const log = `${T}[INFO] Tests run: 4, Failures: 0, Errors: 0, Skipped: 0\n${LOG_429}`;
    expect(scanDownloadFault(log)).toEqual({ host: "repo.maven.apache.org", status: "429" });
  });

  it("finds connection faults and the runner's own loss", () => {
    expect(
      scanDownloadFault(
        `${T}[ERROR] Failed to download plugin: Connection reset by peer (https://plugins.gradle.org/m2)`,
      ),
    ).toEqual({ host: "plugins.gradle.org", status: "connection_reset" });
    expect(
      scanDownloadFault(
        `${T}[ERROR] Could not transfer metadata a:b/maven-metadata.xml: java.net.UnknownHostException: repo`,
      ),
    ).toEqual({ host: "unknown", status: "unknown_host" });
    expect(
      scanDownloadFault(`${T}[ERROR] Error during SonarScanner Engine execution: Read timed out`),
    ).toEqual({ host: "sonarcloud.io", status: "read_timed_out" });
    expect(scanDownloadFault(`${T}java.net.UnknownHostException: repo`)).toBeUndefined();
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

  it("reads a newer run by id when the restarted run had no start time", () => {
    const runs = [
      run({ id: 1, startedAt: null }),
      run({ id: 2, startedAt: "2026-12-22T15:40:00Z" }),
      run({ id: 3, startedAt: null, status: "queued", conclusion: null }),
    ];
    expect(newestScanRun(runs, ["scan"], HEAD, { id: 1, startedAt: null })?.id).toBe(3);
    expect(newestScanRun(runs.slice(0, 2), ["scan"], HEAD, { id: 1, startedAt: null })?.id).toBe(2);
    expect(newestScanRun(runs.slice(0, 1), ["scan"], HEAD, { id: 2, startedAt: null })).toBe(
      undefined,
    );
  });
});
