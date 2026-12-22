import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sunsetPath, type Verdict } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import type { Manifest } from "./manifest.js";
import type { MavenRunner } from "./maven.js";
import type { PitBaseline } from "./pit.js";
import {
  challengeTestMigration,
  evaluateTestMigration,
  isTestTreePath,
  lastStatement,
  type MigrationSnapshot,
  methodRefusals,
  productionPom,
  productionRefusals,
  resultRefusals,
  snapshotForMigration,
  testMethodsOf,
  timeoutAnnotationMs,
} from "./test-migration.js";

const TEST = "src/test/java/a/CalcTest.java";

const OLD = `package a;
import org.junit.*;
import static org.junit.Assert.*;
public class CalcTest {
  @Before public void setUp() {}
  @Test public void adds() { assertEquals("sum", 3, Calc.add(1, 2)); }
  @Test(expected = IllegalArgumentException.class) public void rejects() { Calc.check(-1); }
  @Test(timeout = 500) public void quick() { assertTrue(Calc.fast()); }
  @Ignore @Test public void later() { fail("todo"); }
}
`;

const NEW = `package a;
import org.junit.jupiter.api.*;
import java.util.concurrent.TimeUnit;
import static org.junit.jupiter.api.Assertions.*;
class CalcTest {
  @BeforeEach void setUp() {}
  @Test void adds() { assertEquals(3, Calc.add(1, 2), "sum"); }
  @Test void rejects() { assertThrows(IllegalArgumentException.class, () -> Calc.check(-1)); }
  @Test @Timeout(value = 500, unit = TimeUnit.MILLISECONDS) void quick() { assertTrue(Calc.fast()); }
  @Disabled @Test void later() { fail("todo"); }
}
`;

const POM = (extra: string): string => `<project>
  <modelVersion>4.0.0</modelVersion>
  <groupId>a</groupId><artifactId>calc</artifactId><version>1</version>
  <dependencies>
    <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>2.0.0</version></dependency>
    ${extra}
  </dependencies>
</project>`;
const JUNIT4 =
  "<dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency>";
const JUPITER =
  "<dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><scope>test</scope></dependency>";

function snap(source: string, pom = POM(JUNIT4), main = "class Calc {}"): MigrationSnapshot {
  return {
    hashes: { [TEST]: source, "pom.xml": pom, "src/main/java/a/Calc.java": main },
    testSources: { [TEST]: source },
    poms: { "pom.xml": pom },
  };
}

const replace = (from: string, to: string): string => {
  expect(NEW).toContain(from);
  return NEW.replace(from, to);
};
const reasons = (source: string): string[] =>
  methodRefusals({ [TEST]: OLD }, { [TEST]: source }).map((r) => `${r.reason}: ${r.evidence}`);

