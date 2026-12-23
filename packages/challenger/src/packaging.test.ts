import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest, type Manifest } from "./manifest.js";
import type { MavenOptions, MavenResult, MavenRunner } from "./maven.js";
import {
  errorLines,
  evaluatePackage,
  measurePackageBaseline,
  missingOffline,
  onlyPomPackaging,
  PACKAGE_EVIDENCE_CHARS,
  type PackageBaseline,
  type PackageGoal,
  type PackageOutcome,
  packageOutcome,
  packagingOnlyMachineFault,
  runPackage,
} from "./packaging.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import { copyFixture, fakeRunner, recordedXml, scratch } from "./test-support/fixture.js";
import { FRONTEND_SKIPS } from "./workcopy.js";

const result = (over: Partial<MavenResult> = {}): MavenResult => ({
  exitCode: 0,
  timedOut: false,
  durationMs: 5,
  reportFiles: [],
  results: {},
  outputTail: "",
  ...over,
});

/** Whether `options` is a packaging build (`verify` or `package`), not the test build. */
const isPackaging = (options: MavenOptions): boolean => options.args.includes("-DskipTests");

const OFFLINE =
  "[ERROR] Cannot access central (https://repo) in offline mode and the artifact org.apache.maven.plugins:maven-jar-plugin:jar:3.4.2 has not been downloaded from it before.";
const STILL_MISSING =
  "[ERROR] Plugin org.apache.maven.plugins:maven-jar-plugin:9.9 or one of its dependencies could not be resolved: Could not find artifact org.apache.maven.plugins:maven-jar-plugin:jar:9.9 in central";

const REPACKAGE =
  "[ERROR] Failed to execute goal org.springframework.boot:spring-boot-maven-plugin:2.4.0:repackage (repackage): Unsupported class file major version 61";

