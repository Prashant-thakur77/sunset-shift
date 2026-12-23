/**
 * A parent POM with two modules on real JDKs: `app` calls `lib`. Golden outputs are recorded on JDK 8
 * and compared on JDK 17. A source change without a change of behaviour is not refused (golden and
 * fuzz `passed`); an off-by-one in `lib` is refused and the evidence names `lib`. Needs JAVA8_HOME and
 * JAVA17_HOME; no Maven (a fake runner builds the tree with javac and writes each class path).
 */
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { captureBehaviour, challengeBehaviour } from "./behaviour.js";
import type { MavenRunner } from "./maven.js";
import { scratch } from "./test-support/fixture.js";
import { outputFileOf } from "./test-support/harness.js";

const run = promisify(execFile);

const POM = (artifact: string, extra: string, parent = ""): string =>
  `<project><modelVersion>4.0.0</modelVersion>${parent}<groupId>g</groupId><artifactId>${artifact}</artifactId><version>1</version>${extra}</project>`;
const PARENT =
  "<parent><groupId>g</groupId><artifactId>parent</artifactId><version>1</version></parent>";

/** `step` is the off-by-one in `lib`; `noise` changes the source of both without changing behaviour. */
const libSource = (step: number, noise: number): string => `package demo;
public class Lib {
  public static int plus(int n) { return n + ${step}; } // ${noise}
}
`;
const appSource = (noise: number): string => `package demo;
public class App {
  public static int twice(int n) { return Lib.plus(n) * 2; } // ${noise}
}
`;

async function tree(name: string, step: number, noise: number): Promise<string> {
  const root = join(await scratch(name), "parent tree");
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, "pom.xml"),
    POM(
      "parent",
      "<packaging>pom</packaging><modules><module>lib</module><module>app</module></modules>",
    ),
  );
  for (const [module, source] of [
    ["lib", ["Lib.java", libSource(step, noise)]],
    ["app", ["App.java", appSource(noise)]],
  ] as const) {
    const dir = join(root, module, "src", "main", "java", "demo");
    await mkdir(dir, { recursive: true });
    await writeFile(join(root, module, "pom.xml"), POM(module, "", PARENT));
    await writeFile(join(dir, source[0]), source[1]);
  }
  return root;
}

/**
 * Like `runMaven` it deletes every `target` first; then it compiles each module with the JDK of the
 * run and writes the class path of `app` (which names the classes of `lib`).
 */
const runnerOn =
  (javaHome: string): MavenRunner =>
  async (options) => {
    for (const m of ["lib", "app"])
      await rm(join(options.cwd, m, "target"), { recursive: true, force: true });
    for (const m of ["lib", "app"]) {
      const classes = join(options.cwd, m, "target", "classes");
      await mkdir(classes, { recursive: true });
      const src = join(
        options.cwd,
        m,
        "src",
        "main",
        "java",
        "demo",
        m === "lib" ? "Lib.java" : "App.java",
      );
      // Tiny classes: 2 minutes and 1 MiB of compiler output are ample.
      await run(
        join(javaHome, "bin", "javac"),
        [
          "-d",
          classes,
          "-cp",
          m === "app" ? join(options.cwd, "lib", "target", "classes") : classes,
          src,
        ],
        { timeout: 120_000, maxBuffer: 1024 * 1024 },
      );
    }
    for (const m of ["lib", "app"]) {
      const file = outputFileOf({ cwd: join(options.cwd, m), args: options.args });
      if (file === undefined) continue;
      await mkdir(join(options.cwd, m, "target"), { recursive: true });
      await writeFile(
        file,
        m === "app" ? [join(options.cwd, "lib", "target", "classes")].join(delimiter) : "",
      );
    }
    return {
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: {},
      outputTail: "",
    };
  };

describe("behaviour of a parent with dependent modules on real JDKs", () => {
  it("accepts a source change without a change of behaviour and refuses an off-by-one in lib", async () => {
    const java8 = process.env.JAVA8_HOME;
    if (!java8) throw new Error("JAVA8_HOME is not set");
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const baseline = await captureBehaviour(await tree("dep-java-old", 1, 0), {
      javaHome: java8,
      suiteGreen: true,
      runner: runnerOn(java8),
      emit: () => {},
    });
    expect(Object.keys(baseline.children ?? {})).toEqual(["app", "lib"]);
    for (const child of Object.values(baseline.children ?? {}))
      expect(child.golden?.calls.length).toBeGreaterThan(0);

    const options = {
      javaHome: java17,
      oldJavaHome: java8,
      runner: runnerOn(java17),
      emit: () => {},
    };
    const same = await challengeBehaviour(baseline, await tree("dep-java-same", 1, 1), options);
    expect(same.refusals).toEqual([]);
    expect(same.checks.find((c) => c.name === "golden")?.status).toBe("passed");
    const fuzz = same.checks.find((c) => c.name === "fuzz");
    expect(fuzz?.status).toBe("passed");
    expect(fuzz?.detail).toContain("lib: ");
    expect(fuzz?.detail).toContain("app: ");

    const off = await challengeBehaviour(baseline, await tree("dep-java-off", 2, 1), options);
    expect(off.checks.find((c) => c.name === "golden")?.status).toBe("failed");
    expect(off.refusals.some((r) => r.evidence.startsWith("lib: demo.Lib#plus(int)"))).toBe(true);
  });
});