describe("test-migration methods", () => {
  it("accepts the faithful migration", () => {
    expect(reasons(NEW)).toEqual([]);
  });

  it("refuses a lost assertion", () => {
    const out = reasons(replace("assertTrue(Calc.fast());", "Calc.fast();"));
    expect(out).toEqual([expect.stringContaining("assertion_removed: a.CalcTest.quick checks 0")]);
  });

  it("refuses an added assertion", () => {
    expect(reasons(replace("void setUp() {}", "void setUp() {}")).length).toBe(0);
    const out = reasons(replace('fail("todo");', 'fail("todo"); fail("x");'));
    expect(out[0]).toContain("checks 2 assertions, was 1");
  });

  it("refuses a lost expected =", () => {
    const out = reasons(
      replace(
        "assertThrows(IllegalArgumentException.class, () -> Calc.check(-1));",
        "Calc.check(-1);",
      ),
    );
    expect(out).toEqual([expect.stringContaining("lost expected = IllegalArgumentException")]);
  });

  it("refuses assertThrows that does not cover the call", () => {
    const out = reasons(
      replace(
        "assertThrows(IllegalArgumentException.class, () -> Calc.check(-1));",
        "Calc.check(-1); assertThrows(IllegalArgumentException.class, () -> Calc.other());",
      ),
    );
    expect(out).toEqual([expect.stringContaining("does not cover")]);
  });

  it("refuses a lost timeout and a longer one", () => {
    expect(reasons(replace("@Timeout(value = 500, unit = TimeUnit.MILLISECONDS) ", ""))).toEqual([
      expect.stringContaining("lost timeout = 500"),
    ]);
    expect(
      reasons(replace("@Timeout(value = 500, unit = TimeUnit.MILLISECONDS)", "@Timeout(1)")),
    ).toEqual([expect.stringContaining("1000 ms is above the old 500 ms")]);
  });

  it("accepts assertTimeout with a smaller limit", () => {
    const out = reasons(
      replace(
        "@Timeout(value = 500, unit = TimeUnit.MILLISECONDS) void quick() { assertTrue(Calc.fast()); }",
        "void quick() { assertTimeout(Duration.ofMillis(400), () -> assertTrue(Calc.fast())); }",
      ),
    );
    expect(out).toEqual([]);
  });

  it("refuses @Ignore left in place and a newly disabled test", () => {
    expect(
      reasons(replace("@Disabled @Test void later()", "@Ignore @Test void later()"))[0],
    ).toContain("@Ignore must become @Disabled");
    expect(reasons(replace("@Disabled @Test void later()", "@Test void later()"))[0]).toContain(
      "@Ignore must become @Disabled",
    );
    expect(reasons(replace("@Test void adds()", "@Disabled @Test void adds()"))[0]).toContain(
      "test_count_dropped",
    );
  });

  it("refuses a removed, a renamed and a duplicated method", () => {
    expect(
      reasons(replace('@Test void adds() { assertEquals(3, Calc.add(1, 2), "sum"); }', "")),
    ).toEqual([expect.stringContaining("test_method_removed: test a.CalcTest#adds")]);
    const renamed = reasons(replace("void adds()", "void addsNumbers()"));
    expect(renamed).toEqual([
      expect.stringContaining("test_method_removed: test a.CalcTest#adds"),
      expect.stringContaining("new test a.CalcTest#addsNumbers"),
    ]);
    const twice = reasons(
      replace("@BeforeEach", "@Nested class Again { @Test void adds() {} }\n  @BeforeEach").replace(
        "class Again",
        "class CalcTest2",
      ),
    );
    expect(twice).toEqual([expect.stringContaining("new test a.CalcTest$CalcTest2#adds")]);
  });

  it("refuses a file that does not parse", () => {
    const out = methodRefusals({ [TEST]: OLD }, { [TEST]: "class {" });
    expect(out[0]?.reason).toBe("test_file_changed");
  });

  it("reads timeout annotations and last statements", () => {
    const [m] = testMethodsOf(
      "T.java",
      "class T { @Test @Timeout(value = 2, unit = TimeUnit.MINUTES) void t() { if (a) { b(); } c(); } }",
    );
    const timeout = m?.annotations.find((a) => a.name === "Timeout");
    expect(timeout && timeoutAnnotationMs(timeout)).toBe(120_000);
    expect(lastStatement(m?.body ?? []).map((t) => t.image)).toEqual(["c", "(", ")"]);
    expect(lastStatement([])).toEqual([]);
    const [n] = testMethodsOf(
      "T.java",
      "class T { @Test @Timeout(value = 2, unit = X.WEEKS) void t() {} }",
    );
    const weird = n?.annotations.find((a) => a.name === "Timeout");
    expect(weird && timeoutAnnotationMs(weird)).toBeUndefined();
  });
});

