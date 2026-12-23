/**
 * The wiring of `framework_reads_classes` and `libraries_read_classes` in `challenge`: a fake Maven
 * run puts a class that refers to Spring and ByteBuddy into the build and two fake jars onto the
 * resolved class path; fake probes answer.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge, classpathOfModule } from "./challenge.js";
import type { ReaderRunner } from "./class-reader.js";
import type { ProbeRunner } from "./framework-reader.js";
import { captureManifest, type Manifest } from "./manifest.js";
import type { MavenRunner } from "./maven.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import { fakeJar } from "./test-support/fake-jar.js";
import {
  classBytes,
  copyFixture,
  fakeRunner,
  recordedXml,
  scratch,
} from "./test-support/fixture.js";
import { outputFileOf } from "./test-support/harness.js";
import { CLASSPATH_OUTPUT, type WorkCopy } from "./workcopy.js";

let baseline: TestResults;
let manifest: Manifest;

beforeAll(async () => {
  baseline = readSurefireReports(await recordedXml());
  const dir = await copyFixture("baseline");
  manifest = await captureManifest(dir, {
    emit: recordingSink().emit,
    javaHome: "/jdk8",
    targetClassVersion: 61,
    runner: fakeRunner(52, baseline),
  });
});

/** A Maven run whose build holds an application class and whose class path holds two jars. */
async function runnerWithJars(): Promise<MavenRunner> {
  const jars = join(await scratch("jars"), "repo");
  await mkdir(jars, { recursive: true });
  const spring = join(jars, "spring-core-5.2.6.jar");
  const buddy = join(jars, "byte-buddy-1.10.18.jar");
  await writeFile(spring, fakeJar(["org/springframework/asm/ClassReader.class"]));
  await writeFile(buddy, fakeJar(["net/bytebuddy/utility/OpenedClassReader.class"]));
  const base = fakeRunner(61, baseline);
  return async (options) => {
    const result = await base(options);
    const app = join(options.cwd, "target", "classes", "demo", "App.class");
    await mkdir(dirname(app), { recursive: true });
    await writeFile(
      app,
      Buffer.concat([
        classBytes(61),
        Buffer.from(
          "Lorg/springframework/boot/autoconfigure/SpringBootApplication; net/bytebuddy/ByteBuddy",
        ),
      ]),
    );
    const out = outputFileOf(options);
    if (out !== undefined) {
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, [spring, buddy].join(delimiter));
    }
    return result;
  };
}

const withBehaviour = (): Manifest => ({
  ...manifest,
  behaviour: {
    seed: 1,
    goldenNotRun: "not measured here",
    pit: { status: "not_run", reason: "not measured here" },
    oldClasspath: [],
    sources: {},
  },
});

const says =
  (stdout: string): ProbeRunner & ReaderRunner =>
  async () => ({ stdout, stderr: "", code: 0, timedOut: false });

async function run(probe: ProbeRunner, readerProbe: ReaderRunner, behaviour?: false) {
  const dir = await copyFixture("probes");
  const sink = recordingSink();
  const verdict = await challenge(withBehaviour(), dir, {
    emit: sink.emit,
    javaHome: "/jdk17",
    oldJavaHome: "/jdk8",
    runner: await runnerWithJars(),
    probe,
    readerProbe,
    ...(behaviour === undefined ? {} : { behaviour }),
  });
  return { verdict, sink };
}

const find = (v: Awaited<ReturnType<typeof run>>["verdict"], name: string) =>
  v.checks.find((c) => c.name === name);

describe("classpathOfModule", () => {
  /** A root copy whose one Maven run wrote the class path file of `sub` only. */
  async function rootCopy(): Promise<WorkCopy> {
    const dir = await scratch("root-copy");
    const file = join(dir, "sub", ...CLASSPATH_OUTPUT.split("/"));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, ["/m2/a.jar", "/m2/b.jar"].join(delimiter));
    return {
      dir,
      classesDir: join(dir, "target", "classes"),
      testClassesDir: "",
      dependencies: [],
    };
  }

  async function calls(copy: WorkCopy | undefined, moduleDir: string) {
    const worktree = await copyFixture("probes");
    let mavenRuns = 0;
    const base = await runnerWithJars();
    const classpathOf = classpathOfModule(
      copy,
      worktree,
      {
        emit: recordingSink().emit,
        javaHome: "/jdk17",
        oldJavaHome: "/jdk8",
        runner: async (options) => {
          mavenRuns++;
          return base(options);
        },
      },
      "/jdk17",
      "new-framework",
    );
    return { classpath: await classpathOf(moduleDir), mavenRuns: () => mavenRuns };
  }

  it("reads the class path of a part from the root's copy and does not call Maven", async () => {
    const r = await calls(await rootCopy(), "sub");
    expect(r.classpath).toEqual(["/m2/a.jar", "/m2/b.jar"]);
    expect(r.mavenRuns()).toBe(0);
  });

  it("falls back to a copy of the part when the root's copy has no such file", async () => {
    const r = await calls(await rootCopy(), ".");
    expect(r.classpath).toHaveLength(2);
    expect(r.mavenRuns()).toBeGreaterThan(0);
  });

  it("falls back to a copy of the part when there is no root copy", async () => {
    const r = await calls(undefined, ".");
    expect(r.classpath).toHaveLength(2);
    expect(r.mavenRuns()).toBeGreaterThan(0);
  });
});

describe("challenge with the probe checks", () => {
  it("adds both checks as passed", async () => {
    const { verdict } = await run(says("read ok\ngenerate ok\n"), says("result ok\n"));
    expect(find(verdict, "framework_reads_classes")?.status).toBe("passed");
    expect(find(verdict, "libraries_read_classes")?.status).toBe("passed");
    expect(verdict.ok).toBe(true);
  });

  it("refuses with both reasons", async () => {
    const { verdict } = await run(
      says("read fail Unsupported class file major version 61\ngenerate ok\n"),
      says("result fail Unsupported class file major version 61\n"),
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? [] : verdict.refusals.map((r) => r.reason)).toEqual([
      "framework_too_old",
      "class_reader_too_old",
    ]);
    expect(find(verdict, "framework_reads_classes")?.status).toBe("failed");
  });

  it("says not_run, never a refusal, when the probes do not answer", async () => {
    const { verdict } = await run(says(""), says(""));
    expect(find(verdict, "framework_reads_classes")?.status).toBe("not_run");
    expect(find(verdict, "libraries_read_classes")?.cause).toBe("environment");
    expect(verdict.ok).toBe(true);
  });

  it("does not run them when the behaviour checks are off", async () => {
    const { verdict } = await run(says("read fail x\ngenerate ok\n"), says("result fail x"), false);
    expect(find(verdict, "framework_reads_classes")).toBeUndefined();
    expect(find(verdict, "libraries_read_classes")).toBeUndefined();
  });
});
