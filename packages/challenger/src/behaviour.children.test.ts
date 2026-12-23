import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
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
import { fakeHarness, type Impl, treeRunner } from "./test-support/harness.js";

const CLS = "com/example/calc/Calculator";
const ADD = "com.example.calc.Calculator#add(int,int)";
const POINTS: EntryPoint[] = [{ id: ADD, params: ["int", "int"] }];
const good: Record<string, Impl> = { [ADD]: (a) => Number(a[0] ?? "0") + Number(a[1] ?? "0") };
const bad: Record<string, Impl> = { [ADD]: (a) => Number(a[0] ?? "0") - Number(a[1] ?? "0") };

const pom = (artifact: string, extra: string, parent = ""): string =>
  `<project><modelVersion>4.0.0</modelVersion>${parent}<groupId>g</groupId><artifactId>${artifact}</artifactId><version>1</version>${extra}</project>`;
const SRC = join("src", "main", "java", "com", "example", "calc");
const parentRef =
  "<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version></parent>";

/** A parent with the children `names`; the child `c` has a Java level of its own. */
async function parentTree(name: string, names = ["a", "b", "c"]): Promise<string> {
  const dir = join(await scratch(name), "parent dir");
  await mkdir(dir, { recursive: true });
  const modules = names.map((n) => `<module>${n}</module>`).join("");
  await writeFile(
    join(dir, "pom.xml"),
    pom(
      "parent",
      `<packaging>pom</packaging><properties><maven.compiler.release>17</maven.compiler.release></properties><modules>${modules}</modules>`,
    ),
  );
  for (const child of names) {
    const own =
      child === "c"
        ? "<properties><maven.compiler.release>11</maven.compiler.release></properties>"
        : "";
    await mkdir(join(dir, child, SRC), { recursive: true });
    await writeFile(join(dir, child, "pom.xml"), pom(child, own, parentRef));
    await writeFile(join(dir, child, SRC, "Calculator.java"), `class ${child} {}`);
  }
  return dir;
}

/** A Maven runner that builds the children `names` (with classes unless `classes` is false). */
const runnerFor = (names = ["a", "b", "c"], classes = true, deps: Record<string, string[]> = {}) =>
  treeRunner(Object.fromEntries([[".", []], ...names.map((n) => [n, classes ? [CLS] : []])]), deps);

/** Fails a call whose class path names a folder that is not there, as a JVM would. */
const strict = (inner: HarnessRunner): HarnessRunner => ({
  list: (side, classes) => inner.list(side, classes),
  call: async (side, calls) => {
    for (const entry of side.classpath)
      if (!existsSync(entry)) throw new Error(`class path entry is missing: ${entry}`);
    return inner.call(side, calls);
  },
});

/** The old build gives `good`; the new one gives `breaks` for the module whose folder is named. */
const splitHarness = (points: EntryPoint[], breaks?: string): HarnessRunner => {
  const fine = fakeHarness(points, () => good);
  const broken = fakeHarness(points, () => bad);
  return strict({
    list: (side, classes) => fine.list(side, classes),
    call: (side, calls) =>
      breaks !== undefined &&
      side.javaHome === "/jdk17" &&
      side.classpath[0]?.includes(`${sep}${breaks}${sep}target`)
        ? broken.call(side, calls)
        : fine.call(side, calls),
  });
};

const capture = (dir: string, harness: HarnessRunner, extra: object = {}) =>
  captureBehaviour(dir, {
    javaHome: "/jdk8",
    suiteGreen: true,
    runner: runnerFor(),
    harness,
    emit: () => {},
    ...extra,
  });

const challenge = (baseline: BehaviourBaseline, dir: string, harness: HarnessRunner, extra = {}) =>
  challengeBehaviour(baseline, dir, {
    javaHome: "/jdk17",
    oldJavaHome: "/jdk8",
    runner: runnerFor(),
    harness,
    emit: () => {},
    ...extra,
  });