describe("test-migration production files", () => {
  it("knows the test tree", () => {
    expect(isTestTreePath("m/src/test/java/A.java")).toBe(true);
    expect(isTestTreePath("src/main/java/A.java")).toBe(false);
    expect(isTestTreePath("src/test")).toBe(false);
  });

  it("allows test-scoped POM changes only", () => {
    expect(productionRefusals(snap(OLD), snap(NEW, POM(JUPITER)))).toEqual([]);
    const plugin = POM(JUNIT4).replace(
      "</project>",
      "<build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><version>3.5.2</version></plugin></plugins></build></project>",
    );
    expect(productionRefusals(snap(OLD), snap(NEW, plugin))).toEqual([]);
    const productionCheck = (pom: string) =>
      evaluateTestMigration(
        { snapshot: snap(OLD), results: {} },
        { snapshot: snap(NEW, pom), results: {} },
      ).checks.find((c) => c.name === "test_migration_production")?.status;
    const otherGroup = POM(JUNIT4).replace(
      "</project>",
      "<build><plugins><plugin><groupId>com.evil</groupId><artifactId>maven-surefire-plugin</artifactId></plugin></plugins></build></project>",
    );
    expect(productionRefusals(snap(OLD), snap(NEW, otherGroup))).toEqual([
      expect.objectContaining({ reason: "production_file_changed", file: "pom.xml" }),
    ]);
    const packaged = POM(JUNIT4).replace(
      "</project>",
      "<build><plugins><plugin><artifactId>maven-surefire-plugin</artifactId><executions><execution><phase>package</phase></execution></executions></plugin></plugins></build></project>",
    );
    expect(productionRefusals(snap(OLD), snap(NEW, packaged))).toEqual([
      expect.objectContaining({ reason: "production_file_changed", file: "pom.xml" }),
    ]);
    expect(productionCheck(otherGroup)).toBe("failed");
    expect(productionCheck(packaged)).toBe("failed");
    const extraDependency = POM(JUNIT4).replace(
      "</project>",
      "<build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><dependencies><dependency><groupId>com.example</groupId><artifactId>helper</artifactId><version>1</version></dependency></dependencies></plugin></plugins></build></project>",
    );
    expect(productionRefusals(snap(OLD), snap(NEW, extraDependency))).toEqual([
      expect.objectContaining({ reason: "production_file_changed", file: "pom.xml" }),
    ]);
    expect(productionCheck(extraDependency)).toBe("failed");
    const provider = extraDependency
      .replace("com.example", "org.junit.jupiter")
      .replace("<artifactId>helper", "<artifactId>junit-jupiter-engine");
    expect(productionRefusals(snap(OLD), snap(NEW, provider))).toEqual([]);
    const surefire = (group: string, phase: string, artifact: string): string =>
      POM(JUNIT4).replace(
        "</project>",
        `<build><plugins><plugin>${group}<artifactId>maven-surefire-plugin</artifactId><executions><execution>${phase}</execution></executions><dependencies><dependency><groupId>org.junit.jupiter</groupId>${artifact}</dependency></dependencies></plugin></plugins></build></project>`,
      );
    const okGroup = "<groupId>org.apache.maven.plugins</groupId>";
    const okPhase = "<phase>test</phase>";
    const okArtifact = "<artifactId>junit-jupiter-engine</artifactId>";
    expect(
      productionRefusals(snap(OLD), snap(NEW, surefire(okGroup, okPhase, okArtifact))),
    ).toEqual([]);
    const malformed = [
      surefire('<groupId x="1">com.evil</groupId>', okPhase, okArtifact),
      surefire('<groupId x="1">org.apache.maven.plugins</groupId>', okPhase, okArtifact),
      surefire(okGroup, '<phase x="1">package</phase>', okArtifact),
      surefire(okGroup, '<phase x="1">test</phase>', okArtifact),
      surefire(`${okGroup}<groupId>com.evil</groupId>`, okPhase, okArtifact),
      surefire(okGroup, okPhase, '<artifactId x="1">junit-jupiter-engine</artifactId>'),
    ];
    for (const pom of malformed) {
      expect(productionRefusals(snap(OLD), snap(NEW, pom))).toEqual([
        expect.objectContaining({ reason: "production_file_changed", file: "pom.xml" }),
      ]);
      expect(productionCheck(pom)).toBe("failed");
    }
    const verify = packaged.replace("package", "verify");
    expect(productionRefusals(snap(OLD), snap(NEW, verify))).toEqual([]);
    const runtime = POM(JUPITER.replace("<scope>test</scope>", ""));
    expect(productionRefusals(snap(OLD), snap(NEW, runtime))).toEqual([
      expect.objectContaining({ reason: "production_file_changed", file: "pom.xml" }),
    ]);
    expect(productionRefusals(snap(OLD), snap(NEW, "<project"))[0]?.evidence).toContain(
      "cannot be compared",
    );
  });

  it("refuses a changed, added or deleted production file, naming it", () => {
    const out = productionRefusals(snap(OLD), snap(NEW, POM(JUNIT4), "class Calc { }"));
    expect(out).toEqual([
      expect.objectContaining({
        file: "src/main/java/a/Calc.java",
        reason: "production_file_changed",
      }),
    ]);
    const added = snap(NEW);
    added.hashes["README.md"] = "x";
    delete added.hashes["src/main/java/a/Calc.java"];
    expect(productionRefusals(snap(OLD), added).map((r) => r.evidence)).toEqual([
      "README.md was added outside the test tree",
      "src/main/java/a/Calc.java was deleted outside the test tree",
    ]);
  });

  it("canonicalises POMs with profiles and management", () => {
    const pom = `<project><profiles><profile><id>p</id>
      <dependencyManagement><dependencies><dependency><groupId>org.junit</groupId><artifactId>junit-bom</artifactId><scope>import</scope></dependency></dependencies></dependencyManagement>
      <build><pluginManagement><plugins><plugin><groupId>org.pitest</groupId><artifactId>pitest-maven</artifactId></plugin></plugins></pluginManagement></build>
      </profile></profiles></project>`;
    expect(productionPom(pom)).toBe(
      productionPom("<project><profiles><profile><id>p</id></profile></profiles></project>"),
    );
    expect(() => productionPom("<pom/>")).toThrow("no project element");
  });
});

