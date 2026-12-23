import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { JsonObject } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import {
  captureBehaviour,
  challengeBehaviour,
  changedClasses,
  fromMachine,
  remeasureBehaviour,
  remeasureParts,
} from "./behaviour.js";
import { forbiddenReferences, readClassRefs, taintedClasses } from "./classfile.js";
import { fuzz } from "./fuzz.js";
import { compareGolden, recordGolden } from "./golden.js";
import { guardFailure, jdkMajor, outcomeText, securityManagerFlags } from "./jvm.js";
import { captureManifest } from "./manifest.js";
import {
  comparePit,
  lostSuspected,
  type PitBaseline,
  parseMutationReport,
  parseMutations,
  pitJars,
  pitSlot,
  runPit,
} from "./pit.js";
import { recordingSink } from "./recording-sink.js";
import { scratch } from "./test-support/fixture.js";
import {
  classFile,
  classpathRunner,
  fakeHarness,
  type Impl,
  writeClass,
} from "./test-support/harness.js";
import {
  boundaryValues,
  fits,
  generateInputs,
  seededRandom,
  shrinkInput,
  type Value,
} from "./values.js";
import { FRONTEND_SKIPS, prepareWorkCopy } from "./workcopy.js";

const CALC = "com.example.calc.Calculator";
const POINTS = [
  { id: `${CALC}#add(int,int)`, params: ["int", "int"] },
  { id: `${CALC}#isEven(int)`, params: ["int"] },
  { id: `${CALC}#now()`, params: [] },
  { id: "com.example.calc.Files#read(java.lang.String)", params: ["java.lang.String"] },
];
const n = (v: Value): number => Number(v);
let clock = 0;
const oldImpls: Record<string, Impl> = {
  [`${CALC}#add(int,int)`]: (a) => (n(a[0] ?? "0") + n(a[1] ?? "0")) | 0,
  [`${CALC}#isEven(int)`]: (a) => n(a[0] ?? "0") % 2 === 0,
  [`${CALC}#now()`]: () => clock++,
};

/** A module dir with built classes: Calculator and Files, which reaches java.io.File. */
async function moduleDir(name: string, source = "class Calculator {}"): Promise<string> {
  const dir = join(await scratch(name), "java8 module");
  const classes = join(dir, "target", "classes");
  await writeClass(
    classes,
    "com/example/calc/Calculator",
    classFile("com/example/calc/Calculator"),
  );
  await writeClass(
    classes,
    "com/example/calc/Files",
    classFile("com/example/calc/Files", ["java/io/FileReader"]),
  );
  await mkdir(join(dir, "src", "main", "java", "com", "example", "calc"), { recursive: true });
  await writeFile(
    join(dir, "src", "main", "java", "com", "example", "calc", "Calculator.java"),
    source,
  );
  await writeFile(join(dir, "pom.xml"), "<project/>");
  return dir;
}

/** An empty Maven repository beside `moduleDir(...)`, so no test reads the machine's own. */
async function emptyRepo(moduleDir: string): Promise<string> {
  const repo = join(dirname(moduleDir), "m2");
  await mkdir(repo, { recursive: true });
  return repo;
}

const harnessFor = (newImpls: Record<string, Impl>) =>
  fakeHarness(POINTS, (javaHome) => (javaHome === "/jdk8" ? oldImpls : newImpls));

describe("class file reader", () => {
  it("reads classes and member references and finds forbidden ones transitively", () => {
    const a = readClassRefs(
      classFile("p/A", ["p/B", "[Ljava/lang/String;"], ["java/lang/System#exit"]),
    );
    expect(a.name).toBe("p.A");
    expect(a.classes).toContain("java.lang.String");
    expect(forbiddenReferences(a)).toEqual(["java.lang.System#exit"]);
    const b = readClassRefs(classFile("p/B", ["java/net/Socket"]));
    const c = readClassRefs(classFile("p/C", ["p/B"]));
    const d = readClassRefs(classFile("p/D", [], ["java/lang/System#currentTimeMillis"]));
    const tainted = taintedClasses([a, b, c, d]);
    expect(tainted.get("p.C")).toEqual(["java.net.Socket (via p.B)"]);
    expect(tainted.has("p.D")).toBe(false);
    expect(() => readClassRefs(Uint8Array.from([1, 2, 3]))).toThrow("not a class file");
    expect(() =>
      readClassRefs(Uint8Array.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 52, 0, 3, 99])),
    ).toThrow("tag 99");
  });
});

