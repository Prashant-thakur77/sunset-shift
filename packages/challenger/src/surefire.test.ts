import { describe, expect, it } from "vitest";
import { classMajor } from "./class-version.js";
import {
  decodeEntities,
  methodName,
  parseXml,
  readSurefireReports,
  readSurefireXml,
} from "./surefire.js";
import { recordedXml } from "./test-support/fixture.js";

describe("Surefire XML", () => {
  it("reads the recorded reports", async () => {
    const r = readSurefireReports(await recordedXml());
    expect(r["com.example.calc.CalculatorTest#evenNumbers"]).toEqual({
      executed: 3,
      passed: 3,
      failed: 0,
      skipped: 0,
    });
    expect(Object.keys(r)).toHaveLength(8);
  });

  it("counts failures, errors and skips, inside testsuites too", () => {
    const xml = `<testsuites><testsuite name="S"><testcase name="a()"><failure message="x"/></testcase>
<testcase name="b" classname="C"><error/></testcase><testcase name="c &amp; d" classname="C"><skipped/></testcase>
<testcase name="e" classname="C"><flakyFailure/></testcase></testsuite></testsuites>`;
    expect(readSurefireXml(xml)).toEqual({
      "S#a": { executed: 1, passed: 0, failed: 1, skipped: 0 },
      "C#b": { executed: 1, passed: 0, failed: 1, skipped: 0 },
      "C#c & d": { executed: 0, passed: 0, failed: 0, skipped: 1 },
      "C#e": { executed: 1, passed: 1, failed: 0, skipped: 0 },
    });
  });

  it("refuses entities, malformed XML and non-reports", () => {
    expect(() => parseXml('<!DOCTYPE x [<!ENTITY a "aaaa">]><x>&a;</x>')).toThrow("DOCTYPE");
    expect(() => parseXml("<testsuite><testcase></testsuite>")).toThrow("malformed");
    expect(() => readSurefireXml("<other/>")).toThrow("no testsuite");
    expect(() => readSurefireXml('<testsuite><testcase classname="C"/></testsuite>')).toThrow(
      "without a name",
    );
    expect(() => decodeEntities("&bogus;")).toThrow("undeclared");
    expect(decodeEntities("&#65;&#x42;&lt;&gt;&quot;&apos;")).toBe("AB<>\"'");
    expect(methodName("adds(int, int)[2]")).toBe("adds");
  });
});

describe("class version", () => {
  it("reads bytes 6 and 7", () => {
    expect(classMajor(Uint8Array.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61]))).toBe(61);
    expect(() => classMajor(Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 61]))).toThrow(
      "not a class file",
    );
    expect(() => classMajor(Uint8Array.from([0xca]))).toThrow("not a class file");
  });
});
