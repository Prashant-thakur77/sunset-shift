import { markerComment, pullRequestMarkers } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import { javaOfClassMajor, plainName, pullRequestText } from "./pr-text.js";

const base = {
  module: "process-control",
  pack: "java17",
  fromClassMajor: 52,
  toClassMajor: 61,
  packaging: "jar",
  testsRun: 60,
  callsCompared: 12,
};

describe("pullRequestText", () => {
  it("says what a library change is for, what was checked and what was not", () => {
    const text = pullRequestText(base);
    expect(text.split("\n\n")).toEqual([
      "Sunset Shift migrates process-control from Java 8 to Java 17 with the java17 pack.",
      "On purpose: compiled classes need Java 17 from now on. This is what the change is for. If other projects use it as a library, they need Java 17 too: release it as a new major version or keep a branch for the older Java.",
      "Checked: the 60 tests that passed before the change ran again on Java 17 and pass; the test files are unchanged; 12 recorded calls compared.",
      "Not checked: the application was not started in its real surroundings.",
    ]);
  });

  it("names the packages opened for the tests only, after the sentence of what was not checked", () => {
    const none = pullRequestText({ ...base, testOnlyOpens: [] });
    expect(none).toBe(pullRequestText(base));
    const one = pullRequestText({ ...base, testOnlyOpens: ["java.base/java.lang"] });
    expect(one.split("\n\n").at(-1)).toBe(
      "Not checked: the application was not started in its real surroundings. The tests run with java.base/java.lang opened (--add-opens). If the library itself needs that, a program that uses it on Java 17 has to open the package too.",
    );
    const two = pullRequestText({
      ...base,
      testOnlyOpens: ["java.base/java.lang", "java.base/java.util"],
    });
    expect(two).toContain("The tests run with java.base/java.lang, java.base/java.util opened");
  });

  it("leaves the library advice and the calls out for a parent module with none", () => {
    const text = pullRequestText({ ...base, packaging: "war", callsCompared: 0 });
    expect(text).not.toContain("major version");
    expect(text).not.toContain("recorded call");
    expect(text).toContain(
      "Checked: the 60 tests that passed before the change ran again on Java 17 and pass; the test files are unchanged.",
    );
  });

  it("leaves a missing or zero number out and never prints 0", () => {
    const text = pullRequestText({
      ...base,
      testsRun: undefined,
      callsCompared: undefined,
      fromClassMajor: undefined,
    });
    expect(text).toContain("migrates process-control to Java 17 with");
    expect(text).toContain("Checked: the test files are unchanged.");
    expect(pullRequestText({ ...base, testsRun: 0 })).not.toContain(" 0 ");
    expect(pullRequestText({ ...base, testsRun: Number.NaN })).not.toContain("NaN");
  });

  it("says the tests ran again, counting one, some failing, all failing and an unknown Java", () => {
    expect(pullRequestText({ ...base, testsRun: 1, failedBefore: 0 })).toContain(
      "the 1 test that passed before the change ran again on Java 17 and passes; the test files",
    );
    expect(pullRequestText({ ...base, failedBefore: 2 })).toContain(
      "the 58 tests that passed before the change ran again on Java 17 and pass (2 more already failed before it); the test files",
    );
    for (const failedBefore of [60, 70]) {
      const text = pullRequestText({ ...base, failedBefore });
      expect(text).not.toContain("ran again");
      expect(text).toContain("Checked: the test files are unchanged; 12");
    }
    expect(pullRequestText({ ...base, toClassMajor: undefined })).toContain(
      "ran again on the new Java and pass",
    );
  });

  it("adds the library sentence for jar, bundle, maven-plugin and pom only", () => {
    for (const packaging of ["jar", "bundle", "maven-plugin", "pom"]) {
      expect(pullRequestText({ ...base, packaging })).toContain("as a library");
    }
    for (const packaging of ["war", "ear"]) {
      expect(pullRequestText({ ...base, packaging })).not.toContain("as a library");
    }
  });

  it("gives the same text for the same input", () => {
    expect(pullRequestText(base)).toBe(pullRequestText({ ...base }));
  });

  it("keeps a name with an at sign or a backtick harmless", () => {
    const text = pullRequestText({ ...base, module: "@octo/`x`<!-- y -->\n", pack: "a@b" });
    expect(text).not.toContain("@");
    expect(text).not.toContain("`");
    expect(text).not.toContain("<!--");
    expect(plainName("a@b`c")).toBe("a(at)b'c");
  });

  it("leaves the markers as the client appends them, still found by the reconcile code", () => {
    const marker = "sunset-shift:pr:abc123";
    const body = `${pullRequestText(base)}\n\n${markerComment(marker)}`;
    expect(pullRequestMarkers(body)).toEqual([markerComment(marker)]);
    expect(
      pullRequestMarkers(`${pullRequestText({ ...base, module: "<!-- sunset-shift:pr:x -->" })}`),
    ).toEqual([]);
  });

  it("maps class versions to Java versions", () => {
    expect(javaOfClassMajor(52)).toBe(8);
    expect(javaOfClassMajor(65)).toBe(21);
    expect(javaOfClassMajor(3)).toBeUndefined();
    expect(javaOfClassMajor(undefined)).toBeUndefined();
  });
});