describe("values", () => {
  it("is seeded, has boundaries and checks proposals", () => {
    expect(generateInputs(["int", "java.lang.String"], 7, 5)).toEqual(
      generateInputs(["int", "java.lang.String"], 7, 5),
    );
    expect(seededRandom(1)()).not.toBe(seededRandom(2)());
    expect(boundaryValues("int")).toContain("-2147483648");
    expect(boundaryValues("java.lang.Integer")).toContain(null);
    expect(boundaryValues("list:java.lang.String")).toContainEqual([]);
    expect(boundaryValues("enum:p.E:A|B")).toEqual(["A", "B", null]);
    const all = [
      "int",
      "long",
      "byte",
      "short",
      "char",
      "boolean",
      "double",
      "float",
      "java.lang.String",
      "double[]",
      "list:java.lang.Long",
      "enum:p.E:A|B",
    ];
    for (const row of generateInputs(all, 3, 40))
      for (const [i, t] of all.entries())
        expect(fits(t, row[i] ?? null), `${t} ${JSON.stringify(row[i])}`).toBe(true);
    expect(fits("int", "2147483648")).toBe(false);
    expect(fits("int", null)).toBe(false);
    expect(fits("char", "ab")).toBe(false);
    expect(fits("double", "x")).toBe(false);
    expect(fits("int[]", ["1", "x"])).toBe(false);
    expect(() => generateInputs(["java.util.Date"], 1, 1)).toThrow("unsupported");
  });

  it("shrinks towards zero, shorter text and shorter lists", () => {
    expect(shrinkInput(["int"], ["12"])).toEqual([["6"], ["11"]]);
    expect(shrinkInput(["int"], ["0"])).toEqual([]);
    expect(shrinkInput(["java.lang.String"], ["Xyz"])).toEqual([["X"], ["yz"], ["xyz"]]);
    expect(shrinkInput(["double"], ["7.5"])).toEqual([["3"], ["7"]]);
    expect(shrinkInput(["double"], ["NaN"])).toEqual([["0.0"]]);
    expect(shrinkInput(["char"], ["Q"])).toEqual([["q"]]);
    expect(shrinkInput(["int[]"], [["4", "2"]])[0]).toEqual([["4"]]);
    expect(shrinkInput(["java.lang.Integer"], [null])).toEqual([]);
  });
});

describe("golden outputs", () => {
  it("marks a clock unstable, skips file access and refuses a changed output", async () => {
    const dir = await moduleDir("golden");
    const side = { javaHome: "/jdk8", classpath: [join(dir, "target", "classes"), "/old/"] };
    const harness = harnessFor({
      ...oldImpls,
      [`${CALC}#add(int,int)`]: (a) => n(a[0] ?? "0") - n(a[1] ?? "0"),
    });
    const golden = await recordGolden(harness, side, join(dir, "target", "classes"), 5);
    expect(golden.unstableEntryPoints).toEqual([`${CALC}#now()`]);
    expect(golden.skipped.map((s) => s.id)).toEqual([
      "com.example.calc.Files#read(java.lang.String)",
    ]);
    expect(golden.calls.some((c) => c.id.endsWith("now()"))).toBe(false);
    expect(outcomeText({ k: "a", x: "E", msg: "m" })).toBe('throws E: "m"');
    expect(outcomeText(undefined)).toBe("no result");
    expect(outcomeText({ k: "a", error: "bad" })).toBe("bad input: bad");
    expect(outcomeText({ k: "a", refused: "java.lang.RuntimePermission exitVM.1" })).toBe(
      "refused java.lang.RuntimePermission exitVM.1",
    );
  });

  const refusing: Record<string, Impl> = {
    ...oldImpls,
    [`${CALC}#isEven(int)`]: () => ({ refused: "java.io.FilePermission /x write" }),
  };

  it("skips an entry point the security manager refused on the old build", async () => {
    const dir = await moduleDir("golden-refused");
    const side = { javaHome: "/old", classpath: [join(dir, "target", "classes")] };
    const harness = fakeHarness(POINTS, () => refusing);
    const golden = await recordGolden(harness, side, join(dir, "target", "classes"), 5);
    expect(golden.skipped).toEqual([
      { id: `${CALC}#isEven(int)`, reasons: ["refused: java.io.FilePermission /x write"] },
      {
        id: "com.example.calc.Files#read(java.lang.String)",
        reasons: ["java.io.FileReader"],
      },
    ]);
    expect(golden.entryPoints.map((e) => e.id)).not.toContain(`${CALC}#isEven(int)`);
    expect(golden.calls.some((c) => c.id.endsWith("isEven(int)"))).toBe(false);
  });

  it("reports a refusal on the new build alone as a difference", async () => {
    const dir = await moduleDir("golden-refused-new");
    const side = { javaHome: "/jdk8", classpath: [join(dir, "target", "classes")] };
    const harness = harnessFor(refusing);
    const golden = await recordGolden(harness, side, join(dir, "target", "classes"), 5);
    const r = await compareGolden(harness, { ...side, javaHome: "/jdk17" }, golden);
    expect(r.check.status).toBe("failed");
    expect(r.refusals[0]?.evidence).toContain("refused java.io.FilePermission /x write");
    expect([...r.changed]).toEqual([`${CALC}#isEven(int)`]);
  });
});