describe("packageOutcome", () => {
  it("passes a build that exited 0 and refuses one that failed, with its error lines", () => {
    expect(packageOutcome(result())).toEqual({ status: "passed", durationMs: 5 });
    const failed = packageOutcome(
      result({ exitCode: 1, outputTail: `[INFO] x\n${REPACKAGE}\n[ERROR]\n[ERROR] -> [Help 1]` }),
    );
    expect(failed).toEqual({ status: "failed", evidence: `${REPACKAGE}\n[ERROR] -> [Help 1]` });
    expect(packageOutcome(result({ exitCode: 1, outputTail: "boom" }))).toEqual({
      status: "failed",
      evidence: "Maven exited 1: boom",
    });
  });

  const LIMIT = 30 * 60_000;
  const hung = result({ exitCode: null, timedOut: true, durationMs: LIMIT });

  it("does not check a build that timed out without an old measurement", () => {
    const outcome = packageOutcome(hung, {}, { timeoutMs: LIMIT });
    expect(outcome).toEqual({
      status: "not_run",
      reason:
        "the package step was not checked: the build hit its time limit of 30 minutes, and a build that is too slow says nothing about the patch",
    });
    expect(packageOutcome(hung).status).toBe("not_run");
    // A stored old measurement from before durations were kept counts as unknown.
    expect(packageOutcome(hung, {}, { before: { status: "passed" } }).status).toBe("not_run");
    expect(packageOutcome(hung, {}, { before: { status: "failed", evidence: "old" } }).status).toBe(
      "not_run",
    );
  });

  it("does not check a build that timed out when the old build was slow too", () => {
    const outcome = packageOutcome(
      result({ exitCode: null, timedOut: true, durationMs: 10 * 60_000 }),
      {},
      { timeoutMs: 10 * 60_000, before: { status: "passed", durationMs: 60_000 } },
    );
    expect(outcome).toMatchObject({
      status: "not_run",
      reason: expect.stringContaining("time limit of 10 minutes"),
    });
  });

  it("refuses a build that timed out when the old one packaged in under a tenth of the limit", () => {
    const outcome = packageOutcome(
      hung,
      {},
      { timeoutMs: LIMIT, before: { status: "passed", durationMs: 42_000 } },
    );
    expect(outcome).toEqual({
      status: "failed",
      evidence:
        "the package build hit its time limit of 30 minutes after 30 minutes, while the old build of the same module packaged in 42 s, less than a tenth of the limit",
    });
  });

  it("calls a missing offline artifact and a machine failure an environment failure", () => {
    const offline = packageOutcome(
      result({
        exitCode: 1,
        outputTail:
          "[ERROR] Cannot access central (https://repo) in offline mode and the artifact x:y:jar:1 has not been downloaded from it before.",
      }),
    );
    expect(offline).toMatchObject({ status: "not_run", cause: "environment" });
    expect(missingOffline(offline)).toBe(true);
    expect(
      packageOutcome(result({ exitCode: 1, environmentCause: "No space left on device" })),
    ).toMatchObject({ status: "not_run", cause: "environment" });
  });

  it("calls an artifact still missing online not_run without a machine cause", () => {
    const missing = packageOutcome(
      result({ exitCode: 1, outputTail: STILL_MISSING }),
      {},
      {
        online: true,
      },
    );
    expect(missing).toEqual({
      status: "not_run",
      reason: expect.stringContaining("could not be found online either"),
    });
    expect(missing).not.toHaveProperty("cause");
    expect(missingOffline(missing)).toBe(false);
  });

  it("keeps the base build's missing artifact not_run without a cause", () => {
    for (const before of [undefined, { status: "failed" as const, evidence: "old" }]) {
      const missing = packageOutcome(
        result({ exitCode: 1, outputTail: STILL_MISSING }),
        {},
        { online: true, ...(before === undefined ? {} : { before }) },
      );
      expect(missing).toMatchObject({ status: "not_run" });
      expect(missing).not.toHaveProperty("cause");
    }
  });

  it("refuses the head build that asks online for an artifact nobody has", () => {
    const before: PackageBaseline = { status: "passed", durationMs: 1_000 };
    const now = packageOutcome(
      result({ exitCode: 1, outputTail: `[INFO] x\n${STILL_MISSING}\n[ERROR]` }),
      {},
      { online: true, before },
    );
    expect(now).toEqual({ status: "failed", evidence: STILL_MISSING });
    const { check, refusals } = evaluatePackage(before, now);
    expect(check.status).toBe("failed");
    expect(refusals).toEqual([{ reason: "package_failed", evidence: STILL_MISSING }]);
  });

  it("keeps a build without network an environment failure", () => {
    for (const before of [undefined, { status: "passed" as const, durationMs: 1_000 }]) {
      for (const text of [
        "Could not transfer artifact x:y:pom:1 from/to central",
        "Unknown host repo.maven.apache.org",
        "Connection refused",
        "Network is unreachable",
      ]) {
        const outcome = packageOutcome(
          result({ exitCode: 1, outputTail: `[ERROR] Plugin could not be resolved: ${text}` }),
          {},
          { online: true, ...(before === undefined ? {} : { before }) },
        );
        expect(outcome).toMatchObject({ status: "not_run", cause: "environment" });
      }
    }
  });

  it("keeps at most 10 error lines of at most 300 characters", () => {
    const lines = errorLines(
      Array.from({ length: 15 }, (_, i) => `[ERROR] ${i} ${"y".repeat(400)}`).join("\n"),
    );
    expect(lines).toHaveLength(11);
    expect(lines.slice(0, 10).every((l) => l.length === PACKAGE_EVIDENCE_CHARS)).toBe(true);
    expect(lines[10]).toBe("0 more violations and 5 more error lines left out");
  });
});