describe("pullRequestText: person refusals", () => {
  it("leaves the text as it is without any", () => {
    expect(pullRequestText({ ...base, personRefusals: [] })).toBe(pullRequestText(base));
  });

  it("adds one redacted, escaped paragraph each, cut to 400 characters", () => {
    const text = pullRequestText({
      ...base,
      personRefusals: [
        "ping @owner\nuse `new API` <b>now</b> ghp_abcdefghijklmnopqrstuvwxyz0123456789",
        "y".repeat(500),
      ],
    });
    const paragraphs = text.split("\n\n").filter((p) => p.startsWith("A person refused"));
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]).toBe(
      "A person refused an earlier patch of this module: ping (at)owner use 'new API' _b_now_/b_ [redacted]",
    );
    expect(paragraphs[1]).toBe(
      `A person refused an earlier patch of this module: ${"y".repeat(400)}`,
    );
  });
});

describe("pullRequestText: version moves", () => {
  const tail =
    "Commits before the last one on this pull request are earlier attempts of the crew that it dropped; please judge the whole change against the base branch, not against them.";
  const paragraphs = (versionMoves?: { name: string; from: string; to: string }[]) =>
    pullRequestText({ ...base, versionMoves }).split("\n\n");

  it("names the moves after Checked", () => {
    const p = paragraphs([
      { name: "spring-boot-starter-parent", from: "2.2.6.RELEASE", to: "2.5.5" },
      { name: "jacoco-maven-plugin", from: "0.8.3", to: "0.8.16" },
    ]);
    expect(p[2]).toMatch(/^Checked:/);
    expect(p[3]).toBe(
      `Against the base branch: spring-boot-starter-parent 2.2.6.RELEASE to 2.5.5; jacoco-maven-plugin 0.8.3 to 0.8.16. Every other version is the one the base branch has. ${tail}`,
    );
  });

  it("says no version is changed for an empty list", () => {
    expect(paragraphs([])[3]).toBe(`Against the base branch: no version is changed. ${tail}`);
  });

  it("leaves the text as it is when the field is missing", () => {
    expect(pullRequestText({ ...base, versionMoves: undefined })).toBe(pullRequestText(base));
  });

  it("names at most 12 and counts the rest", () => {
    const moves = Array.from({ length: 15 }, (_, i) => ({ name: `m${i}`, from: "1", to: "2" }));
    const text = paragraphs(moves)[3] ?? "";
    expect(text).toContain(
      "m11 1 to 2; and 3 more. Every other version is the one the base branch has.",
    );
    expect(text).not.toContain("m12");
  });

  it("makes names plain", () => {
    const text = paragraphs([{ name: "@bob", from: "1", to: "2" }])[3] ?? "";
    expect(text).toContain("(at)bob 1 to 2");
  });
});

describe("pullRequestText: cured refusals", () => {
  const withCured = (curedRefusals: string[]) =>
    pullRequestText({ ...base, curedRefusals }).split("\n\n");

  it("leaves the text as it is without any", () => {
    expect(pullRequestText({ ...base, curedRefusals: [] })).toBe(pullRequestText(base));
  });

  it("adds one paragraph after Checked for one or more, at most three", () => {
    const one = withCured(["Guice 3.0 is too old"]);
    expect(one[3]).toBe(
      `Asked for by the crew's own checks: an earlier attempt was refused with "Guice 3.0 is too old". This patch passes the same checks.`,
    );
    expect(one[2]).toMatch(/^Checked:/);
    expect(one[4]).toMatch(/^Not checked:/);
    const four = withCured(["a", "b", "c", "d"]);
    expect(four[3]).toContain('with "a"; "b"; "c". This');
  });

  it("cuts a long one, changes quotes and neutralises a backtick and a mention", () => {
    const long = withCured(["x".repeat(500)])[3] ?? "";
    expect(long).toContain(`"${"x".repeat(300)}"`);
    expect(long).not.toContain("x".repeat(301));
    const odd = withCured(['say "hi" `rm` @bob'])[3] ?? "";
    expect(odd).toContain(`"say 'hi' 'rm' (at)bob"`);
  });
});