describe("security manager flags", () => {
  const home = async (name: string, release?: string): Promise<string> => {
    const dir = await scratch(name);
    if (release !== undefined) await writeFile(join(dir, "release"), release);
    return dir;
  };

  it("installs the manager directly on JDK 8 and allows it on later JDKs", async () => {
    const j8 = await home("jdk8-home", 'IMPLEMENTOR="x"\nJAVA_VERSION="1.8.0_402"\n');
    const j17 = await home("jdk17-home", 'JAVA_VERSION="17.0.10"\n');
    const odd = await home("odd-home", 'JAVA_VERSION="abc"\n');
    const none = await home("no-release");
    expect(await jdkMajor(j8)).toBe(8);
    expect(await securityManagerFlags(j8)).toEqual([]);
    expect(await jdkMajor(j17)).toBe(17);
    expect(await securityManagerFlags(j17)).toEqual(["-Djava.security.manager=allow"]);
    expect(await jdkMajor(odd)).toBeUndefined();
    expect(await securityManagerFlags(none)).toEqual([]);
  });

  it("names why the manager could not be installed", () => {
    expect(guardFailure('{"guard":"java.lang.UnsupportedOperationException: no"}\n', "")).toBe(
      "the harness could not install its security manager: java.lang.UnsupportedOperationException: no",
    );
    expect(guardFailure("", "boom")).toContain("boom");
  });

  it("makes golden not run when the manager cannot be installed", async () => {
    const harness = fakeHarness(POINTS, () => oldImpls);
    harness.call = async () => {
      throw new Error(guardFailure('{"guard":"refused"}', ""));
    };
    const before = await moduleDir("guard-missing");
    const events: string[] = [];
    const baseline = await captureBehaviour(before, {
      javaHome: "/jdk8",
      suiteGreen: true,
      runner: classpathRunner,
      harness,
      emit: (kind) => events.push(kind),
    });
    expect(baseline.goldenNotRun).toContain("could not install its security manager");
    expect(events).toContain("behaviour_capture_failed");
  });
});

