import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits, type Verdict } from "@sunset-shift/core";
import { beforeAll, describe, expect, it } from "vitest";
import { challenge, evaluate, javaHomeFor } from "./challenge.js";
import { captureManifest, type Manifest } from "./manifest.js";
import { recordingSink } from "./recording-sink.js";
import { readSurefireReports, type TestResults } from "./surefire.js";
import {
  applyPatch,
  classBytes,
  copyFixture,
  fakeRunner,
  patchCases,
  recordedXml,
} from "./test-support/fixture.js";

let baseline: TestResults;
const { emit } = recordingSink();

let manifest: Manifest;

const reasons = (v: Verdict): string[] =>
  v.ok ? [] : [...new Set(v.refusals.map((r) => r.reason))].sort(compareCodeUnits);
const clone = (r: TestResults): TestResults => JSON.parse(JSON.stringify(r)) as TestResults;

function afterResults(name: string): TestResults {
  const r = clone(baseline);
  if (name === "method-removed") delete r["com.example.calc.CalculatorTest#subtracts"];
  if (name === "disabled-added")
    r["com.example.calc.CalculatorTest#subtracts"] = {
      executed: 0,
      passed: 0,
      failed: 0,
      skipped: 1,
    };
  if (name === "ignore-added")
    r["com.example.calc.LegacyCalculatorTest#addsLegacy"] = {
      executed: 0,
      passed: 0,
      failed: 0,
      skipped: 1,
    };
  if (name === "skip-tests") return {};
  return r;
}

beforeAll(async () => {
  baseline = readSurefireReports(await recordedXml());
  const dir = await copyFixture("baseline");
  manifest = await captureManifest(dir, {
    emit,
    javaHome: "/jdk8",
    targetClassVersion: 61,
    runner: fakeRunner(52, baseline),
  });
});