describe("test-migration results and verdict", () => {
  const ok = { executed: 1, passed: 1, failed: 0, skipped: 0 };
  it("compares per method results", () => {
    expect(resultRefusals({ "a#b": ok }, { "a#b": ok })).toEqual([]);
    expect(
      resultRefusals({ "a#b": ok }, { "a#b": { ...ok, passed: 0, failed: 1 } })[0]?.reason,
    ).toBe("build_failed");
    expect(
      resultRefusals({ "a#b": { ...ok, executed: 2, passed: 2 } }, { "a#b": ok })[0]?.reason,
    ).toBe("test_count_dropped");
  });

  const pit = (killed: number): PitBaseline => ({
    status: "ran",
    targetClasses: ["a.Calc"],
    mutators: "DEFAULTS",
    counts: { "a.Calc": { M: { killed, total: 100 } } },
  });

  it("always requires approval and refuses any PIT drop", () => {
    const pass = evaluateTestMigration(
      { snapshot: snap(OLD), results: { "a#b": ok }, pit: pit(80) },
      { snapshot: snap(NEW), results: { "a#b": ok }, pit: pit(80) },
    );
    expect(pass).toMatchObject({ ok: true, mode: "test-migration", requiresApproval: true });
    const drop = evaluateTestMigration(
      { snapshot: snap(OLD), results: { "a#b": ok }, pit: pit(80) },
      { snapshot: snap(NEW), results: { "a#b": ok }, pit: pit(79) },
    );
    expect(drop).toMatchObject({ ok: false, mode: "test-migration", requiresApproval: true });
    const noBuild = evaluateTestMigration(
      { snapshot: snap(OLD), results: {} },
      { snapshot: snap(NEW), results: new Error("boom") },
    );
    expect(noBuild.ok).toBe(false);
    expect(noBuild.checks.find((c) => c.name === "pit")?.status).toBe("not_run");
  });
});