describe("behaviour checks end to end with a fake JVM", () => {
  const capture = async (
    dir: string,
    harness: ReturnType<typeof harnessFor>,
    events: string[] = [],
  ) =>
    captureBehaviour(dir, {
      javaHome: "/jdk8",
      suiteGreen: true,
      runner: classpathRunner,
      harness,
      emit: (kind) => events.push(kind),
    });

  const challengeWith = async (newImpls: Record<string, Impl>, source: string) => {
    const before = await moduleDir("before");
    const events: string[] = [];
    const harness = harnessFor(newImpls);
    const baseline = await capture(before, harness, events);
    expect(baseline.pit.status).toBe("not_run");
    const after = await moduleDir("after", source);
    const result = await challengeBehaviour(baseline, after, {
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      runner: classpathRunner,
      harness,
      emit: (kind) => events.push(kind),
      proposeInputs: async () => [["13"], ["x"]],
    });
    return { ...result, events, reasons: result.refusals.map((r) => r.reason) };
  };

  it("passes an unchanged module and reports PIT as not run", async () => {
    const r = await challengeWith(oldImpls, "class Calculator { }");
    expect(r.reasons).toEqual([]);
    expect(r.checks.map((c) => `${c.name}:${c.status}`)).toEqual([
      "golden:passed",
      "pit:not_run",
      "fuzz:passed",
    ]);
    expect(r.checks[0]?.detail).toContain("network was not cut");
    expect(r.events).toContain("check_started");
  });

  const pitRun = (killed: number, total: number, lost?: number) => ({
    status: "ran" as const,
    targetClasses: ["p.A"],
    mutators: "DEFAULTS",
    counts: { "p.A": { M: { killed, total } } },
    ...(lost === undefined ? {} : { lost }),
  });

  const challengePit = async (was: ReturnType<typeof pitRun>, runs: PitBaseline[]) => {
    const before = await moduleDir("before");
    const harness = harnessFor(oldImpls);
    const baseline = { ...(await capture(before, harness, [])), pit: was };
    const after = await moduleDir("after", "class Calculator { }");
    const events: { kind: string; data: unknown }[] = [];
    const alone: boolean[] = [];
    const result = await challengeBehaviour(baseline, after, {
      javaHome: "/jdk17",
      oldJavaHome: "/jdk8",
      runner: classpathRunner,
      harness,
      emit: (kind, data) => events.push({ kind, data }),
      proposeInputs: async () => [["13"], ["x"]],
      runPit: async (_copy, o) => {
        alone.push(o.alone === true);
        const next = runs[alone.length - 1];
        if (next === undefined) throw new Error("no more runs");
        return next;
      },
    });
    const pit = result.checks.find((c) => c.name === "pit");
    return { result, pit, alone, events };
  };

  it("measures a drop with lost mutants again, alone, and lets the second run count", async () => {
    const r = await challengePit(pitRun(328, 573, 0), [pitRun(300, 549, 0), pitRun(328, 577, 0)]);
    expect(r.pit?.status).toBe("passed");
    expect(r.result.refusals).toEqual([]);
    expect(r.alone).toEqual([false, true]);
    const again = r.events.find((e) => e.kind === "pit_measured_again");
    expect(again?.data).toMatchObject({
      build: "new",
      was: { killed: 328, total: 573 },
      first: { killed: 300, total: 549, lost: 0 },
      second: { killed: 328, total: 577, lost: 0 },
    });
  });

  it("is not run, from the environment, when results are lost twice", async () => {
    const r = await challengePit(pitRun(328, 573), [pitRun(300, 549, 28), pitRun(300, 549, 28)]);
    expect(r.pit).toMatchObject({ status: "not_run", cause: "environment" });
    expect(r.pit?.detail).toContain("lost 28 mutation results");
    expect(r.result.refusals).toEqual([]);
    expect(r.alone).toEqual([false, true]);
  });

  it("refuses a real drop that the results lost twice cannot explain", async () => {
    const r = await challengePit(pitRun(328, 573), [pitRun(250, 549, 3), pitRun(250, 549, 3)]);
    expect(r.pit?.status).toBe("failed");
    expect(r.result.refusals.map((x) => x.reason)).toEqual(["mutation_score_dropped"]);
    expect(r.result.refusals[0]?.evidence).toContain("still dropped with 3 lost results");
    expect(r.alone).toEqual([false, true]);
  });

  it("refuses a real drop after one run", async () => {
    const r = await challengePit(pitRun(328, 573), [pitRun(300, 577, 0)]);
    expect(r.pit?.status).toBe("failed");
    expect(r.result.refusals.map((x) => x.reason)).toEqual(["mutation_score_dropped"]);
    expect(r.alone).toEqual([false]);
    expect(r.events.some((e) => e.kind === "pit_measured_again")).toBe(false);
  });

  it("records a second run that does not run", async () => {
    const failing = { status: "not_run" as const, reason: "why" };
    const r = await challengePit(pitRun(328, 573), [pitRun(300, 549, 3), failing]);
    expect(r.pit).toMatchObject({ status: "not_run", detail: "why" });
    expect(r.events.find((e) => e.kind === "pit_measured_again")?.data).toMatchObject({
      second: { status: "not_run" },
    });
  });

  it("refuses a changed golden output only", async () => {
    const r = await challengeWith(
      { ...oldImpls, [`${CALC}#add(int,int)`]: () => 0 },
      "class Calculator {  }",
    );
    expect([...new Set(r.reasons)]).toEqual(["golden_output_changed"]);
  });

  it("finds, shrinks and reports a rare difference as a fuzz counterexample", async () => {
    const isEven: Impl = (a) => {
      const v = n(a[0] ?? "0");
      return v > 10 && v < 20 ? false : v % 2 === 0;
    };
    const r = await challengeWith(
      { ...oldImpls, [`${CALC}#isEven(int)`]: isEven },
      "class Calculator { int x; }",
    );
    expect(r.reasons).toEqual(["fuzz_counterexample"]);
    expect(r.refusals[0]?.evidence).toMatch(
      /isEven\(int\) with \["1[2468]"\]: old build returns true, new build returns false/,
    );
  });

  it("reports an endless loop that ends at the limit", async () => {
    const r = await challengeWith(
      { ...oldImpls, [`${CALC}#add(int,int)`]: () => "loop" },
      "class Calculator {}",
    );
    expect(r.checks[0]?.detail).toContain(`ran past the call limit: ${CALC}#add(int,int)`);
    expect(r.refusals[0]?.evidence).toContain("timeout, was returns");
  });

  it("is not run without a baseline, a work copy or intact old classes", async () => {
    const dir = await moduleDir("none");
    const opts = { emit, javaHome: "/jdk17", oldJavaHome: "/jdk8", runner: classpathRunner };
    expect(
      (await challengeBehaviour(undefined, dir, opts)).checks.every((c) => c.status === "not_run"),
    ).toBe(true);
    const failing = {
      ...opts,
      runner: async () => ({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "missing artifact",
      }),
    };
    const harness = harnessFor(oldImpls);
    const broken = await captureBehaviour(dir, { ...failing, suiteGreen: true, harness });
    expect(broken.goldenNotRun).toContain("missing artifact");
    const r = await challengeBehaviour(broken, dir, { ...failing, harness });
    expect(r.checks.map((c) => c.status)).toEqual(["not_run", "not_run", "not_run"]);
    const good = await captureBehaviour(dir, {
      ...opts,
      javaHome: "/jdk8",
      suiteGreen: false,
      harness,
    });
    if (good.oldClasses) good.oldClasses.sha256 = "0";
    const tampered = await challengeBehaviour(good, dir, { ...opts, harness });
    expect(tampered.checks.find((c) => c.name === "fuzz")?.detail).toContain("do not match");
    expect(good.pit).toMatchObject({ status: "not_run" });
  });

  it("names changed classes from source hashes", () => {
    expect([
      ...changedClasses(
        { "a/B.java": "1", "a/C.java": "2" },
        { "a/B.java": "1", "a/C.java": "3", "a/D.java": "4" },
      ),
    ]).toEqual(["a.C", "a.D"]);
  });

  it("passes fuzz when nothing changed", async () => {
    const harness = harnessFor(oldImpls);
    const side = { javaHome: "/j", classpath: ["/old/"] };
    const r = await fuzz(harness, {
      old: side,
      now: side,
      baseline: {
        seed: 1,
        entryPoints: POINTS,
        calls: [],
        unstable: [],
        unstableEntryPoints: [],
        skipped: [],
        timedOut: [],
        isolated: true,
      },
      changedClasses: new Set(),
    });
    expect(r.check.status).toBe("not_run");
    expect(r.check.detail).toContain("nothing to fuzz");
  });
});

