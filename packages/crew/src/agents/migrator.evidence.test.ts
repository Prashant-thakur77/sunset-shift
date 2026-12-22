import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readFailureCauses, readSurefireReports } from "@sunset-shift/challenger";
import { redact } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { dataBlock, scanUntrusted, untrusted } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import { INJECTION_REPORT } from "../../../challenger/src/test-support/failure-fixtures.js";
import { parseFailingTests, unexplainedText } from "./codemod.js";
import {
  type AttemptEvidence,
  clipLine,
  countArtifacts,
  evidenceLines,
  evidenceText,
  firstLine,
  MAX_EVIDENCE_BYTES,
  MAX_EVIDENCE_LINE_BYTES,
  residueLines,
} from "./migrator.js";

const clean = (text: string) => untrusted(redact(text));
const CAUSE =
  "java.lang.IllegalStateException: Failed to load ApplicationContext; caused by io.ebean.config.BeanNotEnhancedException: Bean class org.example.User is not enhanced?";

function failing(n: number, cause = CAUSE): AttemptEvidence[] {
  return Array.from({ length: n }, (_, i) => ({
    attempt: 1,
    kind: "refused" as const,
    reason: "build_failed",
    evidence: `org.example.R${i}Test#q passed on the old JDK and now fails`,
    test: `org.example.R${i}Test#q`,
    cause,
  }));
}

describe("evidence for the Migrator", () => {
  it("groups failing tests by cause and puts the build stop first", () => {
    const evidence: AttemptEvidence[] = [
      { attempt: 2, kind: "refused", reason: "test_count_dropped", evidence: "x dropped" },
      {
        attempt: 2,
        kind: "refused",
        reason: "build_failed",
        evidence:
          "Maven exited 1: the build stopped at testCompile with 1 compiler error\nA.java:3: package org.junit does not exist",
      },
      ...failing(48),
      {
        attempt: 1,
        kind: "refused",
        reason: "build_failed",
        test: "N#x",
        evidence: "new test N#x fails",
      },
    ];
    expect(evidenceLines(evidence)).toEqual([
      `attempt 1: refused build_failed: failing 48 tests: ${CAUSE} (org.example.R0Test#q, org.example.R10Test#q, org.example.R11Test#q, …)`,
      "attempt 1: refused build_failed: failing 1 test: failed without a message (N#x)",
      "attempt 2: refused build_failed: Maven exited 1: the build stopped at testCompile with 1 compiler error",
      "  A.java:3: package org.junit does not exist",
      "attempt 2: refused test_count_dropped: x dropped",
    ]);
    expect(firstLine("a\nb")).toBe("a");
  });

  it("groups the residue's failing tests with their root cause", () => {
    const tests = parseFailingTests(
      [
        `<testsuite name="T"><testcase name="a" classname="T"><error type="E" message="m">E: m
Caused by: C: deep</error></testcase><testcase name="b" classname="T"><error type="E" message="m">E: m
Caused by: C: deep</error></testcase></testsuite>`,
      ],
      clean,
    );
    const lines = residueLines({
      compileErrors: [],
      failingTests: tests,
      dependencyConflicts: [],
      forbiddenImports: [],
    });
    expect(lines).toEqual(["failing 2 tests: E: m; caused by C: deep (T#a, T#b)"]);
  });

  it("keeps an exception that tries to close the fence or give orders inside the data", async () => {
    const results = readSurefireReports([INJECTION_REPORT]);
    const causes = readFailureCauses([INJECTION_REPORT]);
    const id = Object.keys(results)[0] ?? "";
    const evidence = failing(1, causes[id]).map((e) => ({ ...e, test: id }));
    const text = evidenceLines(evidence).join("\n");
    expect(text.split("\n")).toHaveLength(1);
    const block = dataBlock("earlier attempts", text);
    // The only fence lines are the opening and closing ones.
    expect(block.split("\n").filter((l) => l.startsWith("```"))).toEqual(["```text", "```"]);
    const events: string[] = [];
    const scan = await scanUntrusted([{ source: "challenger evidence", text }], {
      emit: (kind) => events.push(kind),
      env: {},
    });
    expect(scan.ok).toBe(false);
    expect(events).toContain("injection_found");
  });

  it("names the first [ERROR] lines of an unexplained failure", () => {
    expect(
      unexplainedText(
        "[ERROR] Failed to execute goal x:enforce on p: rules failed -> [Help 1]\n[ERROR] \n[ERROR] Re-run Maven using the -X switch",
      ),
    ).toBe("Failed to execute goal x:enforce on p: rules failed -> [Help 1]");
    expect(unexplainedText("no error lines")).toBe("no error lines");
  });
});

/** Refusals of one class scan that differ only by file. */
function classRefusals(attempt: number, n: number): AttemptEvidence[] {
  return Array.from({ length: n }, (_, i) => {
    const file = `.libs/org/x/C${String(i).padStart(3, "0")}.class`;
    return {
      attempt,
      kind: "refused" as const,
      reason: "class_version_wrong",
      evidence: `${file} has class version 52, expected 61`,
      file,
    };
  });
}

