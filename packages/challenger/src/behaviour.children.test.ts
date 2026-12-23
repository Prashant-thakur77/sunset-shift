import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import {
  type BehaviourBaseline,
  captureBehaviour,
  challengeBehaviour,
  remeasureBehaviour,
  remeasureParts,
} from "./behaviour.js";
import { NO_CLASSES_REASON, PARENT_PIT_DETAIL } from "./children.js";
import type { EntryPoint, HarnessRunner } from "./jvm.js";
import { scratch } from "./test-support/fixture.js";
import {
  classFile,
  classpathRunner,
  fakeHarness,
  type Impl,
  writeClass,
} from "./test-support/harness.js";

const CALC = "com.example.calc.Calculator";
const ADD = `${CALC}#add(int,int)`;
const POINTS: EntryPoint[] = [{ id: ADD, params: ["int", "int"] }];
const good: Record<string, Impl> = { [ADD]: (a) => Number(a[0] ?? "0") + Number(a[1] ?? "0") };
const bad: Record<string, Impl> = { [ADD]: (a) => Number(a[0] ?? "0") - Number(a[1] ?? "0") };

const pom = (artifact: string, extra: string, parent = ""): string =>
  `<project><modelVersion>4.0.0</modelVersion>${parent}<groupId>g</groupId><artifactId>${artifact}</artifactId><version>1</version>${extra}</project>`;
const SRC = join("src", "main", "java", "com", "example", "calc");
const parentRef = `<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version></parent>`;

/** A parent with the children `a`, `b` (level from the parent) and `c` (its own level). */
async function parentTree(name: string, withClasses = true): Promise<string> {
  const dir = join(await scratch(name), "parent dir");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "pom.xml"),
    pom(
      "parent",
      "<packaging>pom</packaging><properties><maven.compiler.release>17</maven.compiler.release></properties><modules><module>a</module><module>b</module><module>c</module></modules>",
    ),
  );
  for (const child of ["a", "b", "c"]) {
    const own =
      child === "c"
        ? "<properties><maven.compiler.release>11</maven.compiler.release></properties>"
        : "";
    await mkdir(join(dir, child, SRC), { recursive: true });
    await writeFile(join(dir, child, "pom.xml"), pom(child, own, parentRef));
    await writeFile(join(dir, child, SRC, "Calculator.java"), `class ${child} {}`);
    if (withClasses)
      await writeClass(
        join(dir, child, "target", "classes"),
        "com/example/calc/Calculator",
        classFile("com/example/calc/Calculator"),
      );
  }
  return dir;
}

/** Runs the old impls on the old JDK; the new build of module `b` gives a changed value. */
const splitHarness = (points: EntryPoint[], breakB: boolean): HarnessRunner => {
  const fine = fakeHarness(points, (jdk) => (jdk === "/jdk8" ? good : good));
  const broken = fakeHarness(points, (jdk) => (jdk === "/jdk8" ? good : bad));
  return {
    list: (side, classes) => fine.list(side, classes),
    call: (side, calls) =>
      breakB && side.javaHome === "/jdk17" && side.classpath[0]?.includes(`${join("b", "target")}`)
        ? broken.call(side, calls)
        : fine.call(side, calls),
  };
};

const capture = (dir: string, harness: HarnessRunner, extra: object = {}) =>
  captureBehaviour(dir, {
    javaHome: "/jdk8",
    suiteGreen: true,
    runner: classpathRunner,
    harness,
    emit: () => {},
    ...extra,
  });