describe("challengeTestMigration", () => {
  async function tree(source: string): Promise<string> {
    const base = sunsetPath(["worktrees", "tests", "test migration"]);
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "m "));
    await mkdir(join(dir, "src", "test", "java", "a"), { recursive: true });
    await mkdir(join(dir, "target", "surefire-reports"), { recursive: true });
    await writeFile(join(dir, TEST), source);
    await writeFile(join(dir, "pom.xml"), POM(JUNIT4));
    return dir;
  }
  const report =
    '<testsuite name="a.CalcTest"><testcase name="adds" classname="a.CalcTest"/></testsuite>';
  const manifest = {
    results: { "a.CalcTest#adds": { executed: 1, passed: 1, failed: 0, skipped: 0 } },
  } as unknown as Manifest;

  it("builds, reads reports and emits an event per check", async () => {
    const dir = await tree(OLD);
    const before = await snapshotForMigration(dir);
    expect(Object.keys(before.testSources)).toEqual([TEST]);
    await writeFile(join(dir, TEST), NEW);
    const runner: MavenRunner = async () => {
      await writeFile(join(dir, "target", "surefire-reports", "TEST-a.CalcTest.xml"), report);
      return { exitCode: 0, timedOut: false, durationMs: 1, outputTail: "", results: {} } as never;
    };
    const events: string[] = [];
    const verdict: Verdict = await challengeTestMigration(before, manifest, dir, {
      javaHome: "/jdk",
      runner,
      pit: false,
      emit: (kind) => events.push(kind),
    });
    expect(verdict).toMatchObject({ ok: true, requiresApproval: true });
    expect(events).toContain("approval_required");
  });

  it("refuses when Maven cannot run", async () => {
    const dir = await tree(OLD);
    const before = await snapshotForMigration(dir);
    const events: string[] = [];
    const verdict = await challengeTestMigration(before, manifest, dir, {
      javaHome: "/jdk",
      runner: async () => {
        throw new Error("no mvn");
      },
      emit: (kind) => events.push(kind),
    });
    expect(verdict.ok).toBe(false);
    expect(events).toContain("check_failed");
    const evidence = verdict.ok ? [] : verdict.refusals.map((r) => r.evidence);
    expect(evidence).toContain("the new build could not run: no mvn");
  });

  it("refuses a cut-off report and names what it can still read", async () => {
    const reports = [
      '<testsuite name="a.CalcTest"><testcase name="adds" classname="a.CalcTest"><error type="java.lang.Error" message="cut">x\nCaused by: java.lang.IllegalStateException: inner\n',
      '<testsuite name="a.CalcTest"><properties>',
      "",
    ];
    for (const cut of reports) {
      const dir = await tree(OLD);
      const before = await snapshotForMigration(dir);
      const runner: MavenRunner = async () => {
        await writeFile(join(dir, "target", "surefire-reports", "TEST-a.CalcTest.xml"), cut);
        return {
          exitCode: 1,
          timedOut: false,
          durationMs: 1,
          outputTail: "",
          results: {},
        } as never;
      };
      const verdict = await challengeTestMigration(before, manifest, dir, {
        javaHome: "/jdk",
        runner,
        pit: false,
        emit: () => undefined,
      });
      expect(verdict.ok).toBe(false);
      const evidence = verdict.ok ? [] : verdict.refusals.map((r) => r.evidence);
      const text = evidence.find((e) => e.startsWith("Maven ran and exited 1")) ?? "";
      expect(text).toContain("a.CalcTest: ");
      expect(text).not.toContain("could not run");
      expect(text).not.toContain("malformed XML");
      if (cut !== "" && cut.includes("error"))
        expect(text).toContain(
          "java.lang.Error: cut; caused by java.lang.IllegalStateException: inner",
        );
      else expect(text).toContain("its report is cut off");
    }
  });
});
