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

describe("mavenCause", () => {
  it("finds surefire's TestNG message", () => {
    const out = `[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.6.0:test (default-test) on project catalyst: TestNG support requires version 6.14.3 or above. You have declared version 6.8.8\n${SUMMARY}`;
    expect(mavenCause(out)).toContain("TestNG support requires version 6.14.3");
  });

  it("finds a missing artifact", () => {
    const out = `[ERROR] Failed to execute goal on project a: Could not find artifact x:springmvc-mustache-handlebars:jar:2.1.1-SNAPSHOT\n${SUMMARY}`;
    expect(mavenCause(out)).toContain("Could not find artifact");
  });

  it("finds the rat check as the first error, and drops local folders", () => {
    const out = `[INFO] x\n[ERROR] Failed to execute goal org.apache.rat:apache-rat-plugin:0.15:check (rat-check) on project enforcer: Too many files with unapproved license: 1 See RAT report in: /home/u/work/target/rat.txt\n[ERROR] Failed to execute goal other\n${SUMMARY}`;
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
