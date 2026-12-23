/**
 * A parent POM with one child on real JDKs: the child's golden outputs are recorded on JDK 8 and
 * compared on JDK 17; a changed return value in the child refuses the parent's patch and names the
 * child. Needs JAVA8_HOME and JAVA17_HOME; no Maven (a fake runner reads an empty class path).
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { captureBehaviour, challengeBehaviour } from "./behaviour.js";
import { scratch } from "./test-support/fixture.js";
import { classpathRunner } from "./test-support/harness.js";

const run = promisify(execFile);

const POM = (artifact: string, extra: string, parent = ""): string =>
  `<project><modelVersion>4.0.0</modelVersion>${parent}<groupId>g</groupId><artifactId>${artifact}</artifactId><version>1</version>${extra}</project>`;

const source = (step: number): string => `package demo;
public class Calc {
  public static int plus(int n) { return n + ${step}; }
}
`;

/** A parent with the child `kid`, whose compiled class is built by `javaHome`. */
async function tree(name: string, javaHome: string, step: number): Promise<string> {
  const root = join(await scratch(name), "parent tree");
  const kid = join(root, "kid");
  const src = join(kid, "src", "main", "java", "demo");
  const classes = join(kid, "target", "classes");
  await mkdir(src, { recursive: true });
  await mkdir(classes, { recursive: true });
  await writeFile(
    join(root, "pom.xml"),
    POM("parent", "<packaging>pom</packaging><modules><module>kid</module></modules>"),
  );
  await writeFile(
    join(kid, "pom.xml"),
    POM(
      "kid",
      "",
      "<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version></parent>",
    ),
  );
  await writeFile(join(src, "Calc.java"), source(step));
  // One small class: 2 minutes and 1 MiB of compiler output are ample.
  await run(join(javaHome, "bin", "javac"), ["-d", classes, join(src, "Calc.java")], {
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  return root;
}

describe("behaviour of a parent on real JDKs", () => {
  it("records the child and refuses a changed return value, naming the child", async () => {
    const java8 = process.env.JAVA8_HOME;
    if (!java8) throw new Error("JAVA8_HOME is not set");
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const before = await tree("parent-java-old", java8, 1);
    const baseline = await captureBehaviour(before, {
      javaHome: java8,
      suiteGreen: true,
      runner: classpathRunner,
      emit: () => {},
    });
    expect(Object.keys(baseline.children ?? {})).toEqual(["kid"]);
    expect(baseline.children?.kid?.golden?.calls.length).toBeGreaterThan(0);

    const options = {
      javaHome: java17,
      oldJavaHome: java8,
      runner: classpathRunner,
      emit: () => {},
    };
    const same = await challengeBehaviour(
      baseline,
      await tree("parent-java-same", java17, 1),
      options,
    );
    expect(same.refusals).toEqual([]);
    expect(same.checks.find((c) => c.name === "golden")?.status).toBe("passed");

    const changed = await challengeBehaviour(
      baseline,
      await tree("parent-java-changed", java17, 2),
      options,
    );
    expect(changed.checks.find((c) => c.name === "golden")?.status).toBe("failed");
    expect(changed.refusals.length).toBeGreaterThan(0);
    expect(changed.refusals.every((r) => r.evidence.startsWith("kid: demo.Calc#plus(int)"))).toBe(
      true,
    );
  });
});
