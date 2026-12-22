import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Verdict } from "@sunset-shift/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluate, type Observed } from "./challenge.js";
import {
  CUT_OFF,
  cutProblemCause,
  isReadableReport,
  MAX_UNREADABLE_SUMMARY,
  readReportFailures,
  reportClass,
  textReportCause,
  unreadableCause,
  unreadableSummary,
} from "./failure-text.js";
import type { Manifest } from "./manifest.js";
import {
  buildErrorText,
  loadReportFiles,
  type MavenResult,
  runMaven,
  UnreadableReportError,
} from "./maven.js";
import { runPackage } from "./packaging.js";
import { copyFixture, scratch } from "./test-support/fixture.js";

const INACCESSIBLE =
  "java.lang.reflect.InaccessibleObjectException: Unable to make field private final byte[] java.lang.String.value accessible; caused by java.lang.IllegalAccessException: module java.base does not open java.lang";

/** Cut in the middle of an `<error>` element, as in the rehearsal of 22 December. */
const CUT_IN_ERROR = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="io.just.EvaluatorTest" tests="2" failures="0" errors="1">
  <testcase name="adds" classname="io.just.EvaluatorTest" time="0.01"/>
  <testcase name="reflects" classname="io.just.EvaluatorTest" time="0.02">
    <error message="Unable to make field private final byte[] java.lang.String.value accessible" type="java.lang.reflect.InaccessibleObjectException">java.lang.reflect.InaccessibleObjectException: Unable to make field
	at java.base/java.lang.reflect.AccessibleObject.checkCanSetAccessible(AccessibleObject.java:354)