describe("measurePackageBaseline", () => {
  it("keeps verify when it passes or the machine failed, else lets package decide", async () => {
    const goals: PackageGoal[] = [];
    const measure = (verify: PackageOutcome, pack: PackageOutcome) =>
      measurePackageBaseline(async (goal) => {
        goals.push(goal);
        return goal === "verify" ? verify : pack;
      });
    const passed: PackageOutcome = { status: "passed", durationMs: 2 };
    const failed: PackageOutcome = { status: "failed", evidence: "[ERROR] v" };
    const machine: PackageOutcome = { status: "not_run", reason: "r", cause: "environment" };
    expect(await measure(passed, failed)).toEqual({ ...passed, goal: "verify" });
    expect(await measure(machine, passed)).toEqual({ ...machine, goal: "verify" });
    expect(goals).toEqual(["verify", "verify"]);
    expect(await measure(failed, passed)).toEqual({
      ...passed,
      goal: "package",
      verifyEvidence: "[ERROR] v",
    });
    expect(await measure(failed, { status: "failed", evidence: "p" })).toEqual({
      status: "failed",
      evidence: "p",
      goal: "package",
    });
    expect(await measure(failed, machine)).toEqual({ ...failed, goal: "verify" });
  });

  it("names the fallback in every detail of the check", () => {
    const before: PackageBaseline = { status: "passed", goal: "package" };
    const note = "checked with package, not verify: the old code fails at verify";
    expect(evaluatePackage(before, undefined).check.detail).toContain(note);
    expect(evaluatePackage(before, { status: "not_run", reason: "x" }).check.detail).toContain(
      note,
    );
    expect(evaluatePackage(before, { status: "failed", evidence: "e" }).check.detail).toContain(
      note,
    );
    expect(
      evaluatePackage({ status: "passed", goal: "verify" }, { status: "passed" }).check.detail,
    ).toBe("the module still packages");
  });

  it("keeps rule violations first in the evidence, with paths relative to the module", () => {
    const outcome = packageOutcome(
      result({
        exitCode: 1,
        outputTail: [
          "[ERROR] Failed to execute goal checkstyle:check: You have 1 Checkstyle violation.",
          "[WARN] /w/m/src/main/java/a/B.java:3:1: Line is longer than 100 characters. [LineLength]",
          "[ERROR] ",
          "[ERROR] Re-run Maven using the -X switch to enable full debug logging.",
        ].join("\n"),
      }),
      {},
      { root: "/w/m" },
    );
    expect(outcome).toEqual({
      status: "failed",
      evidence: [
        "[WARN] src/main/java/a/B.java:3:1: Line is longer than 100 characters. [LineLength]",
        "[ERROR] Failed to execute goal checkstyle:check: You have 1 Checkstyle violation.",
      ].join("\n"),
    });
  });
});

describe("runPackage", () => {
  it("runs mvn package with tests skipped, offline, with the runner's JDK and repository", async () => {
    const seen: MavenOptions[] = [];
    const runner: MavenRunner = async (options) => {
      seen.push(options);
      return result();
    };
    const outcome = await runPackage("/w", { javaHome: "/jdk17", runner, localRepo: "/m2" });
    expect(outcome).toEqual({ status: "passed", durationMs: 5 });
    expect(seen[0]).toMatchObject({
      cwd: "/w",
      args: ["verify", "-DskipTests"],
      javaHome: "/jdk17",
      offline: true,
      localRepo: "/m2",
    });
  });

  it("runs online, without -o, when asked", async () => {
    const seen: MavenOptions[] = [];
    const runner: MavenRunner = async (options) => {
      seen.push(options);
      return result();
    };
    await runPackage("/w", { javaHome: "/jdk8", runner, online: true });
    expect(seen[0]?.offline).toBe(false);
    expect(seen[0]?.noCredentials).toBe(true);
  });

  it("keeps the usual settings offline", async () => {
    const seen: MavenOptions[] = [];
    const runner: MavenRunner = async (options) => {
      seen.push(options);
      return result();
    };
    await runPackage("/w", { javaHome: "/jdk8", runner });
    await runPackage("/w", { javaHome: "/jdk8", runner, online: false });
    expect(seen.map((o) => o.noCredentials)).toEqual([undefined, undefined]);
  });

  it("is not_run when Maven cannot start", async () => {
    const outcome = await runPackage("/w", {
      javaHome: "/jdk17",
      runner: () => Promise.reject(new Error("spawn mvn ENOENT")),
    });
    expect(outcome).toMatchObject({ status: "not_run", reason: expect.stringContaining("ENOENT") });
  });
});

