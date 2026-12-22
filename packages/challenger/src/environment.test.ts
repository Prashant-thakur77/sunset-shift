/**
 * Scratch directories below SUNSET_HOME and the split between a machine that cannot run a check
 * and a module that fails. Fake `mvn` and `java` scripts stand in for the real programs.
 */
import { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { jvmHarness } from "./jvm.js";
import { captureManifest } from "./manifest.js";
import { type MavenResult, runMaven, UnreadableReportError } from "./maven.js";
import { runPit } from "./pit.js";
import { recordingSink } from "./recording-sink.js";
import {
  confirmEnvironmentCause,
  ENVIRONMENT_TEXTS,
  EnvironmentError,
  environmentCause,
  errorEnvironmentCause,
  javaToolOptions,
  type MachineProbe,
  MIN_FREE_MEMORY_BYTES,
  machineProbe,
  PROBE_FILE_BYTES,
  pidAlive,
  sweepStaleRunDirs,
  withRunDir,
} from "./run-dir.js";
import { readSurefireReports } from "./surefire.js";
import {
  applyPatch,
  copyFixture,
  fakeRunner,
  recordedXml,
  scratch,
} from "./test-support/fixture.js";

const { emit } = recordingSink();

/** A machine that is out of memory and of the disk space `text` names. */
const brokenFor = (text: string): MachineProbe => ({
  writeProbe: async () => {
    const code = text === "Disk quota exceeded" ? "EDQUOT" : "ENOSPC";
    throw Object.assign(new Error("write failed"), { code });
  },
  freeMemory: () => 0,
});
/** A machine with room for everything. */
const fine: MachineProbe = { writeProbe: async () => {}, freeMemory: () => 64 * 1024 ** 3 };

async function script(dir: string, name: string, body: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, `#!/usr/bin/env bash\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

describe("run directories", () => {
  it("removes the directory after success and after a failure", async () => {
    let seen = "";
    await withRunDir("maven-runs", async (dir) => {
      seen = dir;
      expect(dir.startsWith(sunsetPath(["maven-runs"]))).toBe(true);
      await stat(dir);
    });
    await expect(stat(seen)).rejects.toThrow();
    await expect(
      withRunDir("maven-runs", async (dir) => {
        seen = dir;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(stat(seen)).rejects.toThrow();
  });

  it("sweeps the leftover of a dead process and keeps one of a live process", async () => {
    const base = sunsetPath(["pit-runs"]);
    await mkdir(join(base, "run-2000000000-dead"), { recursive: true });
    await mkdir(join(base, "run-2000000001-live"), { recursive: true });
    await mkdir(join(base, "run-legacy-new"), { recursive: true });
    await mkdir(join(base, "other"), { recursive: true });
    const removed = await sweepStaleRunDirs("pit-runs", (pid) => pid === 2_000_000_001);
    expect(removed).toContain("run-2000000000-dead");
    expect(removed).not.toContain("run-2000000001-live");
    expect(removed).not.toContain("run-legacy-new");
    const left = await readdir(base);
    expect(left).toContain("run-2000000001-live");
    expect(left).toContain("other");
    // A directory with no pid in its name is removed once it is a day old.
    const later = await sweepStaleRunDirs("pit-runs", () => true, Date.now() + 2 * 86_400_000);
    expect(later).toContain("run-legacy-new");
    expect(pidAlive(process.pid)).toBe(true);
  });

  it("quotes the path in JAVA_TOOL_OPTIONS", () => {
    expect(javaToolOptions("/a b/tmp")).toBe('-Djava.io.tmpdir="/a b/tmp"');
  });
});

describe("environment causes", () => {
  it("recognises each text, an errno code and an EnvironmentError", () => {
    for (const text of ENVIRONMENT_TEXTS) {
      expect(environmentCause(`x ${text.toLowerCase()} y`)).toBe(text);
      expect(errorEnvironmentCause(new Error(`failed: ${text}`))).toBe(text);
    }
    expect(errorEnvironmentCause(Object.assign(new Error("w"), { code: "EDQUOT" }))).toBe(
      "Disk quota exceeded",
    );
    expect(errorEnvironmentCause(new EnvironmentError("No space left on device", "m"))).toBe(
      "No space left on device",
    );
    expect(errorEnvironmentCause(new Error("assertion failed"))).toBeUndefined();
    const ran = { exitCode: 1, timedOut: false, durationMs: 1, reportFiles: [], outputTail: "" };
    const cut = [{ className: "p.CutTest", name: "", cause: "cut off", unreadable: true as const }];
    expect(
      errorEnvironmentCause(
        new UnreadableReportError({ ...ran, environmentCause: "Disk quota exceeded" }, cut),
      ),
    ).toBe("Disk quota exceeded");
    expect(errorEnvironmentCause(new UnreadableReportError(ran, cut))).toBeUndefined();
    expect(environmentCause("tests failed")).toBeUndefined();
  });
});

describe("confirming a machine failure on the machine", () => {
  it("is a normal build failure when a test prints the phrase while the disk is fine", async () => {
    const bin = await scratch("bin");
    const fails = await script(
      bin,
      "mvn-test-prints",
      'echo "[ERROR] CalculatorTest: java.io.IOException: No space left on device"\nexit 1',
    );
    const failed = await runMaven({
      cwd: await copyFixture("env-maven"),
      args: ["test"],
      javaHome: "/jdk",
      timeoutMs: 20_000,
      command: fails,
      probe: fine,
    });
    expect(failed.exitCode).toBe(1);
    expect(failed.environmentCause).toBeUndefined();
  });

  it("confirms space only by EDQUOT or ENOSPC and memory only below the limit", async () => {
    const failing = (code: string): MachineProbe => ({
      ...fine,
      writeProbe: async () => {
        throw Object.assign(new Error("w"), { code });
      },
    });
    expect(await confirmEnvironmentCause("No space left on device", "/d", failing("EDQUOT"))).toBe(
      "Disk quota exceeded",
    );
    expect(await confirmEnvironmentCause("Disk quota exceeded", "/d", failing("ENOSPC"))).toBe(
      "No space left on device",
    );
    expect(
      await confirmEnvironmentCause("Disk quota exceeded", "/d", failing("EACCES")),
    ).toBeUndefined();
    expect(await confirmEnvironmentCause("No space left on device", "/d", fine)).toBeUndefined();
    const memory = (free: number): MachineProbe => ({ ...fine, freeMemory: () => free });
    expect(
      await confirmEnvironmentCause("Cannot allocate memory", "/d", memory(MIN_FREE_MEMORY_BYTES)),
    ).toBeUndefined();
    expect(
      await confirmEnvironmentCause(
        "Cannot allocate memory",
        "/d",
        memory(MIN_FREE_MEMORY_BYTES - 1),
      ),
    ).toBe("Cannot allocate memory");
  });

  it("writes a 1 MiB probe file in the given directory and removes it", async () => {
    const dir = await scratch("probe");
    const path = join(dir, "probe");
    let size = -1;
    await machineProbe.writeProbe(path, PROBE_FILE_BYTES);
    await expect(stat(path)).rejects.toThrow();
    const watching: MachineProbe = {
      ...machineProbe,
      writeProbe: async (p, bytes) => {
        await machineProbe.writeProbe(p, bytes);
        size = bytes;
      },
    };
    expect(await confirmEnvironmentCause("No space left on device", dir, watching)).toBeUndefined();
    expect(size).toBe(1024 * 1024);
    expect(await readdir(dir)).toEqual([]);
    expect(machineProbe.freeMemory()).toBeGreaterThan(0);
  });

  it("gives the deletion refusal, not a retry, when a test was deleted and the machine failed", async () => {
    const results = readSurefireReports(await recordedXml());
    const manifest = await captureManifest(await copyFixture("env-base"), {
      emit,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, results),
    });
    const dir = await copyFixture("env-deleted");
    await applyPatch(dir, "method-removed");
    const sink = recordingSink();
    const verdict = await challenge(manifest, dir, {
      emit: sink.emit,
      javaHome: "/jdk17",
      runner: async (): Promise<MavenResult> => ({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "No space left on device",
        environmentCause: "No space left on device",
      }),
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? [] : verdict.refusals.map((r) => r.reason)).toContain(
      "test_method_removed",
    );
    expect(verdict.checks.some((c) => c.cause === "environment")).toBe(false);
    expect(verdict.checks[0]?.status).toBe("failed");
    expect(verdict.checks[0]?.detail).toContain("No space left on device");
  });
});

describe.each(ENVIRONMENT_TEXTS)("a machine that says %s", (text) => {
  it("is a Maven result with an environment cause, only when the build failed", async () => {
    const bin = await scratch("bin");
    const fails = await script(bin, "mvn-fail", `echo "java.io.IOException: ${text}" >&2\nexit 1`);
    const dir = await copyFixture("env-maven");
    const failed = await runMaven({
      cwd: dir,
      args: ["test"],
      javaHome: "/jdk",
      timeoutMs: 20_000,
      command: fails,
      probe: brokenFor(text),
    });
    expect(failed.environmentCause).toBe(text);
    const passes = await script(bin, "mvn-pass", `echo "${text}"\nexit 0`);
    const passed = await runMaven({
      cwd: dir,
      args: ["test"],
      javaHome: "/jdk",
      timeoutMs: 20_000,
      command: passes,
      probe: brokenFor(text),
    });
    expect(passed.environmentCause).toBeUndefined();
  });

  it("finds the text with a tail shorter than the phrase", async () => {
    const bin = await scratch("bin");
    const fails = await script(bin, "mvn-short", `echo "${text}" >&2\nexit 1`);
    const dir = await copyFixture("env-maven");
    const failed = await runMaven({
      cwd: dir,
      args: ["test"],
      javaHome: "/jdk",
      timeoutMs: 20_000,
      command: fails,
      tailChars: 3,
      probe: brokenFor(text),
    });
    expect(failed.environmentCause).toBe(text);
    expect(failed.outputTail.length).toBeLessThanOrEqual(3);
  });

  it("makes challenge() answer not_run with cause environment and no refusal", async () => {
    const results = readSurefireReports(await recordedXml());
    const manifest = await captureManifest(await copyFixture("env-base"), {
      emit,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, results),
    });
    const runner = async (): Promise<MavenResult> => ({
      exitCode: 1,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: {},
      outputTail: text,
      environmentCause: text,
    });
    const sink = recordingSink();
    const verdict = await challenge(manifest, await copyFixture("env-new"), {
      emit: sink.emit,
      javaHome: "/jdk17",
      runner,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? [] : verdict.refusals).toEqual([]);
    expect(verdict.checks.map((c) => `${c.name}:${c.status}:${c.cause}`)).toEqual([
      "frozen_oracle:not_run:environment",
      "golden:not_run:environment",
      "pit:not_run:environment",
      "fuzz:not_run:environment",
    ]);
    expect(verdict.checks[0]?.detail).toContain(text);
    expect(sink.events.some((e) => JSON.stringify(e.data).includes("environment"))).toBe(true);
  });

  it("makes challenge() answer not_run for a report the machine cut off, never a refusal", async () => {
    const results = readSurefireReports(await recordedXml());
    const manifest = await captureManifest(await copyFixture("env-base"), {
      emit,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, results),
    });
    const runner = async (): Promise<MavenResult> => {
      throw new UnreadableReportError(
        {
          exitCode: null,
          timedOut: false,
          durationMs: 1,
          reportFiles: ["target/surefire-reports/TEST-p.CutTest.xml"],
          outputTail: text,
          environmentCause: text,
        },
        [{ className: "p.CutTest", name: "", cause: "cut off", unreadable: true }],
      );
    };
    const sink = recordingSink();
    const verdict = await challenge(manifest, await copyFixture("env-new"), {
      emit: sink.emit,
      javaHome: "/jdk17",
      runner,
    });
    expect(verdict.ok ? [] : verdict.refusals).toEqual([]);
    expect(verdict.checks.map((c) => `${c.name}:${c.status}:${c.cause}`)).toEqual([
      "frozen_oracle:not_run:environment",
      "golden:not_run:environment",
      "pit:not_run:environment",
      "fuzz:not_run:environment",
    ]);
    expect(verdict.checks[0]?.detail).toBe(`the build could not run on this machine: ${text}`);
    expect(sink.events.find((e) => e.kind === "check_failed")?.data).toMatchObject({
      cause: "environment",
    });
  });

  it("is a harness failure that names the cause", async () => {
    const jdk = join(await scratch("jdk"), "fake jdk");
    await mkdir(join(jdk, "bin"), { recursive: true });
    await script(
      join(jdk, "bin"),
      "javac",
      'out=""\nwhile [ $# -gt 0 ]; do [ "$1" = "-d" ] && out="$2"; shift; done\ntouch "$out/SunsetHarness.class"',
    );
    await script(join(jdk, "bin"), "java", `echo "${text}" >&2\nexit 1`);
    const side = { javaHome: jdk, classpath: ["/c"] };
    await expect(
      jvmHarness(jdk, undefined, brokenFor(text)).list(side, ["p.A"]),
    ).rejects.toMatchObject({
      name: "EnvironmentError",
      message: expect.stringContaining(text),
    });
  });

  it("is a plain harness failure when the target prints the text and the machine is fine", async () => {
    const jdk = join(await scratch("jdk"), "fake jdk");
    await mkdir(join(jdk, "bin"), { recursive: true });
    await script(
      join(jdk, "bin"),
      "javac",
      'out=""\nwhile [ $# -gt 0 ]; do [ "$1" = "-d" ] && out="$2"; shift; done\ntouch "$out/SunsetHarness.class"',
    );
    await script(join(jdk, "bin"), "java", `echo "${text}" >&2\nexit 1`);
    const side = { javaHome: jdk, classpath: ["/c"] };
    const error = await jvmHarness(jdk, undefined, fine)
      .list(side, ["p.A"])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EnvironmentError);
    expect((error as Error).message).toContain("harness list exited 1");
  });

  it("is a PIT not_run with cause environment", async () => {
    const jdk = join(await scratch("jdk"), "fake jdk");
    await mkdir(join(jdk, "bin"), { recursive: true });
    await script(join(jdk, "bin"), "java", `echo "${text}" >&2\nexit 1`);
    const dir = await scratch("pit");
    const repo = join(dir, "m2");
    const { PIT_VERSION, PIT_JUNIT5_PLUGIN_VERSION, COMMONS_TEXT_VERSION, COMMONS_LANG3_VERSION } =
      await import("./pit.js");
    for (const [group, artifact, version] of [
      ["org/pitest", "pitest", PIT_VERSION],
      ["org/pitest", "pitest-entry", PIT_VERSION],
      ["org/pitest", "pitest-command-line", PIT_VERSION],
      ["org/pitest", "pitest-junit5-plugin", PIT_JUNIT5_PLUGIN_VERSION],
      ["org/apache/commons", "commons-text", COMMONS_TEXT_VERSION],
      ["org/apache/commons", "commons-lang3", COMMONS_LANG3_VERSION],
    ] as const) {
      const d = join(repo, group, artifact, version);
      await mkdir(d, { recursive: true });
      await writeFile(join(d, `${artifact}-${version}.jar`), "");
    }
    await mkdir(join(dir, "classes"), { recursive: true });
    await writeFile(join(dir, "classes", "A.class"), "");
    const result = await runPit(
      {
        dir,
        classesDir: join(dir, "classes"),
        testClassesDir: join(dir, "t"),
        dependencies: [],
      },
      { javaHome: jdk, localRepo: repo, suiteGreen: true, home: "/no-space" },
    );
    expect(result).toMatchObject({ status: "not_run", cause: "environment" });
    expect(result.status === "not_run" ? result.reason : "").toContain(text);
  });
});

describe("a module that fails", () => {
  it("is a plain not_run for PIT without a cause", async () => {
    const jdk = join(await scratch("jdk"), "fake jdk");
    await mkdir(join(jdk, "bin"), { recursive: true });
    await script(join(jdk, "bin"), "java", 'echo "tests failed" >&2\nexit 1');
    const dir = await scratch("pit-plain");
    const repo = join(dir, "m2");
    const { PIT_VERSION, PIT_JUNIT5_PLUGIN_VERSION, COMMONS_TEXT_VERSION, COMMONS_LANG3_VERSION } =
      await import("./pit.js");
    for (const [group, artifact, version] of [
      ["org/pitest", "pitest", PIT_VERSION],
      ["org/pitest", "pitest-entry", PIT_VERSION],
      ["org/pitest", "pitest-command-line", PIT_VERSION],
      ["org/pitest", "pitest-junit5-plugin", PIT_JUNIT5_PLUGIN_VERSION],
      ["org/apache/commons", "commons-text", COMMONS_TEXT_VERSION],
      ["org/apache/commons", "commons-lang3", COMMONS_LANG3_VERSION],
    ] as const) {
      const d = join(repo, group, artifact, version);
      await mkdir(d, { recursive: true });
      await writeFile(join(d, `${artifact}-${version}.jar`), "");
    }
    await mkdir(join(dir, "classes"), { recursive: true });
    await writeFile(join(dir, "classes", "A.class"), "");
    const result = await runPit(
      { dir, classesDir: join(dir, "classes"), testClassesDir: join(dir, "t"), dependencies: [] },
      { javaHome: jdk, localRepo: repo, suiteGreen: true, home: "/no-space" },
    );
    expect(result.status).toBe("not_run");
    expect("cause" in result).toBe(false);
  });

  it("gives Maven the quoted tmpdir in JAVA_TOOL_OPTIONS and removes it afterwards", async () => {
    const bin = await scratch("bin");
    const dir = await copyFixture("env-tool");
    const command = await script(
      bin,
      "mvn-env",
      'printf "%s\\n%s" "$JAVA_TOOL_OPTIONS" "$TMPDIR" > seen.txt',
    );
    await runMaven({ cwd: dir, args: ["test"], javaHome: "/jdk", timeoutMs: 20_000, command });
    const [options = "", tmp = ""] = (await readFile(join(dir, "seen.txt"), "utf8")).split("\n");
    expect(options).toBe(javaToolOptions(tmp));
    await expect(stat(tmp)).rejects.toThrow();
  });
});