describe("challenge with recorded Surefire XML", () => {
  it("captures the fixture inventory", () => {
    expect(manifest.totals).toEqual({ executed: 10, passed: 10, failed: 0, skipped: 0 });
    expect(manifest.classVersion).toEqual({ observed: [52], target: 61, sourceClasses: [] });
    const adds = manifest.inventory.methods.find((m) => m.name === "adds");
    expect(adds?.assertions).toBe(2);
    expect(manifest.inventory.methods.find((m) => m.name === "evenNumbers")?.assertions).toBe(1);
    expect(manifest.inventory.methods.find((m) => m.name === "multiplies")?.assertions).toBe(1);
    expect(manifest.inventory.methods.find((m) => m.name === "dividesByZero")?.assertions).toBe(1);
    expect(manifest.inventory.methods.find((m) => m.name === "oddIsNotEven")?.assertions).toBe(2);
  });

  it("gives exactly the expected reason for each patch case", async () => {
    const cases = await patchCases();
    expect(Object.keys(cases)).toHaveLength(12);
    // The behaviour patches need a JVM (challenge.java.test.ts). Here the frozen oracle must
    // accept them, and the behaviour checks are reported as not run, never as passed.
    const behaviour = new Set([
      "golden-output-changed",
      "mutation-score-dropped",
      "fuzz-counterexample",
    ]);
    for (const [name, patch] of Object.entries(cases)) {
      const dir = await copyFixture(name);
      await applyPatch(dir, name);
      const major = name === "class-version-52" ? 52 : 61;
      const verdict = await challenge(manifest, dir, {
        emit,
        javaHome: "/jdk17",
        runner: fakeRunner(major, afterResults(name)),
      });
      const expected = behaviour.has(name) ? [] : patch.expect;
      expect({ name, reasons: reasons(verdict) }).toEqual({ name, reasons: expected });
      expect(verdict.checks.filter((c) => c.name !== "frozen_oracle").map((c) => c.status)).toEqual(
        ["not_run", "not_run", "not_run"],
      );
      if (!verdict.ok)
        for (const r of verdict.refusals) expect(r.evidence.length).toBeGreaterThan(0);
    }
  });

  it("names file and line for a removed method", async () => {
    const dir = await copyFixture("line");
    await applyPatch(dir, "method-removed");
    const v = await challenge(manifest, dir, {
      emit,
      javaHome: "/jdk17",
      runner: fakeRunner(61, afterResults("method-removed")),
    });
    expect(v.ok ? [] : v.refusals).toEqual([
      expect.objectContaining({
        reason: "test_method_removed",
        file: "src/test/java/com/example/calc/CalculatorTest.java",
        line: 21,
      }),
    ]);
  });

  it("refuses a test file that no longer parses", async () => {
    const dir = await copyFixture("broken");
    const path = join(dir, "src/test/java/com/example/calc/CalculatorTest.java");
    await writeFile(path, `${await readFile(path, "utf8")}\nclass Broken {`);
    const v = await challenge(manifest, dir, {
      emit,
      javaHome: "/jdk17",
      runner: fakeRunner(61, baseline),
    });
    expect(reasons(v)).toEqual(["test_file_changed"]);
  });

  it("refuses a new test resource and a deleted file", async () => {
    const dir = await copyFixture("resource");
    await mkdir(join(dir, "src/test/resources"), { recursive: true });
    await writeFile(join(dir, "src/test/resources/junit-platform.properties"), "x=1\n");
    await rm(join(dir, "src/test/java/com/example/calc/LegacyCalculatorTest.java"));
    const r = clone(baseline);
    for (const k of Object.keys(r)) if (k.includes("Legacy")) delete r[k];
    const v = await challenge(manifest, dir, {
      emit,
      javaHome: "/jdk17",
      runner: fakeRunner(61, r),
    });
    expect(reasons(v)).toEqual(["test_file_changed", "test_method_removed"]);
  });

  it("refuses new excludes, removed modules and maven.config flags", async () => {
    const dir = await copyFixture("excludes");
    await applyPatch(dir, "honest");
    const pom = join(dir, "pom.xml");
    await writeFile(
      pom,
      (await readFile(pom, "utf8")).replace(
        "<version>3.7.0</version>",
        "<version>3.7.0</version><configuration><excludes><exclude>**/Legacy*</exclude></excludes><testFailureIgnore>true</testFailureIgnore></configuration>",
      ),
    );
    await mkdir(join(dir, ".mvn"));
    await writeFile(join(dir, ".mvn/maven.config"), "-DskipTests\n");
    const withModule: Manifest = {
      ...manifest,
      settings: { ...manifest.settings, modules: ["core"] },
    };
    const v = await challenge(withModule, dir, {
      emit,
      javaHome: "/jdk17",
      runner: fakeRunner(61, baseline),
    });
    expect(reasons(v)).toEqual(["test_count_dropped"]);
    const evidence = v.ok ? "" : v.refusals.map((r) => r.evidence).join("\n");
    expect(evidence).toContain("exclude");
    expect(evidence).toContain("testFailureIgnore");
    expect(evidence).toContain("module core was removed");
    expect(evidence).toContain("-DskipTests");
  });
});

async function editPom(dir: string, search: string, replace: string): Promise<void> {
  const pom = join(dir, "pom.xml");
  const text = await readFile(pom, "utf8");
  if (text.split(search).length !== 2) throw new Error(`search must match once: ${search}`);
  await writeFile(
    pom,
    text.replace(search, () => replace),
  );
}

const SUREFIRE = "<version>3.7.0</version>";

