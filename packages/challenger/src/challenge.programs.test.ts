import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge } from "./challenge.js";
import { captureManifest, type Manifest } from "./manifest.js";
import type { MavenOptions, MavenResult, MavenRunner } from "./maven.js";
import type { BaselineProgram } from "./packaging.js";
import { PROGRAM_START_CHECK } from "./program-check.js";
import type { ProgramStart, StartOptions } from "./program-start.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import { copyFixture, fakeRunner, recordedXml } from "./test-support/fixture.js";

const result = (over: Partial<MavenResult> = {}): MavenResult => ({
  exitCode: 0,
  timedOut: false,
  durationMs: 5,
  reportFiles: [],
  results: {},
  outputTail: "",
  ...over,
});

const isPackaging = (options: MavenOptions): boolean => options.args.includes("-DskipTests");

/** A stored zip with one entry, the manifest. */
function jarWith(mainClass: string): Buffer {
  const name = Buffer.from("META-INF/MANIFEST.MF");
  const data = Buffer.from(`Manifest-Version: 1.0\r\nMain-Class: ${mainClass}\r\n\r\n`);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const body = Buffer.concat([local, name, data]);
  const directory = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, directory, end]);
}

const STARTED: ProgramStart = { status: "started" };
const exited = (cause: string): ProgramStart => ({
  status: "exited",
  exitCode: 1,
  cause,
  lines: [`Caused by: ${cause}: boom`],
});
const old = (start: ProgramStart): BaselineProgram[] => [
  { relative: "target/app-1.0.jar", mainClass: "demo.App", start },
];

describe("the program_start check in challenge", () => {
  let baseline: TestResults;
  let manifest: Manifest;

  beforeAll(async () => {
    baseline = readSurefireReports(await recordedXml());
    manifest = await captureManifest(await copyFixture("programs-baseline"), {
      emit: () => {},
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, baseline),
    });
  });

  /** Runs the Challenger on a module whose new build holds `app-2.0.jar` (unless `jar` is false). */
  const run = async (
    name: string,
    before: BaselineProgram[],
    starts: ProgramStart[],
    options: { jar?: boolean; packageResult?: MavenResult } = {},
  ) => {
    const dir = await copyFixture(name);
    if (options.jar !== false) {
      await mkdir(join(dir, "target"), { recursive: true });
      await writeFile(join(dir, "target", "app-2.0.jar"), jarWith("demo.App"));
    }
    const started: StartOptions[] = [];
    const sink = recordingSink();
    const runner: MavenRunner = async (o) =>
      isPackaging(o) ? (options.packageResult ?? result()) : fakeRunner(61, baseline)(o);
    const verdict = await challenge(manifest, dir, {
      emit: sink.emit,
      javaHome: "/jdk17",
      behaviour: false,
      runner,
      packageBefore: async () => ({ status: "passed", goal: "verify", programs: before }),
      startProgram: async (o) => {
        started.push(o);
        return starts[started.length - 1] ?? STARTED;
      },
    });
    const check = verdict.checks.find((c) => c.name === PROGRAM_START_CHECK);
    return { verdict, check, started, events: sink.events };
  };

  it("passes a program that starts on both, and says so in an event", async () => {
    const { verdict, check, started, events } = await run("programs-both", old(STARTED), [STARTED]);
    expect(verdict.ok).toBe(true);
    expect(check).toMatchObject({ status: "passed" });
    expect(check?.detail).toContain("started on Java 8");
    expect(started).toHaveLength(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "program_start_check",
        data: expect.objectContaining({ status: "passed" }),
      }),
    );
  });

  it("refuses a program that ends on the new side, after the second try", async () => {
    const bad = exited("java.lang.IllegalArgumentException");
    const { verdict, check, started } = await run("programs-worse", old(STARTED), [bad, bad]);
    expect(started).toHaveLength(2);
    expect(check?.status).toBe("failed");
    const refusals = verdict.ok ? [] : verdict.refusals;
    expect(refusals).toHaveLength(1);
    expect(refusals[0]?.reason).toBe("program_does_not_start");
    expect(refusals[0]?.evidence).toContain("Caused by: java.lang.IllegalArgumentException: boom");
    expect(refusals[0]?.evidence).toContain("Add-Opens");
  });

  it("does not refuse a program that is worse once and fine the second time", async () => {
    const { verdict, check, started } = await run("programs-flaky", old(STARTED), [
      exited("java.lang.IllegalStateException"),
      STARTED,
    ]);
    expect(started).toHaveLength(2);
    expect(verdict.ok).toBe(true);
    expect(check?.status).toBe("passed");
  });

  it("does not judge when both stop at the same place, and does not block the merge", async () => {
    const same = exited("java.lang.IllegalStateException");
    const { verdict, check, started } = await run("programs-same", old(same), [same]);
    expect(verdict.ok).toBe(true);
    expect(started).toHaveLength(1);
    expect(check?.status).toBe("not_run");
    expect(check?.cause).toBeUndefined();
    expect(check?.detail).toContain("was not seen");
    expect(check?.detail).toContain("Both stop at the same place");
  });

  it("is not run when the module has no program", async () => {
    const { verdict, check, started } = await run("programs-none", [], [], { jar: false });
    expect(verdict.ok).toBe(true);
    expect(check?.status).toBe("not_run");
    expect(started).toEqual([]);
  });

  it("starts nothing when the package check failed", async () => {
    const { verdict, check, started } = await run("programs-nopackage", old(STARTED), [], {
      packageResult: result({ exitCode: 1, outputTail: "[ERROR] boom" }),
    });
    expect(verdict.ok).toBe(false);
    expect(check?.status).toBe("not_run");
    expect(started).toEqual([]);
  });

  it("does not judge a program the new build no longer has", async () => {
    const { verdict, check, started } = await run("programs-gone", old(STARTED), [], {
      jar: false,
    });
    expect(verdict.ok).toBe(true);
    expect(started).toEqual([]);
    expect(check?.status).toBe("not_run");
    expect(check?.detail).toContain("no longer has it");
  });

  it("adds no check for a baseline stored without programs", async () => {
    const dir = await copyFixture("programs-old-baseline");
    const verdict = await challenge(manifest, dir, {
      emit: () => {},
      javaHome: "/jdk17",
      behaviour: false,
      runner: async (o) => (isPackaging(o) ? result() : fakeRunner(61, baseline)(o)),
      packageBefore: async () => ({ status: "passed", goal: "verify" }),
    });
    expect(verdict.checks.some((c) => c.name === PROGRAM_START_CHECK)).toBe(false);
  });
});
