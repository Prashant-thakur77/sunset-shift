import { describe, expect, it } from "vitest";
import { mavenCause } from "./maven-cause.js";

const SUMMARY = [
  "[INFO] Reactor Summary for catalyst 1.0:",
  "[INFO] catalyst-core ........................ FAILURE [  1.2 s]",
  "[INFO] catalyst-web ......................... SKIPPED",
  "[ERROR] -> [Help 1]",
  "[ERROR] To see the full stack trace of the errors, re-run Maven with the -e switch.",
  "[ERROR] Re-run Maven using the -X switch to enable full debug logging.",
].join("\n");

const HELP = " -> [Help 1]";

describe("mavenCause", () => {
  it("drops the help reference and takes a compile failure's first java line", () => {
    const out = [
      "[ERROR] COMPILATION ERROR :",
      "[ERROR] /w/src/A.java:[3,5] cannot find symbol",
      "[ERROR] /w/src/B.java:[7,1] missing return",
      `[ERROR] Failed to execute goal x:y:1:compile (default) on project p: Compilation failure: Compilation failure:${HELP}`,
      SUMMARY,
    ].join("\n");
    const cause = mavenCause(out) ?? "";
    expect(cause).toContain("A.java:[3,5]");
    expect(cause).not.toContain("Help");
  });

  it("prefers the java line after a multi-line goal failure", () => {
    const out = `[ERROR] Failed to execute goal x:y:1:compile (default) on project p: Compilation failure: Compilation failure:${HELP}\n[ERROR] /w/src/A.java:[3,5] boom`;
    expect(mavenCause(out)).toContain("A.java:[3,5]");
  });

  it("keeps a heading alone", () => {
    expect(mavenCause("[ERROR] COMPILATION ERROR :")).toBe("COMPILATION ERROR :");
  });

  it("gives undefined for help lines only", () => {
    expect(mavenCause("[ERROR] -> [Help 1]\n[ERROR] [Help 2]\n[ERROR] ->")).toBeUndefined();
  });

  it("finds surefire's TestNG message", () => {
    const out = `[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.6.0:test (default-test) on project catalyst: TestNG support requires version 6.14.3 or above. You have declared version 6.8.8${HELP}\n${SUMMARY}`;
    expect(mavenCause(out)).toContain("TestNG support requires version 6.14.3");
  });

  it("finds a missing artifact", () => {
    const out = `[ERROR] Failed to execute goal on project a: Could not find artifact x:springmvc-mustache-handlebars:jar:2.1.1-SNAPSHOT${HELP}\n${SUMMARY}`;
    const cause = mavenCause(out) ?? "";
    expect(cause).toContain("Could not find artifact");
    expect(cause).not.toContain("Help");
  });

  it("finds the rat check as the first error, and drops local folders", () => {
    const out = `[INFO] x\n[ERROR] Failed to execute goal org.apache.rat:apache-rat-plugin:0.15:check (rat-check) on project enforcer: Too many files with unapproved license: 1 See RAT report in: /home/u/work/target/rat.txt${HELP}\n[ERROR] Failed to execute goal other${HELP}\n${SUMMARY}`;
    const cause = mavenCause(out) ?? "";
    expect(cause).toContain("apache-rat-plugin:0.15:check");
    expect(cause).toContain("rat.txt");
    expect(cause).not.toContain("/home/u");
    expect(cause).not.toContain("other");
  });

  it("finds a compile error and an unresolved plugin", () => {
    expect(mavenCause("[ERROR] /w/src/A.java:[3,5] cannot find symbol")).toContain("A.java:[3,5]");
    expect(
      mavenCause("[ERROR] Plugin a:b:1 or one of its dependencies could not be resolved"),
    ).toContain("could not be resolved");
  });

  it("returns nothing when no line states a cause", () => {
    expect(mavenCause(SUMMARY)).toBeUndefined();
    expect(mavenCause("")).toBeUndefined();
  });
});