describe("packagingOnlyMachineFault", () => {
  const machine = {
    name: "package",
    status: "not_run" as const,
    detail: "no network",
    cause: "environment" as const,
  };
  const passed = { name: "tests", status: "passed" as const, detail: "ok" };

  it("names packaging when it is the only fault, a machine one", () => {
    expect(packagingOnlyMachineFault({ ok: true, checks: [passed, machine] })).toBe(machine);
  });

  it("is undefined otherwise", () => {
    const other = { ...passed, status: "not_run" as const, cause: "environment" as const };
    expect(packagingOnlyMachineFault({ ok: true, checks: [other, machine] })).toBeUndefined();
    expect(packagingOnlyMachineFault({ ok: true, checks: [passed] })).toBeUndefined();
    const { cause: _cause, ...module } = machine;
    expect(packagingOnlyMachineFault({ ok: true, checks: [passed, module] })).toBeUndefined();
    expect(packagingOnlyMachineFault({ ok: false, checks: [passed, machine] })).toBeUndefined();
  });
});

describe("evaluatePackage", () => {
  it("counts only when the old code packaged", () => {
    const failedBefore = evaluatePackage({ status: "failed", evidence: "old error" }, undefined);
    expect(failedBefore.check).toMatchObject({
      name: "package",
      status: "not_run",
      detail: expect.stringContaining("the old code does not package"),
    });
    expect(failedBefore.refusals).toEqual([]);
    const machine = evaluatePackage(
      { status: "not_run", reason: "no space", cause: "environment" },
      undefined,
    );
    expect(machine.check.cause).toBe("environment");
    expect(evaluatePackage({ status: "passed" }, undefined).check.status).toBe("not_run");
    expect(evaluatePackage({ status: "passed" }, { status: "passed" }).check.status).toBe("passed");
    expect(
      evaluatePackage(
        { status: "passed" },
        { status: "not_run", reason: "offline", cause: "environment" },
      ).check,
    ).toMatchObject({ status: "not_run", cause: "environment" });
    const refused = evaluatePackage({ status: "passed" }, { status: "failed", evidence: "e" });
    expect(refused.check).toMatchObject({
      status: "failed",
      detail: "the module can no longer be packaged",
    });
    expect(refused.refusals).toEqual([{ reason: "package_failed", evidence: "e" }]);
  });
});