describe("behaviour of a parent", () => {
  it("records both children, leaves out one with its own level, and refuses a change naming it", async () => {
    const dir = await parentTree("parent-two");
    const baseline = await capture(dir, splitHarness(POINTS, false));
    expect(Object.keys(baseline.children ?? {})).toEqual(["a", "b"]);
    expect(baseline.children?.a?.golden?.calls.length).toBeGreaterThan(0);
    expect(baseline.pit).toEqual({ status: "not_run", reason: PARENT_PIT_DETAIL });

    const after = await parentTree("parent-two-new");
    const events: string[] = [];
    const result = await challengeBehaviour(baseline, after, {
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      runner: classpathRunner,
      harness: splitHarness(POINTS, true),
      emit: (kind) => events.push(kind),
    });
    const golden = result.checks.find((c) => c.name === "golden");
    expect(golden?.status).toBe("failed");
    expect(result.refusals.length).toBeGreaterThan(0);
    for (const r of result.refusals) expect(r.evidence.startsWith("b: ")).toBe(true);
    const pit = result.checks.find((c) => c.name === "pit");
    expect(pit?.status).toBe("not_run");
    expect(pit?.detail).toBe(PARENT_PIT_DETAIL);
  });

  it("passes when no child changed, and fuzzes a changed child", async () => {
    const dir = await parentTree("parent-same");
    const baseline = await capture(dir, splitHarness(POINTS, false));
    const after = await parentTree("parent-same-new");
    await writeFile(join(after, "a", SRC, "Calculator.java"), "class a { int changed; }");
    const result = await challengeBehaviour(baseline, after, {
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      runner: classpathRunner,
      harness: splitHarness(POINTS, false),
      emit: () => {},
    });
    expect(result.refusals).toEqual([]);
    expect(result.checks.find((c) => c.name === "golden")?.status).toBe("passed");
    const fuzz = result.checks.find((c) => c.name === "fuzz");
    expect(fuzz?.status).toBe("passed");
    expect(fuzz?.detail).toContain("a: ");
  });

  it("is not_run, with its reason, when no child has an entry point", async () => {
    const dir = await parentTree("parent-none");
    const baseline = await capture(dir, splitHarness([], false));
    const after = await parentTree("parent-none-new");
    const result = await challengeBehaviour(baseline, after, {
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      runner: classpathRunner,
      harness: splitHarness([], false),
      emit: () => {},
    });
    const golden = result.checks.find((c) => c.name === "golden");
    expect(result.refusals).toEqual([]);
    expect(golden?.status).toBe("not_run");
    expect(golden?.detail).toContain("no entry point to call");
    expect(result.checks.find((c) => c.name === "fuzz")?.status).toBe("not_run");
  });

  it("lists the children not reached within the time limit", async () => {
    const dir = await parentTree("parent-limit");
    const baseline = await capture(dir, splitHarness(POINTS, false));
    let t = 0;
    const after = await parentTree("parent-limit-new");
    const result = await challengeBehaviour(baseline, after, {
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      runner: classpathRunner,
      harness: splitHarness(POINTS, false),
      emit: () => {},
      goldenLimitMs: 1000,
      clock: () => (t += 1500),
    });
    const golden = result.checks.find((c) => c.name === "golden");
    expect(golden?.detail).toContain("not checked: b (time limit");
    expect(golden?.detail).toContain("1 of 2 modules");
  });

  it("lists children that were not recorded for want of the time limit", async () => {
    const dir = await parentTree("parent-capture-limit");
    let t = 0;
    const baseline = await capture(dir, splitHarness(POINTS, false), {
      goldenLimitMs: 1000,
      clock: () => (t += 1500),
    });
    expect(baseline.children?.b?.goldenNotRun).toContain("time limit");
    expect(baseline.children?.b?.golden).toBeUndefined();
  });

  it("records a child whose class path cannot be read as not run", async () => {
    const dir = await parentTree("parent-bad-classpath");
    const events: JsonObject[] = [];
    const baseline = await capture(dir, splitHarness(POINTS, false), {
      runner: async (o: Parameters<typeof classpathRunner>[0]) =>
        o.args.includes("-pl")
          ? { ...(await classpathRunner(o)), exitCode: 1, outputTail: "boom" }
          : classpathRunner(o),
      emit: (_kind: string, data: JsonObject) => events.push(data),
    });
    expect(baseline.children?.a?.goldenNotRun).toContain("could not be read");
  });

  it("keeps a parent with no module below it, and records no module without classes", async () => {
    const dir = await parentTree("parent-no-classes", false);
    const baseline = await capture(dir, splitHarness(POINTS, false));
    expect(baseline.children).toEqual({});
  });
});

describe("measuring a parent's baseline again", () => {
  const old = (over: Partial<BehaviourBaseline> = {}): BehaviourBaseline => ({
    seed: 1,
    golden: {
      seed: 1,
      entryPoints: [],
      calls: [],
      unstable: [],
      unstableEntryPoints: [],
      skipped: [],
      timedOut: [],
      isolated: true,
    },
    pit: { status: "not_run", reason: NO_CLASSES_REASON },
    oldClasspath: [],
    sources: {},
    ...over,
  });

  it("measures an old baseline of a parent again, not one of a plain module", () => {
    expect(remeasureParts(old())).toEqual(["children"]);
    expect(remeasureParts(old({ children: {} }))).toEqual([]);
    const plain = old();
    if (plain.golden) plain.golden.calls = [{ key: "k|0", id: "k", args: [], out: "returns 1" }];
    expect(remeasureParts(plain)).toEqual([]);
    expect(remeasureParts(old({ pit: { status: "ran" } as never }))).toEqual([]);
  });

  it("fills in the children of an old parent baseline", async () => {
    const dir = await parentTree("parent-remeasure");
    const result = await remeasureBehaviour(dir, old(), {
      javaHome: "/jdk8",
      suiteGreen: true,
      runner: classpathRunner,
      harness: splitHarness(POINTS, false),
      emit: () => {},
    });
    expect(result.filled).toEqual(["children"]);
    expect(Object.keys(result.baseline.children ?? {})).toEqual(["a", "b"]);
    expect(remeasureParts(result.baseline)).toEqual([]);
  });
});
