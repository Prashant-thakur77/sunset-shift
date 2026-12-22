import type { Verdict } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { evaluate, type Observed } from "./challenge.js";
import {
  buildStop,
  compilerErrorLine,
  failedGoal,
  firstMavenErrors,
  groupFailures,
  innermostCause,
  MAX_CAUSE_PART,
  NO_MESSAGE,
  oneLine,
  problemCause,
  readCompilerErrors,
  readFailureCauses,
  readSurefireFailures,
  rootCause,
  stoppedAtCompile,
} from "./failure-text.js";
import type { Manifest } from "./manifest.js";
import { readSurefireReports } from "./surefire.js";
import {
  CONFIG_SERVER_INIT_REPORT,
  ENFORCER_CONSOLE,
  NO_CLASS_DEF_REPORT,
  springDataEbeanReport,
  TEST_COMPILE_CONSOLE,
} from "./test-support/failure-fixtures.js";

const WORKTREE = "/home/u/.cache/sunset shift/wt/config-server";
const SPRING_CAUSE =
  "java.lang.IllegalStateException: Failed to load ApplicationContext; caused by io.ebean.config.BeanNotEnhancedException: Bean class org.example.User is not enhanced?";

describe("root cause of a failing test", () => {
  it("names the exception and the innermost Caused by", () => {
    const causes = readFailureCauses([springDataEbeanReport(2)]);
    expect(Object.values(causes)).toEqual([SPRING_CAUSE, SPRING_CAUSE]);
  });

  it("takes type and cause of an error without a message", () => {
    expect(Object.values(readFailureCauses([CONFIG_SERVER_INIT_REPORT]))).toEqual([
      "java.lang.NoClassDefFoundError; caused by java.lang.ClassNotFoundException: org.junit.runner.manipulation.Filter",
    ]);
  });

  it("cuts each part to one line of 300 characters", () => {
    const long = `nested exception is ${"x".repeat(1000)}`;
    const cause = rootCause("a.B", `first\nsecond ${long}`, `a.B\nCaused by: c.D: ${long}`);
    const [head, inner] = cause.split("; caused by ");
    expect(head?.length).toBe(MAX_CAUSE_PART);
    expect(inner?.length).toBe(MAX_CAUSE_PART);
    expect(cause).not.toContain("\n");
  });

  it("leaves out a cause equal to the exception, and falls back to the trace", () => {
    expect(rootCause("a.B", "m", "a.B: m\nCaused by: a.B: m")).toBe("a.B: m");
    expect(rootCause(undefined, undefined, "a.B: from trace\n\tat x")).toBe("a.B: from trace");
    expect(rootCause(undefined, "", "")).toBe(NO_MESSAGE);
    expect(rootCause(undefined, undefined, "Caused by: c.D: x")).toBe(
      "Caused by: c.D: x; caused by c.D: x",
    );
    expect(innermostCause("Caused by: ")).toBeUndefined();
    expect(problemCause("a.B: text only")).toBe("a.B: text only");
    expect(problemCause([])).toBe(NO_MESSAGE);
    expect(oneLine("a \n\t b")).toBe("a b");
  });

  it("keeps the first cause of a parameterized test and skips a malformed report", () => {
    const xml = `<testsuite name="T"><testcase name="p[1]" classname="T"><failure message="one" type="E"/></testcase><testcase name="p[2]" classname="T"><failure message="two" type="E"/></testcase></testsuite>`;
    expect(readFailureCauses([xml, "<broken"])).toEqual({ "T#p": "E: one" });
    expect(() => readSurefireFailures(["<broken"])).toThrow();
    const nested = `<testsuites><testsuite name="S"><testcase name="m"><error/></testcase></testsuite></testsuites>`;
    expect(readSurefireFailures([nested])).toEqual([
      { className: "S", name: "m", cause: NO_MESSAGE },
    ]);
  });
});