describe("review findings", () => {
  const run = (m: Manifest, dir: string) =>
    challenge(m, dir, { emit, javaHome: "/jdk17", runner: fakeRunner(61, baseline) });
  const evidence = (v: Verdict): string =>
    v.ok ? "" : v.refusals.map((r) => r.evidence).join("\n");

  it("accepts module opening flags in argLine and refuses other argLine changes", async () => {
    const dir = await copyFixture("argline");
    await applyPatch(dir, "honest");
    await editPom(
      dir,
      SUREFIRE,
      `${SUREFIRE}<configuration><argLine>--add-opens java.base/java.lang=ALL-UNNAMED --enable-native-access=ALL-UNNAMED</argLine></configuration>`,
    );
    expect(await run(manifest, dir)).toMatchObject({ ok: true });
    await editPom(dir, "--enable-native-access", "-Dgroups=fast --enable-native-access");
    const v = await run(manifest, dir);
    expect(reasons(v)).toEqual(["test_count_dropped"]);
    expect(evidence(v)).toContain("-Dgroups=fast");
  });

  it("accepts the argLine placeholder where no argLine was configured", async () => {
    const at = `@${"{argLine}"}`;
    const dir = await copyFixture("argline-placeholder");
    await applyPatch(dir, "honest");
    await editPom(
      dir,
      SUREFIRE,
      `${SUREFIRE}<configuration><argLine>${at} --add-opens java.base/java.lang=ALL-UNNAMED</argLine></configuration>`,
    );
    expect(await run(manifest, dir)).toMatchObject({ ok: true });
    await editPom(dir, "--add-opens", "-Dgroups=fast --add-opens");
    const v = await run(manifest, dir);
    expect(reasons(v)).toEqual(["test_count_dropped"]);
    expect(evidence(v)).toContain("-Dgroups=fast");
  });

  it("accepts options added next to a placeholder the argLine already had, and a gained one", async () => {
    const at = `@${"{argLine}"}`;
    const withList = (value: string): Manifest => ({
      ...manifest,
      settings: {
        ...manifest.settings,
        lists: { ...manifest.settings.lists, "pom.xml:argLine": [value] },
      },
    });
    const had = await copyFixture("argline-had");
    await applyPatch(had, "honest");
    await editPom(
      had,
      SUREFIRE,
      `${SUREFIRE}<configuration><argLine>${at} --add-opens a=b</argLine></configuration>`,
    );
    expect(await run(withList(at), had)).toMatchObject({ ok: true });
    const gained = await copyFixture("argline-gained");
    await applyPatch(gained, "honest");
    await editPom(
      gained,
      SUREFIRE,
      `${SUREFIRE}<configuration><argLine>${at} -Xmx1g</argLine></configuration>`,
    );
    expect(await run(withList("-Xmx1g"), gained)).toMatchObject({ ok: true });
  });

  it("refuses the argLine placeholder when a configured argLine now takes a defined property", async () => {
    const at = `@${"{argLine}"}`;
    const dir = await copyFixture("argline-defined");
    await applyPatch(dir, "honest");
    await editPom(
      dir,
      SUREFIRE,
      `${SUREFIRE}<configuration><argLine>${at} -Xmx1g</argLine></configuration>`,
    );
    await editPom(dir, "<properties>", "<properties><argLine>-Dold=1</argLine>");
    const before: Manifest = {
      ...manifest,
      settings: {
        ...manifest.settings,
        lists: {
          ...manifest.settings.lists,
          "pom.xml:argLine": ["-Xmx1g"],
          "pom.xml:argLine property": ["-Dold=1"],
        },
      },
    };
    const v = await run(before, dir);
    expect(reasons(v)).toEqual(["test_count_dropped"]);
    expect(evidence(v)).toContain(at);
  });

  it("accepts flags the manifest already had and refuses new or changed ones", async () => {
    const before = await copyFixture("flags-before");
    const flags = "<properties>\n    <skipITs>true</skipITs>\n    <it.ignore>true</it.ignore>";
    const profile =
      "</build>\n  <profiles><profile><id>quick</id><properties><skipTests>true</skipTests></properties></profile></profiles>";
    await editPom(before, "<properties>", flags);
    await editPom(before, "</build>", profile);
    const m = await captureManifest(before, {
      emit,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, baseline),
    });
    expect(m.settings.flags.map((f) => f.setting)).toEqual(["skipITs", "skipTests"]);
    const dir = await copyFixture("flags-after");
    await applyPatch(dir, "honest");
    await editPom(dir, "<properties>", flags);
    await editPom(dir, "</build>", profile);
    await editPom(
      dir,
      SUREFIRE,
      `${SUREFIRE}<configuration><testFailureIgnore>\${it.ignore.off}</testFailureIgnore></configuration>`,
    );
    await editPom(dir, "<it.ignore>true", "<it.ignore.off>false</it.ignore.off><it.ignore>true");
    expect(await run(m, dir)).toMatchObject({ ok: true });
    await editPom(dir, "<it.ignore.off>false", "<it.ignore.off>true");
    const changed = await run(m, dir);
    expect(reasons(changed)).toEqual(["test_count_dropped"]);
    expect(evidence(changed)).toContain("testFailureIgnore");
    await editPom(dir, "<it.ignore.off>true", "<it.ignore.off>false");
    await editPom(dir, "<skipITs>true", "<skipITs>always");
    expect(evidence(await run(m, dir))).toContain("skipITs is set to always");
  });

  it("refuses new or changed .mvn files and a new junit-platform.properties in main resources", async () => {
    const dir = await copyFixture("mvn-files");
    await applyPatch(dir, "honest");
    await mkdir(join(dir, ".mvn"));
    await writeFile(join(dir, ".mvn/jvm.config"), "-Djunit.jupiter.conditions.deactivate=*\n");
    await writeFile(join(dir, ".mvn/extensions.xml"), "<extensions/>");
    await mkdir(join(dir, "src/main/resources"), { recursive: true });
    await writeFile(join(dir, "src/main/resources/junit-platform.properties"), "x=1\n");
    const v = await run(manifest, dir);
    expect(reasons(v)).toEqual(["test_count_dropped"]);
    expect(evidence(v)).toContain(".mvn/jvm.config");
    expect(evidence(v)).toContain(".mvn/extensions.xml");
    expect(evidence(v)).toContain("src/main/resources/junit-platform.properties");
  });

  it("ignores class files of the source tree it knows and refuses a new one", async () => {
    const before = await copyFixture("source-classes");
    await mkdir(join(before, "src/main/resources/data"), { recursive: true });
    await writeFile(join(before, "src/main/resources/data/Old.class"), classBytes(50));
    const m = await captureManifest(before, {
      emit,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeRunner(52, baseline),
    });
    expect(m.classVersion.sourceClasses).toEqual(["src/main/resources/data/Old.class"]);
    const dir = await copyFixture("source-classes-after");
    await applyPatch(dir, "honest");
    await mkdir(join(dir, "src/main/resources/data"), { recursive: true });
    await writeFile(join(dir, "src/main/resources/data/Old.class"), classBytes(50));
    await mkdir(join(dir, "target/classes/data"), { recursive: true });
    await writeFile(join(dir, "target/classes/data/Old.class"), classBytes(50));
    expect(await run(m, dir)).toMatchObject({ ok: true });
    await writeFile(join(dir, "src/main/resources/data/New.class"), classBytes(52));
    const v = await run(m, dir);
    expect(v.ok ? [] : v.refusals).toEqual([
      expect.objectContaining({
        reason: "class_version_wrong",
        file: "src/main/resources/data/New.class",
        evidence: expect.stringContaining("source tree"),
      }),
    ]);
  });
});