describe("behaviour of a parent", () => {
  it("records every child, also one with its own level, and refuses a change naming it", async () => {
    const dir = await parentTree("parent-two");
    const baseline = await capture(dir, splitHarness(POINTS));
    expect(Object.keys(baseline.children ?? {})).toEqual(["a", "b", "c"]);
    expect(baseline.children?.c?.ownLevel).toBe(true);
    expect(baseline.children?.a?.golden?.calls.length).toBeGreaterThan(0);
    expect(baseline.pit).toEqual({ status: "not_run", reason: PARENT_PIT_DETAIL });

    const result = await challenge(
      baseline,
      await parentTree("parent-two-new"),
      splitHarness(POINTS, "b"),
    );
    expect(result.checks.find((c) => c.name === "golden")?.status).toBe("failed");
    expect(result.refusals.length).toBeGreaterThan(0);
    for (const r of result.refusals) expect(r.evidence.startsWith("b: ")).toBe(true);
    const pit = result.checks.find((c) => c.name === "pit");
    expect(pit?.status).toBe("not_run");
    expect(pit?.detail).toBe(PARENT_PIT_DETAIL);
  });

  it("passes when no child changed, and fuzzes both children with their classes in place", async () => {
    const dir = await parentTree("parent-same");
    const baseline = await capture(dir, splitHarness(POINTS));
    const after = await parentTree("parent-same-new");
    for (const child of ["a", "b"])
      await writeFile(join(after, child, SRC, "Calculator.java"), `class ${child} { int x; }`);
    const result = await challenge(baseline, after, splitHarness(POINTS));
    expect(result.refusals).toEqual([]);
    expect(result.checks.find((c) => c.name === "golden")?.status).toBe("passed");
    const fuzz = result.checks.find((c) => c.name === "fuzz");
    expect(fuzz?.status).toBe("passed");
    expect(fuzz?.detail).toContain("a: ");
    expect(fuzz?.detail).toContain("b: ");
  });

  it("is not_run, with its reason, when no child has an entry point", async () => {
    const dir = await parentTree("parent-none");
    const baseline = await capture(dir, splitHarness([]));
    const result = await challenge(baseline, await parentTree("parent-none-new"), splitHarness([]));
    const golden = result.checks.find((c) => c.name === "golden");
    expect(result.refusals).toEqual([]);
    expect(golden?.status).toBe("not_run");
    expect(golden?.detail).toContain("no entry point to call");
    expect(result.checks.find((c) => c.name === "fuzz")?.status).toBe("not_run");
  });

  it("lists the children not reached within the time limit", async () => {
    const baseline = await capture(await parentTree("parent-limit"), splitHarness(POINTS));
    let t = 0;
    const result = await challenge(
      baseline,
      await parentTree("parent-limit-new"),
      splitHarness(POINTS),
      {
        goldenLimitMs: 500,
        clock: () => (t += 1500),
      },
    );
    const golden = result.checks.find((c) => c.name === "golden");
    expect(golden?.detail).toContain("not checked: b (time limit");
    expect(golden?.detail).toContain("1 of 2 modules");
  });

  it("lists children that were not recorded for want of the time limit", async () => {
    let t = 0;
    const baseline = await capture(await parentTree("parent-capture-limit"), splitHarness(POINTS), {
      goldenLimitMs: 500,
      clock: () => (t += 1500),
    });
    expect(baseline.children?.b?.goldenNotRun).toContain("time limit");
    expect(baseline.children?.b?.golden).toBeUndefined();
  });

  it("checks only the module whose class path cannot be read", async () => {
    const dir = await parentTree("parent-bad-classpath");
    const events: string[] = [];
    const inner = runnerFor();
    const baseline = await capture(dir, splitHarness(POINTS), {
      emit: (kind: string) => events.push(kind),
      // Maven wrote no class path file for `a`.
      runner: async (o: Parameters<typeof inner>[0]) => {
        const r = await inner(o);
        await import("node:fs/promises").then((fs) =>
          fs.rm(join(o.cwd, "a", "target", "sunset-classpath.txt"), { force: true }),
        );
        return r;
      },
    });
    expect(baseline.children?.a?.goldenNotRun).toContain("could not be read");
    expect(baseline.children?.b?.golden).toBeDefined();
    expect(events).toContain("behaviour_capture_failed");
  });

  it("keeps a parent with no module below it, and records no module without classes", async () => {
    const dir = await parentTree("parent-no-classes");
    const baseline = await capture(dir, splitHarness(POINTS), {
      runner: runnerFor(["a", "b", "c"], false),
    });
    expect(baseline.children).toEqual({});
  });
});

/** The new build gives `bad` for `breaks`, throws for `crashes` (from its `after`-th call on). */
const crashing = (breaks: string, crashes: string, after = 0): HarnessRunner => {
  const fine = fakeHarness(POINTS, () => good);
  const broken = fakeHarness(POINTS, () => bad);
  let seen = 0;
  const at = (side: { javaHome: string; classpath: string[] }, name: string) =>
    side.javaHome === "/jdk17" && side.classpath[0]?.includes(`${sep}${name}${sep}target`);
  return strict({
    list: (side, classes) => fine.list(side, classes),
    call: async (side, calls) => {
      if (at(side, crashes) && seen++ >= after) throw new Error("harness crashed");
      return at(side, breaks) ? broken.call(side, calls) : fine.call(side, calls);
    },
  });
};