describe("PIT", () => {
  const xml = (rows: [string, string, string][]) =>
    `<?xml version="1.0"?><mutations>${rows.map(([s, c, m]) => `<mutation detected="x" status="${s}"><mutatedClass>${c}</mutatedClass><mutator>${m}</mutator></mutation>`).join("")}</mutations>`;

  it("counts timed out as killed and no coverage as not killed", () => {
    const counts = parseMutations(
      xml([
        ["KILLED", "p.A", "M1"],
        ["TIMED_OUT", "p.A$1", "M1"],
        ["NO_COVERAGE", "p.A", "M2"],
        ["NON_VIABLE", "p.A", "M2"],
      ]),
    );
    expect(counts["p.A"]).toEqual({ M1: { killed: 1, total: 1 }, M2: { killed: 0, total: 1 } });
    expect(counts["p.A$1"]?.M1).toEqual({ killed: 1, total: 1 });
  });

  it("counts mutants without a result apart and leaves out non-viable ones", () => {
    const report = parseMutationReport(
      xml([
        ["KILLED", "p.A", "M1"],
        ["RUN_ERROR", "p.A", "M1"],
        ["NOT_STARTED", "p.A", "M1"],
        ["STARTED", "p.A", "M1"],
        ["NON_VIABLE", "p.A", "M1"],
      ]),
    );
    expect(report).toEqual({ counts: { "p.A": { M1: { killed: 1, total: 1 } } }, lost: 3 });
  });

  it("tells lost results from a real drop and names them in the detail", () => {
    const run = (killed: number, total: number, lost?: number): PitBaseline => ({
      status: "ran",
      targetClasses: ["p.A"],
      mutators: "DEFAULTS",
      counts: { "p.A": { M: { killed, total } } },
      ...(lost === undefined ? {} : { lost }),
    });
    // A stored baseline without the count: unknown, and still compared.
    const stored = run(328, 573);
    expect(lostSuspected(stored, run(300, 549, 0))).toBe(true);
    expect(lostSuspected(stored, run(300, 577, 0))).toBe(false);
    expect(lostSuspected(stored, run(300, 577, 2))).toBe(true);
    expect(lostSuspected(stored, run(328, 577, 0))).toBe(false);
    expect(lostSuspected(undefined, run(1, 2))).toBe(false);
    expect(comparePit(stored, run(328, 577, 0)).check.status).toBe("passed");
    expect(comparePit(stored, run(328, 577, 1)).check.detail).toContain(
      "1 mutant without a result (run error, not started or still running) in this run",
    );
    expect(comparePit(run(328, 573, 2), run(328, 577)).check.detail).toContain(
      "2 mutants without a result (run error, not started or still running) in the old build's run",
    );
    // The lost results could explain the drop: 328 of 577 at best is within the tolerance.
    expect(comparePit(stored, run(300, 549, 28))).toMatchObject({
      check: { status: "not_run", cause: "environment" },
      refusals: [],
    });
    // One lost result cannot explain a drop to 301 of 550 at best.
    const real = comparePit(stored, run(300, 549, 1));
    expect(real.check.status).toBe("failed");
    expect(real.refusals[0]?.reason).toBe("mutation_score_dropped");
    expect(real.refusals[0]?.evidence).toContain(
      "still dropped with 1 lost result of this run counted as killed and 0 of the old build's run as survived",
    );
    // Results the old run lost count as survived there: 328 of 573 with 40 lost is at least
    // 328 of 613 (53.5%), so a new 300 of 573 (52.4%) is no proven drop.
    expect(comparePit(run(328, 573, 40), run(300, 573, 0))).toMatchObject({
      check: { status: "not_run", cause: "environment" },
      refusals: [],
    });
    expect(comparePit(run(328, 573, 40), run(300, 573, 0)).check.detail).toContain(
      "40 in the old build's run",
    );
    // Without lost results a drop stays a drop.
    expect(comparePit(stored, run(300, 573, 0)).refusals[0]?.evidence).not.toContain(
      "still dropped",
    );
  });

  it("runs a PIT measurement alone after the runs in flight and before new ones", async () => {
    const order: string[] = [];
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const first = pitSlot(false, async () => {
      order.push("a start");
      await gate;
      order.push("a end");
    });
    const lone = pitSlot(true, async () => {
      order.push("alone");
    });
    const later = pitSlot(false, async () => {
      order.push("b");
    });
    await Promise.resolve();
    open();
    await Promise.all([first, lone, later]);
    expect(order).toEqual(["a start", "a end", "alone", "b"]);
    await expect(pitSlot(true, async () => 7)).resolves.toBe(7);
  });

  it("refuses a drop beyond the tolerance and allows noise", () => {
    const before = {
      status: "ran" as const,
      targetClasses: ["p.A"],
      mutators: "DEFAULTS",
      counts: { "p.A": { M: { killed: 50, total: 50 } } },
    };
    const noise = {
      ...before,
      counts: { "p.A": { M: { killed: 50, total: 51 } }, "p.Z": { M: { killed: 0, total: 9 } } },
    };
    expect(comparePit(before, noise).check.status).toBe("passed");
    const dropped = {
      ...before,
      counts: { "p.A": { M: { killed: 50, total: 54 }, Other: { killed: 0, total: 5 } } },
    };
    const r = comparePit(before, dropped);
    expect(r.refusals[0]?.reason).toBe("mutation_score_dropped");
    expect(r.refusals[0]?.evidence).toContain("killed 50 of 54");
    expect(comparePit(undefined, before).check.status).toBe("not_run");
    expect(comparePit(before, { status: "not_run", reason: "why" }).check).toEqual({
      name: "pit",
      status: "not_run",
      detail: "why",
    });
  });

  it("is not run for a space in SUNSET_HOME, a red suite or missing jars", async () => {
    const copy = {
      dir: "/x",
      classesDir: "/x/c",
      testClassesDir: "/x/t",
      dependencies: ["/r/junit-platform-engine-1.13.4.jar"],
    };
    expect(
      await runPit(copy, { javaHome: "/j", localRepo: "/r", suiteGreen: true, home: "/a b" }),
    ).toMatchObject({ status: "not_run", reason: expect.stringContaining("space") });
    expect(
      await runPit(copy, { javaHome: "/j", localRepo: "/r", suiteGreen: false, home: "/a" }),
    ).toMatchObject({ reason: expect.stringContaining("green") });
    const fetch = async () => ({ ok: false, detail: "offline" });
    expect(
      await runPit(copy, { javaHome: "/j", localRepo: "/r", suiteGreen: true, home: "/a", fetch }),
    ).toMatchObject({ reason: expect.stringContaining("prime-maven"), cause: "environment" });
    expect(pitJars("/r", copy.dependencies).at(-1)).toBe(
      "/r/org/junit/platform/junit-platform-launcher/1.13.4/junit-platform-launcher-1.13.4.jar",
    );
    // JUnit 4 alone: PIT's own JUnit 4 support, no JUnit 5 plugin.
    const junit4 = pitJars("/r", ["/r/junit/junit/4.13.2/junit-4.13.2.jar"]);
    expect(junit4).toHaveLength(5);
    expect(junit4.some((j) => j.includes("junit5-plugin"))).toBe(false);
  });
});