describe("grouping failing tests", () => {
  it("makes one line of 48 tests with one cause", () => {
    const failures = readSurefireFailures([springDataEbeanReport(48)]);
    const lines = groupFailures(
      failures.map((f) => ({ test: `${f.className}#${f.name}`, cause: f.cause })),
    );
    expect(lines).toEqual([
      `48 tests: ${SPRING_CAUSE} (org.example.repo.Repo0Test#query0, org.example.repo.Repo0Test#query14, org.example.repo.Repo0Test#query21, …)`,
    ]);
  });

  it("puts the ExceptionInInitializerError before the NoClassDefFoundError it explains", () => {
    const lines = groupFailures(
      readSurefireFailures([NO_CLASS_DEF_REPORT]).map((f) => ({ test: f.name, cause: f.cause })),
    );
    expect(lines[0]).toMatch(
      /^1 test: java\.lang\.ExceptionInInitializerError; caused by java\.lang\.reflect\.InaccessibleObjectException/,
    );
    expect(lines[1]).toBe(
      "3 tests: java.lang.NoClassDefFoundError: Could not initialize class org.example.cache.Registry (b, c, d)",
    );
  });

  it("orders by count then text and says how many groups are left out", () => {
    const items = [];
    for (let g = 0; g < 20; g++)
      for (let t = 0; t <= g % 3; t++) items.push({ test: `T#${g}_${t}`, cause: `cause ${g}` });
    const lines = groupFailures(items);
    expect(lines).toHaveLength(16);
    expect(lines[0]).toBe("3 tests: cause 11 (T#11_0, T#11_1, T#11_2)");
    expect(lines[15]).toBe("5 more groups of failing tests (5 tests)");
    expect(groupFailures(items.slice(0, 2), 1)).toEqual([
      "1 test: cause 0 (T#0_0)",
      "1 more group of failing tests (1 tests)",
    ]);
  });

  it("grows less than quadratically: 5,000 failing tests take at most 15 times as long as 1,000", () => {
    const group = (xml: string) =>
      groupFailures(
        readSurefireFailures([xml]).map((f) => ({
          test: `${f.className}#${f.name}`,
          cause: f.cause,
        })),
      );
    // Best of three runs, so a pause of a shared machine or coverage does not decide.
    const bestOfThree = (xml: string) => {
      let best = Number.POSITIVE_INFINITY;
      let lines: string[] = [];
      for (let run = 0; run < 3; run++) {
        const started = performance.now();
        lines = group(xml);
        best = Math.min(best, performance.now() - started);
      }
      return { best, lines };
    };
    const small = bestOfThree(springDataEbeanReport(1000));
    const large = bestOfThree(springDataEbeanReport(5000));
    expect(small.lines[0]).toMatch(/^1000 tests: /);
    expect(large.lines).toHaveLength(1);
    expect(large.lines[0]).toMatch(/^5000 tests: /);
    // Linear work takes about 5 times as long, quadratic about 25 times. The 20 ms floor keeps
    // timer noise on a fast run from deciding.
    expect(large.best).toBeLessThanOrEqual(15 * Math.max(small.best, 20));
  });
});