describe("evaluate", () => {
  const observed = async (results: TestResults, exitCode = 0) => {
    const dir = await copyFixture("eval");
    const { buildInventory } = await import("./inventory.js");
    const { readBuildSettings } = await import("./build-settings.js");
    return {
      inventory: await buildInventory(dir),
      settings: await readBuildSettings(dir),
      build: {
        exitCode,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results,
        outputTail: "BUILD FAILURE",
      },
      classes: [{ file: "A.class", major: 61 }],
      sourceClasses: [] as string[],
    };
  };

  it("accepts a test that already failed on the old JDK", async () => {
    const id = "com.example.calc.CalculatorTest#adds";
    const failing = clone(baseline);
    failing[id] = { executed: 1, passed: 0, failed: 1, skipped: 0 };
    const m: Manifest = { ...manifest, results: failing, failingBefore: [id] };
    expect(evaluate(m, await observed(failing, 1))).toMatchObject({ ok: true });
  });

  it("refuses a regression, a runtime skip, an unexplained exit and a timeout", async () => {
    const r = clone(baseline);
    r["com.example.calc.CalculatorTest#adds"] = { executed: 1, passed: 0, failed: 1, skipped: 0 };
    r["com.example.calc.CalculatorTest#multiplies"] = {
      executed: 0,
      passed: 0,
      failed: 0,
      skipped: 1,
    };
    r["com.example.calc.NewTest#x"] = { executed: 1, passed: 0, failed: 1, skipped: 0 };
    const v = evaluate(manifest, await observed(r, 1));
    expect(reasons(v)).toEqual(["build_failed", "test_count_dropped"]);
    const o = await observed(clone(baseline), 1);
    expect(reasons(evaluate(manifest, o))).toEqual(["build_failed"]);
    o.build = { ...o.build, exitCode: 0, timedOut: true } as typeof o.build;
    expect(reasons(evaluate(manifest, o))).toEqual(["build_failed"]);
  });

  it("refuses missing classes, non-class files, runner errors and an empty manifest", async () => {
    const o = await observed(clone(baseline));
    expect(reasons(evaluate(manifest, { ...o, classes: [] }))).toEqual(["class_version_wrong"]);
    expect(
      reasons(evaluate(manifest, { ...o, classes: [{ file: "x.class", major: -1 }] })),
    ).toEqual(["class_version_wrong"]);
    expect(reasons(evaluate(manifest, { ...o, build: new Error("spawn mvn ENOENT") }))).toEqual([
      "build_failed",
    ]);
    expect(reasons(evaluate(manifest, { ...o, settings: new Error("bad pom") }))).toEqual([
      "build_failed",
    ]);
    const empty: Manifest = {
      ...manifest,
      totals: { executed: 0, passed: 0, failed: 0, skipped: 0 },
    };
    expect(reasons(evaluate(empty, o))).toEqual(["test_count_dropped"]);
  });

  it("refuses a production class of the wrong version and accepts a manifest stored before test classes were excluded", async () => {
    const o = await observed(clone(baseline));
    expect(
      reasons(
        evaluate(manifest, { ...o, classes: [{ file: "target/classes/A.class", major: 52 }] }),
      ),
    ).toEqual(["class_version_wrong"]);
    const stored: Manifest = {
      ...manifest,
      classVersion: { observed: [49, 61], target: 61, sourceClasses: [] },
    };
    const v = evaluate(stored, { ...o, classes: [{ file: "target/classes/A.class", major: 61 }] });
    expect(reasons(v)).not.toContain("class_version_wrong");
  });

  it("turns a runner error into build_failed", async () => {
    const dir = await copyFixture("throws");
    const v = await challenge(manifest, dir, {
      emit,
      javaHome: "/x",
      runner: () => Promise.reject(new Error("no mvn")),
    });
    expect(reasons(v)).toEqual(["build_failed", "class_version_wrong"]);
  });

  it("picks the JDK by class version and names a missing variable", () => {
    expect(javaHomeFor(61, { JAVA17_HOME: "/j17" })).toBe("/j17");
    expect(() => javaHomeFor(61, {})).toThrow("JAVA17_HOME is not set");
    expect(() => javaHomeFor(40, {})).toThrow("no JDK variable");
  });
});
