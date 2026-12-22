/**
 * The harness on a real JDK 8: unstable values, skipped entry points and an endless loop. Needs
 * JAVA8_HOME; no Maven.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { compareGolden, recordGolden } from "./golden.js";
import { jvmHarness } from "./jvm.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);

const SOURCE = `package demo;
public class Target {
  public long now() { return System.nanoTime(); }
  public static double random() { return Math.random(); }
  public static int twice(int n) { return 2 * n; }
  public static int spin(boolean b) { while (true) { if (b && !b) return 0; } }
  public void write(String s) throws Exception { new java.io.FileWriter(s).close(); }
  public static String fail(String s) { throw new IllegalStateException("bad " + s); }
}
`;

describe("harness on JDK 8", () => {
  it("marks clock and random unstable, skips file access and ends an endless loop", async () => {
    const javaHome = process.env.JAVA8_HOME;
    if (!javaHome) throw new Error("JAVA8_HOME is not set");
    const dir = join(await scratch("harness"), "target module");
    const src = join(dir, "src", "demo");
    const classes = join(dir, "classes");
    await mkdir(src, { recursive: true });
    await mkdir(classes, { recursive: true });
    await writeFile(join(src, "Target.java"), SOURCE);
    // One small class: 2 minutes and 1 MiB of compiler output are ample.
    await run(join(javaHome, "bin", "javac"), ["-d", classes, join(src, "Target.java")], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    const golden = await recordGolden(
      jvmHarness(javaHome, 300),
      { javaHome, classpath: [classes] },
      classes,
      7,
    );
    expect(golden.skipped.map((s) => s.id)).toEqual(["demo.Target#write(java.lang.String)"]);
    expect(golden.unstableEntryPoints).toEqual(
      expect.arrayContaining(["demo.Target#now()", "demo.Target#random()"]),
    );
    expect(golden.timedOut.length).toBeGreaterThan(0);
    expect(golden.timedOut.every((k) => k.startsWith("demo.Target#spin(boolean)"))).toBe(true);
    expect(golden.calls.find((c) => c.key === "demo.Target#twice(int)|1")?.out).toBe(
      "returns Integer:2",
    );
    expect(golden.calls.find((c) => c.key === "demo.Target#fail(java.lang.String)|1")?.out).toBe(
      'throws java.lang.IllegalStateException: "bad a"',
    );
  });

  it("lets a change of the JDK through and refuses a change of the patch", async () => {
    const java8 = process.env.JAVA8_HOME;
    if (!java8) throw new Error("JAVA8_HOME is not set");
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = join(await scratch("harness-jdk-control"), "target module");
    const source = (step: number): string => `package demo;
public class Pop {
  public static void pop() { new java.util.ArrayList<String>().remove(-1); }
  public static int size(int n) { return n + ${step}; }
}
`;
    // One small class: 2 minutes and 1 MiB of compiler output are ample.
    const compile = async (home: string, name: string, step: number): Promise<string> => {
      const src = join(dir, name, "src");
      const classes = join(dir, name, "classes");
      await mkdir(src, { recursive: true });
      await mkdir(classes, { recursive: true });
      await writeFile(join(src, "Pop.java"), source(step));
      await run(join(home, "bin", "javac"), ["-d", classes, join(src, "Pop.java")], {
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      return classes;
    };
    const oldClasses = await compile(java8, "old", 1);
    const harness = jvmHarness(java8, 300);
    const old = { javaHome: java8, classpath: [oldClasses] };
    const golden = await recordGolden(harness, old, oldClasses, 7);
    // The harness leaves out the message of JDK exceptions.
    expect(golden.calls.find((c) => c.key === "demo.Pop#pop()|0")?.out).toBe(
      "throws java.lang.ArrayIndexOutOfBoundsException",
    );
    const control = { javaHome: java17, classpath: [oldClasses] };
    const same = await compareGolden(
      harness,
      { javaHome: java17, classpath: [await compile(java17, "same", 1)] },
      golden,
      { old, control },
    );
    expect(same.refusals).toEqual([]);
    expect(same.check.status).toBe("passed");
    expect(same.changed.size).toBe(0);
    expect(same.check.detail).toContain(
      "changed by the JDK, not by the patch: demo.Pop#pop() (java.lang.ArrayIndexOutOfBoundsException to java.lang.IndexOutOfBoundsException)",
    );
    const patched = await compareGolden(
      harness,
      { javaHome: java17, classpath: [await compile(java17, "patched", 2)] },
      golden,
      { old, control },
    );
    expect(patched.check.status).toBe("failed");
    expect(patched.refusals.length).toBeGreaterThan(0);
    expect(patched.refusals.every((r) => r.evidence.startsWith("demo.Pop#size(int)"))).toBe(true);
    expect([...patched.changed]).toEqual(["demo.Pop#size(int)"]);
  });
});