/** Replaces the class folder of module `a` by a file, as an unreadable class file would be. */
const damaged = (inner: ReturnType<typeof runnerFor>) => async (o: Parameters<typeof inner>[0]) => {
  const r = await inner(o);
  const fs = await import("node:fs/promises");
  await fs.rm(join(o.cwd, "a", "target", "classes"), { recursive: true, force: true });
  await fs.writeFile(join(o.cwd, "a", "target", "classes"), "x");
  return r;
};

describe("no module below a parent is left out in silence", () => {
  it("keeps the refusals of a when b crashes the harness, and says b was not checked", async () => {
    const baseline = await capture(await parentTree("silent-crash"), splitHarness(POINTS));
    const events: string[] = [];
    const result = await challenge(
      baseline,
      await parentTree("silent-crash-new"),
      crashing("a", "b"),
      { emit: (kind: string) => events.push(kind) },
    );
    const golden = result.checks.find((c) => c.name === "golden");
    expect(golden?.status).toBe("failed");
    expect(result.refusals.some((r) => r.evidence.startsWith("a: "))).toBe(true);
    expect(golden?.detail).toContain("not checked: b (harness crashed)");
    expect(events).toContain("child_not_run");
  });

  it("lists a fuzz crash of one module and still fuzzes the others", async () => {
    const baseline = await capture(await parentTree("silent-fuzz"), splitHarness(POINTS));
    const after = await parentTree("silent-fuzz-new");
    for (const child of ["a", "b"])
      await writeFile(join(after, child, SRC, "Calculator.java"), `class ${child} { int x; }`);
    const result = await challenge(baseline, after, crashing("none", "a", 1));
    const fuzz = result.checks.find((c) => c.name === "fuzz");
    expect(fuzz?.detail).toContain("not checked: a (harness crashed)");
    expect(fuzz?.detail).toContain("b: ");
  });

  it("records a module with its own level, names it when unchanged, compares it when changed", async () => {
    const dir = await parentTree("silent-level");
    const pomFile = join(dir, "pom.xml");
    const { readFile } = await import("node:fs/promises");
    await writeFile(
      pomFile,
      (await readFile(pomFile, "utf8")).replace("</modules>", "<module>ghost</module></modules>"),
    );
    const baseline = await capture(dir, splitHarness(POINTS));
    expect(baseline.children?.c?.pom).toBeDefined();
    expect(baseline.childProblems?.length).toBeGreaterThan(0);
    const same = await challenge(
      baseline,
      await parentTree("silent-level-new"),
      splitHarness(POINTS),
    );
    const detail = same.checks.find((c) => c.name === "golden")?.detail ?? "";
    expect(detail).toContain("not compared, unchanged and with a Java level of its own: c");
    expect(detail).toContain("not checked:");
    expect(detail).toContain("ghost");
    const changed = await parentTree("silent-level-new2");
    await writeFile(join(changed, "c", SRC, "Calculator.java"), "class c { int y; }");
    const result = await challenge(baseline, changed, splitHarness(POINTS, "c"));
    expect(result.refusals.some((r) => r.evidence.startsWith("c: "))).toBe(true);
  });

  it("is not_run when every recorded call timed out", async () => {
    const loop = fakeHarness(POINTS, () => ({ [ADD]: () => "loop" }));
    const baseline = await capture(await parentTree("silent-loop"), strict(loop));
    const result = await challenge(baseline, await parentTree("silent-loop-new"), strict(loop));
    expect(result.checks.find((c) => c.name === "golden")?.status).toBe("not_run");
  });

  it("does not take an unreadable class file for no classes", async () => {
    const inner = runnerFor();
    const baseline = await capture(await parentTree("silent-unreadable"), splitHarness(POINTS), {
      runner: damaged(inner),
    });
    expect(baseline.children?.a?.goldenNotRun).toBeDefined();
    expect(baseline.children?.b?.golden).toBeDefined();
  });

  it("marks a child lost to the machine and measures only it again", async () => {
    const inner = runnerFor();
    const dir = await parentTree("silent-machine");
    const baseline = await capture(dir, splitHarness(POINTS), {
      runner: async (o: Parameters<typeof inner>[0]) => {
        const r = await inner(o);
        await import("node:fs/promises").then((fs) =>
          fs.rm(join(o.cwd, "a", "target", "sunset-classpath.txt"), { force: true }),
        );
        return r;
      },
    });
    expect(baseline.children?.a?.goldenNotRunCause).toBe("environment");
    expect(remeasureParts(baseline)).toEqual(["children"]);
    const recorded: string[] = [];
    const result = await remeasureBehaviour(dir, baseline, {
      javaHome: "/jdk8",
      suiteGreen: true,
      runner: runnerFor(),
      harness: splitHarness(POINTS),
      emit: (kind: string, data: { path?: unknown }) => {
        if (kind === "child_recorded") recorded.push(String(data.path));
      },
    });
    expect(result.filled).toEqual(["children"]);
    expect(recorded).toEqual(["a"]);
    expect(result.baseline.children?.a?.golden).toBeDefined();
    expect(result.baseline.children?.b).toEqual(baseline.children?.b);
  });
});