const { emit } = recordingSink();

describe("work copy", () => {
  it("builds a module with no target in the copy and leaves the module alone", async () => {
    const dir = await moduleDir("no target");
    await rm(join(dir, "target"), { recursive: true, force: true });
    const seen: string[][] = [];
    const events: string[] = [];
    const copy = await prepareWorkCopy(dir, "old", {
      javaHome: "/jdk8",
      runner: async (o) => {
        seen.push([...o.args]);
        return classpathRunner(o);
      },
      emit: (kind) => events.push(kind),
    });
    expect(seen[0]?.[0]).toBe("test-compile");
    expect(seen[0]).toEqual(expect.arrayContaining([...FRONTEND_SKIPS]));
    expect(events).toEqual(["work_copy_built"]);
    // Nothing compiled in the fake build: both directories are there and empty.
    expect(await readdir(copy.classesDir)).toEqual([]);
    expect(await readdir(copy.testClassesDir)).toEqual([]);
    await expect(stat(join(dir, "target"))).rejects.toThrow("ENOENT");
  });

  it("copies a built module's target without building", async () => {
    const dir = await moduleDir("with target");
    const seen: string[][] = [];
    const copy = await prepareWorkCopy(dir, "old", {
      javaHome: "/jdk8",
      runner: async (o) => {
        seen.push([...o.args]);
        return classpathRunner(o);
      },
    });
    expect(seen[0]?.includes("test-compile")).toBe(false);
    expect(await readdir(copy.classesDir)).toEqual(["com"]);
  });
});