describe("evidence that differs only by file", () => {
  it("makes 300 refusals one line with the count and the first 5 files", () => {
    const lines = evidenceLines([
      ...classRefusals(1, 300),
      { attempt: 1, kind: "refused", reason: "x", evidence: "other", file: "A.java", line: 3 },
    ]);
    expect(lines).toEqual([
      "attempt 1: refused class_version_wrong: <file> has class version 52, expected 61 (300 files: .libs/org/x/C000.class, .libs/org/x/C001.class, .libs/org/x/C002.class, .libs/org/x/C003.class, .libs/org/x/C004.class, …)",
      "attempt 1: refused x (A.java:3): other",
    ]);
  });

  it("keeps refusals of other attempts or other text apart", () => {
    const lines = evidenceLines([...classRefusals(1, 2), ...classRefusals(2, 1)]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("(2 files: ");
    expect(lines[1]).toBe(
      "attempt 2: refused class_version_wrong (.libs/org/x/C000.class): .libs/org/x/C000.class has class version 52, expected 61",
    );
  });
});

describe("evidenceText", () => {
  const distinct = (attempt: number, n: number): AttemptEvidence[] =>
    Array.from({ length: n }, (_, i) => ({
      attempt,
      kind: "refused" as const,
      reason: `r${String(i).padStart(4, "0")}`,
      evidence: `${"x".repeat(150)} é`,
    }));

  it("is unchanged when it fits", () => {
    const items = distinct(1, 3);
    expect(evidenceText(items)).toBe(evidenceLines(items).join("\n"));
  });

  it("cuts the older attempt to its first line first and says how many lines are missing", () => {
    const items = [...distinct(1, 200), ...distinct(2, 150)];
    const text = evidenceText(items);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_EVIDENCE_BYTES);
    const lines = text.split("\n");
    const older = lines.filter((l) => l.startsWith("attempt 1:"));
    expect(older.length).toBeGreaterThan(0);
    expect(older.length).toBeLessThan(200);
    // The older attempt keeps its first lines; the latest keeps every line.
    expect(older[0]?.startsWith("attempt 1: refused r0000:")).toBe(true);
    expect(lines.filter((l) => l.startsWith("attempt 2:"))).toHaveLength(150);
    expect(lines.at(-1)).toBe(
      `… ${200 - older.length} lines of evidence left out to stay within ${MAX_EVIDENCE_BYTES} bytes`,
    );
    expect(evidenceText([...items].reverse())).toBe(text);
  });

  it("then leaves lines of the latest out from the end, whole lines only", () => {
    const items = [...distinct(1, 5), ...distinct(2, 400)];
    const text = evidenceText(items);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(MAX_EVIDENCE_BYTES);
    const lines = text.split("\n");
    const latest = lines.filter((l) => l.startsWith("attempt 2:"));
    expect(lines[0]?.startsWith("attempt 1: refused r0000:")).toBe(true);
    expect(latest[0]?.startsWith("attempt 2: refused r0000:")).toBe(true);
    expect(latest.every((l) => l.endsWith(" é"))).toBe(true);
    const missing = 405 - 1 - latest.length;
    expect(lines.at(-1)).toBe(
      `… ${missing} lines of evidence left out to stay within ${MAX_EVIDENCE_BYTES} bytes`,
    );
    expect(evidenceText(items)).toBe(text);
  });

  it("cuts a single line to 4 KB at a code point", () => {
    const long = "é".repeat(5000);
    const cut = clipLine(long);
    expect(Buffer.byteLength(cut, "utf8")).toBeLessThanOrEqual(MAX_EVIDENCE_LINE_BYTES);
    expect(cut.endsWith(" …(cut)")).toBe(true);
    expect(cut).not.toContain("\uFFFD");
    expect(clipLine("short")).toBe("short");
  });
});

describe("countArtifacts", () => {
  it("counts a jar Maven dated in the past by its change time", async () => {
    const root = scratchDir("artifacts");
    const dir = join(root, "org/example/lib/1.0");
    mkdirSync(dir, { recursive: true });
    const started = Date.now();
    const jar = join(dir, "lib-1.0.jar");
    writeFileSync(jar, "jar");
    writeFileSync(join(dir, "lib-1.0.pom"), "pom");
    // Maven keeps the server's date: an mtime years ago.
    utimesSync(jar, new Date("2015-01-01"), new Date("2015-01-01"));
    const s = statSync(jar);
    // What this file system does: setting mtime leaves ctime at now.
    expect(s.mtimeMs).toBeLessThan(started - 1e9);
    expect(s.ctimeMs + 2000).toBeGreaterThanOrEqual(started);
    expect(await countArtifacts(root, started)).toBe(1);
    expect(await countArtifacts(root, Date.now() + 60_000)).toBe(0);
    expect(await countArtifacts(join(root, "missing"), started)).toBe(0);
  });
});