describe("why a build stopped", () => {
  it("lists the compiler's errors once, relative to the worktree, with the symbol", () => {
    const console = TEST_COMPILE_CONSOLE(WORKTREE);
    expect(stoppedAtCompile(console)).toBe(true);
    expect(failedGoal(console)).toBe("testCompile");
    expect(readCompilerErrors(console, WORKTREE).map(compilerErrorLine)).toEqual([
      "src/test/java/org/example/config/ConfigServerApplicationTests.java:3: package org.junit does not exist",
      "src/test/java/org/example/config/ConfigServerApplicationTests.java:9: cannot find symbol; symbol: class Test",
    ]);
    expect(buildStop(console, WORKTREE)?.summary).toBe(
      "the build stopped at testCompile with 2 compiler errors",
    );
  });

  it("keeps a path outside the worktree and cuts the list at 15", () => {
    const lines = Array.from(
      { length: 20 },
      (_, i) => `[ERROR] /elsewhere/A.java:[${i + 1},1] broken`,
    ).join("\n");
    const stop = buildStop(
      `${lines}\n[ERROR] Failed to execute goal x:y:1:compile (c) on p`,
      "/wt",
    );
    expect(stop?.details).toHaveLength(16);
    expect(stop?.details[0]).toBe("/elsewhere/A.java:1: broken");
    expect(stop?.details[15]).toBe("5 more compiler errors");
    expect(readCompilerErrors("[ERROR] A.java:[0,1] x\n[ERROR]   symbol: y", "")).toEqual([]);
  });

  it("gives the first [ERROR] lines of another stop, not Maven's help text", () => {
    expect(firstMavenErrors(ENFORCER_CONSOLE)).toEqual([
      expect.stringMatching(
        /^Failed to execute goal org\.apache\.maven\.plugins:maven-enforcer-plugin/,
      ),
    ]);
    expect(buildStop(ENFORCER_CONSOLE, "")?.summary).toBe("the build stopped at enforce");
    expect(buildStop("[ERROR] Could not resolve dependencies for project x", "")?.summary).toBe(
      "the build failed",
    );
    expect(buildStop("BUILD FAILURE", "")).toBeUndefined();
    expect(firstMavenErrors("[ERROR] a\n[ERROR] a\n[ERROR] b\n[ERROR] c", 2)).toEqual(["a", "b"]);
  });
});

describe("refusals with causes", () => {
  const ID = "org.example.config.ConfigServerApplicationTests#contextLoads";
  const manifest = {
    totals: { passed: 1 },
    results: { [ID]: { executed: 1, passed: 1, failed: 0, skipped: 0 } },
    failingBefore: [],
    inventory: { methods: [], files: [], errors: [] },
    settings: { flags: [], lists: {}, files: {}, modules: [] },
    classVersion: { target: 61, observed: [52], sourceClasses: [] },
  } as unknown as Manifest;
  const observed = (build: Observed["build"]): Observed => ({
    inventory: { methods: [], files: [], errors: [] } as unknown as Observed["inventory"],
    settings: { flags: [], lists: {}, files: {}, modules: [] },
    build,
    classes: [{ file: "A.class", major: 61 }],
    sourceClasses: [],
    dir: WORKTREE,
  });
  const refusals = (v: Verdict) => (v.ok ? [] : v.refusals);

  it("adds the test and its cause, without changing the evidence or the count", () => {
    const xml = CONFIG_SERVER_INIT_REPORT.replaceAll("initializationError", "contextLoads");
    const v = evaluate(
      manifest,
      observed({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: readSurefireReports([xml]),
        failureCauses: readFailureCauses([xml]),
        outputTail: "",
      }),
    );
    expect(refusals(v)).toEqual([
      {
        reason: "build_failed",
        evidence: `${ID} passed on the old JDK and now fails`,
        test: ID,
        cause:
          "java.lang.NoClassDefFoundError; caused by java.lang.ClassNotFoundException: org.junit.runner.manipulation.Filter",
      },
    ]);
  });

  it("starts with the compiler's errors when the tests did not compile", () => {
    const v = evaluate(
      manifest,
      observed({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: {},
        outputTail: TEST_COMPILE_CONSOLE(WORKTREE),
      }),
    );
    const [first, ...rest] = refusals(v);
    expect(first?.evidence.split("\n")).toEqual([
      "Maven exited 1: the build stopped at testCompile with 2 compiler errors",
      "src/test/java/org/example/config/ConfigServerApplicationTests.java:3: package org.junit does not exist",
      "src/test/java/org/example/config/ConfigServerApplicationTests.java:9: cannot find symbol; symbol: class Test",
    ]);
    expect(rest.map((r) => r.reason)).toEqual(["test_count_dropped"]);
  });

  it("keeps a one-line tail when the console names no error", () => {
    const v = evaluate(
      manifest,
      observed({
        exitCode: 1,
        timedOut: false,
        durationMs: 1,
        reportFiles: [],
        results: { [ID]: { executed: 1, passed: 1, failed: 0, skipped: 0 } },
        outputTail: "line one\nBUILD FAILURE",
      }),
    );
    expect(refusals(v)[0]?.evidence).toBe("Maven exited 1: line one BUILD FAILURE");
  });
});