describe("measuring a stored baseline again", () => {
  const OLD_REASON = `pitest-1.17.4.jar is not in the local Maven repository; run scripts/prime-maven.sh`;

  it("knows the machine's reasons, marked or from old manifests, and not the module's", () => {
    expect(fromMachine(OLD_REASON, undefined)).toBe(true);
    expect(fromMachine("lstat '/c/target': ENOENT: no such file or directory", undefined)).toBe(
      true,
    );
    expect(fromMachine("the test class path could not be read: x", undefined)).toBe(true);
    expect(fromMachine("anything", "environment")).toBe(true);
    for (const reason of [
      "PIT needs a green suite and not every frozen test passes on the old JDK",
      "the module has no classes to mutate",
      "PIT ran past 1800000 ms",
      "PIT failed: DefaultCoverageGenerator.calculateCoverage",
    ])
      expect(fromMachine(reason, undefined)).toBe(false);
    expect(remeasureParts(undefined)).toEqual([]);
  });

  const oldPitWith = async (name: string, runs: PitBaseline[]) => {
    const dir = await moduleDir(name);
    const localRepo = await emptyRepo(dir);
    const events: { kind: string; data: unknown }[] = [];
    const alone: boolean[] = [];
    const baseline = await captureBehaviour(dir, {
      javaHome: "/jdk8",
      localRepo,
      suiteGreen: true,
      runner: classpathRunner,
      harness: harnessFor(oldImpls),
      emit: (kind, data) => events.push({ kind, data }),
      runPit: async (_copy, o) => {
        alone.push(o.alone === true);
        const next = runs[alone.length - 1];
        if (next === undefined) throw new Error("no more runs");
        return next;
      },
    });
    return { pit: baseline.pit, alone, events };
  };
  const oldRun = (killed: number, total: number, lost: number): PitBaseline => ({
    status: "ran",
    targetClasses: ["p.A"],
    mutators: "DEFAULTS",
    counts: { "p.A": { M: { killed, total } } },
    lost,
  });

  it("measures an old build with lost results again and keeps the run that lost fewer", async () => {
    const r = await oldPitWith("old-lost", [oldRun(300, 549, 28), oldRun(328, 577, 0)]);
    expect(r.pit).toEqual(oldRun(328, 577, 0));
    expect(r.alone).toEqual([false, true]);
    expect(r.events.find((e) => e.kind === "pit_measured_again")?.data).toMatchObject({
      build: "old",
      first: { killed: 300, total: 549, lost: 28 },
      second: { killed: 328, total: 577, lost: 0 },
    });
  });

  it("does not record an old score while results are still lost", async () => {
    const r = await oldPitWith("old-lost-twice", [oldRun(300, 549, 28), oldRun(310, 559, 18)]);
    expect(r.pit).toMatchObject({ status: "not_run", cause: "environment" });
    expect(r.pit.status === "not_run" && r.pit.reason).toContain("lost 18 mutation results");
    expect(fromMachine(r.pit.status === "not_run" ? r.pit.reason : "", "environment")).toBe(true);
    const failed = await oldPitWith("old-lost-error", [oldRun(300, 549, 1)]);
    expect(failed.pit).toMatchObject({ status: "not_run", cause: "environment" });
    expect(failed.pit.status === "not_run" && failed.pit.reason).toContain(
      "lost 1 mutation result ",
    );
    expect(failed.events.find((e) => e.kind === "pit_measured_again")?.data).toMatchObject({
      second: { status: "not_run", reason: "no more runs" },
    });
  });

  it("fills in the PIT baseline and keeps the golden outputs", async () => {
    const dir = await moduleDir("remeasure");
    const localRepo = await emptyRepo(dir);
    const harness = harnessFor(oldImpls);
    const baseline = await captureBehaviour(dir, {
      javaHome: "/jdk8",
      localRepo,
      suiteGreen: true,
      runner: classpathRunner,
      harness,
      fetchJar: async () => ({ ok: false, detail: "offline" }),
      emit,
    });
    expect(baseline.pit).toMatchObject({ status: "not_run", cause: "environment" });
    const old = { ...baseline, pit: { status: "not_run" as const, reason: OLD_REASON } };
    const golden = JSON.stringify(old.golden);
    const events: string[] = [];
    const ran = {
      status: "ran" as const,
      targetClasses: ["p.A"],
      mutators: "DEFAULTS",
      counts: {},
    };
    const result = await remeasureBehaviour(dir, old, {
      javaHome: "/jdk8",
      localRepo,
      suiteGreen: true,
      runner: classpathRunner,
      harness,
      emit: (kind) => events.push(kind),
      runPit: async () => ran,
    });
    expect(result.filled).toEqual(["pit"]);
    expect(result.baseline.pit).toEqual(ran);
    expect(JSON.stringify(result.baseline.golden)).toBe(golden);
    expect(old.pit.status).toBe("not_run");
    expect(events).toContain("behaviour_remeasure_started");
  });

  it("fills in a behaviour baseline that never got a work copy", async () => {
    const dir = await moduleDir("remeasure whole");
    const localRepo = await emptyRepo(dir);
    const harness = harnessFor(oldImpls);
    const old = {
      seed: 1,
      goldenNotRun: "the test class path could not be read: x",
      pit: { status: "not_run" as const, reason: "the test class path could not be read: x" },
      oldClasspath: [],
      sources: {},
    };
    const result = await remeasureBehaviour(dir, old, {
      javaHome: "/jdk8",
      suiteGreen: true,
      runner: classpathRunner,
      harness,
      emit,
      localRepo,
      fetchJar: async () => ({ ok: false, detail: "offline" }),
    });
    expect(result.filled).toEqual(["golden"]);
    expect(result.baseline.golden).toBeDefined();
    expect(result.baseline.goldenNotRun).toBeUndefined();
    expect(result.baseline.pit).toMatchObject({ status: "not_run", cause: "environment" });
  });

  it("leaves a baseline alone that is not run for the module's own reason", async () => {
    const old = {
      seed: 1,
      pit: { status: "not_run" as const, reason: "the module has no classes to mutate" },
      oldClasspath: [],
      sources: {},
    };
    const result = await remeasureBehaviour("/nowhere", old, {
      javaHome: "/jdk8",
      suiteGreen: true,
      emit,
    });
    expect(result).toEqual({ baseline: old, filled: [] });
  });

  it("keeps the baseline when no work copy can be made", async () => {
    const old = {
      seed: 1,
      pit: { status: "not_run" as const, reason: OLD_REASON },
      oldClasspath: [],
      sources: {},
    };
    const events: string[] = [];
    const result = await remeasureBehaviour(await moduleDir("remeasure fails"), old, {
      javaHome: "/jdk8",
      suiteGreen: true,
      runner: async () => ({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: "x",
      }),
      emit: (kind) => events.push(kind),
    });
    expect(result).toEqual({ baseline: old, filled: [] });
    expect(events).toContain("behaviour_capture_failed");
  });
});

describe("captureManifest", () => {
  it("adds the redacted end of Maven's output when no test ran", async () => {
    const dir = await moduleDir("no tests");
    const events: string[] = [];
    const data: JsonObject[] = [];
    await expect(
      captureManifest(dir, {
        javaHome: "/jdk8",
        targetClassVersion: 61,
        runner: async () => ({
          exitCode: 1,
          timedOut: false,
          durationMs: 1,
          reportFiles: [],
          results: {},
          outputTail: "Could not resolve org.junit:junit-bom offline",
        }),
        emit: (kind, d) => {
          events.push(kind);
          data.push(d);
        },
      }),
    ).rejects.toThrow(/no test ran on the old JDK; end of Maven output:\nCould not resolve/);
    expect(events).toEqual(["capture_started", "capture_failed"]);
  });
});