describe("modules that depend on each other", () => {
  const names = ["lib", "app"];
  const deps = { app: ["lib"] };

  it("compares and fuzzes both, with the sibling's classes kept for the old side", async () => {
    const run = () => runnerFor(names, true, deps);
    const baseline = await capture(await parentTree("dep-old", names), splitHarness(POINTS), {
      runner: run(),
    });
    const app = baseline.children?.app;
    const lib = baseline.children?.lib;
    expect(app?.golden?.calls.length).toBeGreaterThan(0);
    // The class path names the kept folder of `lib`, never the work copy; `lib` is kept once.
    expect(app?.oldClasspath).toEqual([lib?.oldClasses?.path]);
    expect(app?.oldLibraries).toEqual([lib?.oldClasses]);
    for (const p of app?.oldClasspath ?? []) expect(p.includes(`${sep}pit${sep}`)).toBe(false);

    const after = await parentTree("dep-new", names);
    for (const n of names)
      await writeFile(join(after, n, SRC, "Calculator.java"), `class ${n} { int x; }`);
    const result = await challenge(baseline, after, splitHarness(POINTS), { runner: run() });
    expect(result.refusals).toEqual([]);
    expect(result.checks.find((c) => c.name === "golden")?.status).toBe("passed");
    const fuzz = result.checks.find((c) => c.name === "fuzz");
    expect(fuzz?.status).toBe("passed");
    expect(fuzz?.detail).toContain("lib: ");
    expect(fuzz?.detail).toContain("app: ");
  });

  it("refuses a change in the library, naming it", async () => {
    const run = () => runnerFor(names, true, deps);
    const baseline = await capture(await parentTree("dep-old2", names), splitHarness(POINTS), {
      runner: run(),
    });
    const result = await challenge(
      baseline,
      await parentTree("dep-new2", names),
      splitHarness(POINTS, "lib"),
      {
        runner: run(),
      },
    );
    expect(result.refusals.some((r) => r.evidence.startsWith("lib: "))).toBe(true);
  });

  it("runs Maven as often for 5 children as for 2", async () => {
    const count = async (n: number): Promise<number> => {
      const kids = Array.from({ length: n }, (_, i) => `k${i}`);
      const runner = runnerFor(kids);
      const dir = await parentTree(`count-${n}`, kids);
      await capture(dir, splitHarness(POINTS), { runner });
      return runner.calls.length;
    };
    expect(await count(5)).toBe(await count(2));
  });

  it("refuses a kept sibling whose files changed", async () => {
    const run = () => runnerFor(names, true, deps);
    const baseline = await capture(await parentTree("dep-old3", names), splitHarness(POINTS), {
      runner: run(),
    });
    const kept = baseline.children?.lib?.oldClasses?.path ?? "";
    await writeFile(join(kept, "extra.class"), "x");
    const events: string[] = [];
    await challenge(baseline, await parentTree("dep-new3", names), splitHarness(POINTS), {
      runner: run(),
      emit: (kind: string) => events.push(kind),
    });
    expect(events).toContain("golden_confirm_unavailable");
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
      runner: runnerFor(),
      harness: splitHarness(POINTS),
      emit: () => {},
    });
    expect(result.filled).toEqual(["children"]);
    expect(Object.keys(result.baseline.children ?? {})).toEqual(["a", "b", "c"]);
    expect(remeasureParts(result.baseline)).toEqual([]);
  });
});