Caused by: java.lang.IllegalAccessException: module java.base does not open java.lang
	at io.just.Evaluator.reflect(Evalu`;

/** Cut before any `<testcase>`. */
const CUT_BEFORE_TESTCASE = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="io.just.ParserTest" tests="3">
  <properties>
    <property name="java.version" value="17"/>`;

const PARSER_TXT = `-------------------------------------------------------------------------------
Test set: io.just.ParserTest
-------------------------------------------------------------------------------
Tests run: 3, Failures: 0, Errors: 1, Skipped: 0, Time elapsed: 0.1 s <<< FAILURE! -- in io.just.ParserTest
io.just.ParserTest.parses -- Time elapsed: 0.01 s <<< ERROR!
java.lang.NoClassDefFoundError: javax/xml/bind/JAXBException
	at io.just.Parser.<init>(Parser.java:10)
Caused by: java.lang.ClassNotFoundException: javax.xml.bind.JAXBException
	at java.base/java.net.URLClassLoader.findClass(URLClassLoader.java:445)
`;

const FAILING = `<testsuite name="io.just.MathTest"><testcase classname="io.just.MathTest" name="sums"><failure type="java.lang.AssertionError" message="expected 2"/></testcase></testsuite>`;

const DIR = "target/surefire-reports";

describe("a cut-off report", () => {
  it("is never readable, an empty file neither", () => {
    expect(isReadableReport(CUT_IN_ERROR)).toBe(false);
    expect(isReadableReport(CUT_BEFORE_TESTCASE)).toBe(false);
    expect(isReadableReport("")).toBe(false);
    expect(isReadableReport(FAILING)).toBe(true);
  });

  it("takes the test class from the file name", () => {
    expect(reportClass(`${DIR}/TEST-io.just.EvaluatorTest.xml`)).toBe("io.just.EvaluatorTest");
    expect(reportClass("a\\b\\TEST-x.Y.xml")).toBe("x.Y");
    expect(reportClass("")).toBe("(unknown)");
  });

  it("names the type, message and first Caused by of the cut element", () => {
    expect(cutProblemCause(CUT_IN_ERROR)).toBe(INACCESSIBLE);
    expect(cutProblemCause(CUT_BEFORE_TESTCASE)).toBeUndefined();
    expect(cutProblemCause("")).toBeUndefined();
    // Cut inside the opening tag: what is there is used.
    expect(cutProblemCause('<testsuite><testcase name="t"><failure message="boom" typ')).toBe(
      "boom",
    );
    // No attributes: the first line of the text; entities decoded, a broken one kept.
    expect(
      cutProblemCause("<testsuite><testcase><error>\n<![CDATA[java.lang.Error: a &amp; b &x"),
    ).toBe("java.lang.Error: a & b &x");
    // `<errors` is no error element.
    expect(cutProblemCause('<errors message="no"/>')).toBeUndefined();
  });

  it("falls back to the text report, then to the cut-off text", () => {
    expect(textReportCause(PARSER_TXT)).toBe(
      "java.lang.NoClassDefFoundError: javax/xml/bind/JAXBException; caused by java.lang.ClassNotFoundException: javax.xml.bind.JAXBException",
    );
    expect(textReportCause("Tests run: 1 <<< FAILURE!")).toBeUndefined();
    expect(unreadableCause(CUT_BEFORE_TESTCASE, PARSER_TXT)).toContain("NoClassDefFoundError");
    expect(unreadableCause(CUT_BEFORE_TESTCASE)).toBe(CUT_OFF);
    expect(unreadableCause("", "nothing here")).toBe(CUT_OFF);
    expect(unreadableCause(CUT_IN_ERROR, PARSER_TXT)).toBe(INACCESSIBLE);
  });

  it("keeps the failures of readable reports and adds one entry per unreadable one", () => {
    const failures = readReportFailures([
      { file: `${DIR}/TEST-io.just.MathTest.xml`, xml: FAILING },
      { file: `${DIR}/TEST-io.just.EvaluatorTest.xml`, xml: CUT_IN_ERROR },
      { file: `${DIR}/TEST-io.just.ParserTest.xml`, xml: CUT_BEFORE_TESTCASE, txt: PARSER_TXT },
      { file: `${DIR}/TEST-io.just.EmptyTest.xml`, xml: "" },
    ]);
    expect(failures).toEqual([
      {
        className: "io.just.MathTest",
        name: "sums",
        cause: "java.lang.AssertionError: expected 2",
      },
      { className: "io.just.EvaluatorTest", name: "", cause: INACCESSIBLE, unreadable: true },
      {
        className: "io.just.ParserTest",
        name: "",
        cause: expect.stringContaining("JAXBException"),
        unreadable: true,
      },
      { className: "io.just.EmptyTest", name: "", cause: CUT_OFF, unreadable: true },
    ]);
    const summary = unreadableSummary(1, failures) ?? "";
    expect(summary).toMatch(/^Maven ran and exited 1, but 3 test reports cannot be read: /);
    expect(summary).toContain(`io.just.EvaluatorTest: ${INACCESSIBLE}`);
    expect(summary).not.toContain("malformed XML");
    expect(unreadableSummary(null, failures.slice(3))).toMatch(/^Maven ran and was stopped, but 1/);
    expect(unreadableSummary(null, failures.slice(3), true)).toMatch(
      /^Maven ran and was stopped at its time limit, but 1/,
    );
    expect(unreadableSummary(null, failures.slice(3), false)).toMatch(
      /^Maven ran and was stopped, /,
    );
    expect(unreadableSummary(0, failures.slice(0, 1))).toBeUndefined();
    const many = Array.from({ length: 30 }, () => failures[1]).filter((f) => f !== undefined);
    expect((unreadableSummary(1, many) ?? "").length).toBe(MAX_UNREADABLE_SUMMARY);
  });

  it("reads the text report beside an unreadable one only", async () => {
    const root = await scratch("cut-report");
    await mkdir(join(root, DIR), { recursive: true });
    await writeFile(join(root, DIR, "io.just.ParserTest.txt"), PARSER_TXT);
    const files = await loadReportFiles(root, {
      files: [`${DIR}/TEST-io.just.MathTest.xml`, `${DIR}/TEST-io.just.ParserTest.xml`, ""],
      xml: [FAILING, CUT_BEFORE_TESTCASE, ""],
    });
    expect(files).toEqual([
      { file: `${DIR}/TEST-io.just.MathTest.xml`, xml: FAILING },
      { file: `${DIR}/TEST-io.just.ParserTest.xml`, xml: CUT_BEFORE_TESTCASE, txt: PARSER_TXT },
      { file: "", xml: "" },
    ]);
  });
});

const RAN: Omit<MavenResult, "results" | "failureCauses"> = {
  exitCode: 1,
  timedOut: false,
  durationMs: 1,
  reportFiles: [],
  outputTail: "[ERROR] There are test failures.",
};

function unreadableError(): UnreadableReportError {
  return new UnreadableReportError(
    RAN,
    readReportFailures([
      { file: `${DIR}/TEST-io.just.MathTest.xml`, xml: FAILING },
      { file: `${DIR}/TEST-io.just.EvaluatorTest.xml`, xml: CUT_IN_ERROR },
      { file: `${DIR}/TEST-io.just.EmptyTest.xml`, xml: "" },
    ]),
  );
}

describe("runMaven with a cut-off report", () => {
  it("throws an error that names the failure, never a pass", async () => {
    const dir = await copyFixture("maven");
    const bin = await scratch("bin-cut");
    const script = `#!${process.execPath}
const fs = require("node:fs");
fs.mkdirSync("target/surefire-reports", { recursive: true });
fs.writeFileSync("target/surefire-reports/TEST-io.just.EvaluatorTest.xml", ${JSON.stringify(CUT_IN_ERROR)});
fs.writeFileSync("target/surefire-reports/TEST-io.just.ParserTest.xml", "");
fs.writeFileSync("target/surefire-reports/io.just.ParserTest.txt", ${JSON.stringify(PARSER_TXT)});
console.log("[ERROR] There are test failures.");
process.exit(1);
`;
    const command = join(bin, "fake mvn.cjs");
    await writeFile(command, script);
    await chmod(command, 0o755);
    const run = runMaven({
      cwd: dir,
      args: ["test"],
      javaHome: "/jdk",
      timeoutMs: 20_000,
      command,
    });
    const error = await run.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(UnreadableReportError);
    const cut = error as UnreadableReportError;
    expect(cut.build.exitCode).toBe(1);
    expect(cut.build.reportFiles).toHaveLength(2);
    expect(cut.message).toContain(`io.just.EvaluatorTest: ${INACCESSIBLE}`);
    expect(cut.message).toContain("io.just.ParserTest: java.lang.NoClassDefFoundError");
    expect(buildErrorText(cut)).toBe(cut.message);
    expect(buildErrorText(new Error("spawn mvn ENOENT"))).toBe(
      "Maven could not run: spawn mvn ENOENT",
    );
    expect(buildErrorText(new Error("x"), "the new build could not run")).toBe(
      "the new build could not run: x",
    );
  });
});

describe("frozen_oracle with a cut-off report", () => {
  const PASSED = { executed: 1, passed: 1, failed: 0, skipped: 0 };
  const manifest = {
    totals: { passed: 2 },
    results: { "io.just.MathTest#sums": PASSED, "io.just.EvaluatorTest#adds": PASSED },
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
    dir: "/w",
  });
  const refusals = (v: Verdict) => (v.ok ? [] : v.refusals);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails the check and names each failing test with its cause", () => {
    const v = evaluate(manifest, observed(unreadableError()));
    expect(v.ok).toBe(false);
    const all = refusals(v);
    expect(all[0]?.reason).toBe("build_failed");
    expect(all[0]?.evidence).toMatch(/^Maven ran and exited 1, but 2 test reports cannot be read/);
    expect(all[0]?.evidence).not.toContain("could not");
    expect(all.slice(1)).toEqual([
      {
        reason: "build_failed",
        evidence: "io.just.MathTest#sums passed on the old JDK and now fails",
        test: "io.just.MathTest#sums",
        cause: "java.lang.AssertionError: expected 2",
      },
      {
        reason: "build_failed",
        evidence: "io.just.EvaluatorTest: its test report cannot be read",
        test: "io.just.EvaluatorTest",
        cause: INACCESSIBLE,
      },
      {
        reason: "build_failed",
        evidence: "io.just.EmptyTest: its test report cannot be read",
        test: "io.just.EmptyTest",
        cause: CUT_OFF,
      },
    ]);
  });

  it("skips tests that failed before, names new ones and redacts", () => {
    const secret = ["fake", "secret", "0042"].join("-");
    vi.stubEnv("GITHUB_TOKEN", secret);
    const leaky = FAILING.replace("expected 2", `token ${secret}`).replaceAll(
      "MathTest",
      "NewTest",
    );
    const error = new UnreadableReportError(
      { ...RAN, outputTail: "" },
      readReportFailures([
        { file: "TEST-io.just.NewTest.xml", xml: leaky },
        { file: "TEST-io.just.MathTest.xml", xml: FAILING },
        { file: "TEST-io.just.EmptyTest.xml", xml: "" },
      ]),
    );
    const before = { ...manifest, failingBefore: ["io.just.MathTest#sums"] } as Manifest;
    const all = refusals(evaluate(before, observed(error)));
    expect(all.map((r) => r.test)).toEqual([
      undefined,
      "io.just.NewTest#sums",
      "io.just.EmptyTest",
    ]);
    expect(all[1]?.evidence).toBe("new test io.just.NewTest#sums fails");
    expect(JSON.stringify(all)).not.toContain(secret);
  });

  it("says Maven was stopped at its time limit when that is why", () => {
    const error = new UnreadableReportError(
      { ...RAN, exitCode: null, timedOut: true },
      readReportFailures([{ file: "TEST-io.just.EmptyTest.xml", xml: "" }]),
    );
    expect(error.message).toMatch(
      /^Maven ran and was stopped at its time limit, but 1 test report/,
    );
    const all = refusals(evaluate(manifest, observed(error)));
    expect(all[0]?.evidence).toMatch(/^Maven ran and was stopped at its time limit/);
  });

  it("says Maven could not run only when it did not", () => {
    const all = refusals(evaluate(manifest, observed(new Error("spawn mvn ENOENT"))));
    expect(all[0]?.evidence).toBe("Maven could not run: spawn mvn ENOENT");
  });
});

describe("packaging with a cut-off report", () => {
  it("is not run, with the report's text instead of 'could not run'", async () => {
    const outcome = await runPackage("/w", {
      javaHome: "/jdk",
      runner: async () => {
        throw unreadableError();
      },
      env: {},
    });
    expect(outcome.status).toBe("not_run");
    const reason = outcome.status === "not_run" ? outcome.reason : "";
    expect(reason).toContain(`io.just.EvaluatorTest: ${INACCESSIBLE}`);
    expect(reason).not.toContain("could not run");
    const plain = await runPackage("/w", {
      javaHome: "/jdk",
      runner: async () => {
        throw new Error("spawn mvn ENOENT");
      },
      env: {},
    });
    expect(plain.status === "not_run" ? plain.reason : "").toBe(
      "Maven could not run: spawn mvn ENOENT",
    );
  });
});