describe("the package check in challenge", () => {
  let baseline: TestResults;
  let manifest: Manifest;

  beforeAll(async () => {
    baseline = readSurefireReports(await recordedXml());
    manifest = await captureManifest(await copyFixture("package-baseline"), {
      emit: () => {},
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, baseline),
    });
  });

  it("refuses a new build with a PMD violation when the old one passed verify", async () => {
    const seen: MavenOptions[] = [];
    const sink = recordingSink();
    const dir = await copyFixture("package-verify");
    const pmd = [
      `[WARNING] PMD Failure: com.acme.Config:26 Rule:ClassWithOnlyPrivateConstructorsShouldBeFinal Priority:1 This class has only private constructors and may be final.`,
      `[ERROR] Failed to execute goal org.apache.maven.plugins:maven-pmd-plugin:3.26.0:check (default) on project x: PMD 7.17.0 has found 1 violation. For more details see: ${dir}/target/pmd.xml`,
      "[ERROR] To see the full stack trace of the errors, re-run Maven with the -e switch.",
      "[ERROR] [Help 1] http://cwiki.apache.org/confluence/display/MAVEN/MojoFailureException",
    ].join("\n");
    const verdict = await challenge(manifest, dir, {
      emit: sink.emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner: async (options) => {
        if (!isPackaging(options)) return fakeRunner(61, baseline)(options);
        seen.push(options);
        return result({ exitCode: 1, outputTail: pmd });
      },
      packageBefore: async () => ({ status: "passed", goal: "verify" }),
    });
    expect(seen.map((o) => o.args)).toEqual([["verify", "-DskipTests"]]);
    expect(verdict.ok ? [] : verdict.refusals).toEqual([
      {
        reason: "package_failed",
        evidence: [
          "[WARNING] PMD Failure: com.acme.Config:26 Rule:ClassWithOnlyPrivateConstructorsShouldBeFinal Priority:1 This class has only private constructors and may be final.",
          "[ERROR] Failed to execute goal org.apache.maven.plugins:maven-pmd-plugin:3.26.0:check (default) on project x: PMD 7.17.0 has found 1 violation. For more details see: target/pmd.xml",
        ].join("\n"),
      },
    ]);
    expect(sink.events.map((e) => e.kind)).not.toContain("package_fell_back");
  });

  it("falls back to package for both builds when the old code fails at verify, and says so", async () => {
    const seen: MavenOptions[] = [];
    const sink = recordingSink();
    const verdict = await challenge(manifest, await copyFixture("package-fallback"), {
      emit: sink.emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner: async (options) => {
        if (!isPackaging(options)) return fakeRunner(61, baseline)(options);
        seen.push(options);
        return result();
      },
      packageBefore: async () => ({
        status: "passed",
        goal: "package",
        verifyEvidence: "[WARNING] PMD Failure: a.B:1 Rule:R",
      }),
    });
    expect(seen.map((o) => o.args)).toEqual([["package", "-DskipTests"]]);
    // The package check runs the real build: no front-end step is switched off.
    for (const skip of FRONTEND_SKIPS) expect(seen.flatMap((o) => o.args)).not.toContain(skip);
    expect(verdict.checks.find((c) => c.name === "package")).toMatchObject({
      status: "passed",
      detail: expect.stringContaining(
        "checked with package, not verify: the old code fails at verify: [WARNING] PMD Failure",
      ),
    });
    expect(sink.events).toContainEqual(
      expect.objectContaining({
        kind: "package_fell_back",
        data: expect.objectContaining({ goal: "package" }),
      }),
    );
  });

  /** The fake test build, and a packaging build that ends as `pkg` says. */
  const runner =
    (pkg: MavenResult): MavenRunner =>
    async (options) =>
      isPackaging(options) ? pkg : fakeRunner(61, baseline)(options);

  const run = (dir: string, pkg: MavenResult, before: () => Promise<PackageBaseline>) => {
    const sink = recordingSink();
    return challenge(manifest, dir, {
      emit: sink.emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner: runner(pkg),
      packageBefore: before,
    }).then((verdict) => ({ verdict, events: sink.events }));
  };

  it("refuses a module that no longer packages when the old one did", async () => {
    const { verdict, events } = await run(
      await copyFixture("package-refused"),
      result({ exitCode: 1, outputTail: REPACKAGE }),
      async () => ({ status: "passed" }),
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? [] : verdict.refusals).toEqual([
      { reason: "package_failed", evidence: REPACKAGE },
    ]);
    expect(verdict.checks.find((c) => c.name === "package")?.status).toBe("failed");
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "check_failed",
        data: expect.objectContaining({ check: "package" }),
      }),
    );
  });

  it("passes the old build to the time-out decision and says why nothing was checked", async () => {
    const hung = result({ exitCode: null, timedOut: true, durationMs: 30 * 60_000 });
    const slow = await run(await copyFixture("package-slow"), hung, async () => ({
      status: "passed",
      durationMs: 20 * 60_000,
    }));
    expect(slow.verdict.ok).toBe(true);
    const notChecked = {
      check: "package",
      status: "not_run",
      detail: expect.stringContaining("the package step was not checked"),
    };
    expect(slow.events).toContainEqual(
      expect.objectContaining({ kind: "package_check", data: notChecked }),
    );
    expect(slow.events).toContainEqual(
      expect.objectContaining({ kind: "check_failed", data: notChecked }),
    );
    const fast = await run(await copyFixture("package-hung"), hung, async () => ({
      status: "passed",
      durationMs: 30_000,
    }));
    expect(fast.verdict.ok).toBe(false);
    expect(fast.verdict.ok ? [] : fast.verdict.refusals).toEqual([
      { reason: "package_failed", evidence: expect.stringContaining("packaged in 30 s") },
    ]);
  });

  it("runs the head build once more online, only for a missing artifact", async () => {
    const seen: MavenOptions[] = [];
    const sink = recordingSink();
    const packages: MavenRunner = async (options) => {
      if (!isPackaging(options)) return fakeRunner(61, baseline)(options);
      seen.push(options);
      return options.offline === true
        ? result({ exitCode: 1, outputTail: OFFLINE })
        : result({ durationMs: 7 });
    };
    const verdict = await challenge(manifest, await copyFixture("package-online"), {
      emit: sink.emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner: packages,
      packageBefore: async () => ({ status: "passed" }),
    });
    expect(seen.map((o) => o.offline)).toEqual([true, false]);
    expect(verdict.checks.find((c) => c.name === "package")?.status).toBe("passed");
    expect(sink.events).toContainEqual(expect.objectContaining({ kind: "package_retried_online" }));
    expect(sink.events).toContainEqual(
      expect.objectContaining({
        kind: "package_check",
        data: expect.objectContaining({ status: "passed", retriedOnline: true }),
      }),
    );

    const failedOnce: MavenOptions[] = [];
    const failing: MavenRunner = async (options) => {
      if (!isPackaging(options)) return fakeRunner(61, baseline)(options);
      failedOnce.push(options);
      return result({ exitCode: 1, outputTail: REPACKAGE });
    };
    await challenge(manifest, await copyFixture("package-online-failed"), {
      emit: () => {},
      javaHome: "/jdk17",
      behaviour: false,
      runner: failing,
      packageBefore: async () => ({ status: "passed" }),
    });
    expect(failedOnce.map((o) => o.offline)).toEqual([true]);
  });

  it("passes a module that packages, and is not_run when the old code did not", async () => {
    const ok = await run(await copyFixture("package-ok"), result(), async () => ({
      status: "passed",
    }));
    expect(ok.verdict.ok).toBe(true);
    expect(ok.verdict.checks.find((c) => c.name === "package")?.status).toBe("passed");
    const old = await run(
      await copyFixture("package-old"),
      result({ exitCode: 1, outputTail: REPACKAGE }),
      async () => ({ status: "failed", evidence: "old" }),
    );
    expect(old.verdict.ok).toBe(true);
    expect(old.verdict.checks.find((c) => c.name === "package")?.status).toBe("not_run");
    const broken = await run(await copyFixture("package-throws"), result(), async () => {
      throw new Error("git restore failed");
    });
    expect(broken.verdict.checks.find((c) => c.name === "package")).toMatchObject({
      status: "not_run",
      detail: expect.stringContaining("git restore failed"),
    });
  });

  it("skips a module with packaging pom and runs nothing without a baseline", async () => {
    const dir = await copyFixture("package-pom");
    const pom = join(dir, "pom.xml");
    const text = await readFile(pom, "utf8");
    const packed = text.includes("<packaging>")
      ? text.replace(/<packaging>[a-z-]+<\/packaging>/, "<packaging>pom</packaging>")
      : text.replace("</artifactId>", "</artifactId>\n  <packaging>pom</packaging>");
    await writeFile(pom, packed);
    expect(await onlyPomPackaging(dir)).toBe(true);
    let asked = false;
    const { verdict, events } = await run(dir, result({ exitCode: 1 }), async () => {
      asked = true;
      return { status: "passed" };
    });
    expect(asked).toBe(false);
    expect(verdict.checks.some((c) => c.name === "package")).toBe(false);
    expect(events.map((e) => e.kind)).toContain("check_skipped");
    const plain = await challenge(manifest, await copyFixture("package-none"), {
      emit: () => {},
      javaHome: "/jdk17",
      behaviour: false,
      runner: runner(result({ exitCode: 1 })),
    });
    expect(plain.checks.some((c) => c.name === "package")).toBe(false);
    expect(await onlyPomPackaging(await scratch("no-pom"))).toBe(false);
  });
});
