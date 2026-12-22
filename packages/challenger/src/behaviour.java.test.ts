/**
 * The harness on a real JDK 8: unstable values, skipped entry points and an endless loop. Needs
 * JAVA8_HOME; no Maven.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { recordGolden } from "./golden.js";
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

  it("records a JDK exception class that differs between JDKs (ArrayList.remove(-1))", async () => {
    const javaHome = process.env.JAVA8_HOME;
    if (!javaHome) throw new Error("JAVA8_HOME is not set");
    const dir = join(await scratch("harness-jdk-exception"), "target module");
    const src = join(dir, "src", "demo");
    const classes = join(dir, "classes");
    await mkdir(src, { recursive: true });
    await mkdir(classes, { recursive: true });
    await writeFile(
      join(src, "Pop.java"),
      `package demo;
public class Pop {
  public static void pop() { new java.util.ArrayList<String>().remove(-1); }
}
`,
    );
    // One small class: 2 minutes and 1 MiB of compiler output are ample.
    await run(join(javaHome, "bin", "javac"), ["-d", classes, join(src, "Pop.java")], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    const golden = await recordGolden(
      jvmHarness(javaHome, 300),
      { javaHome, classpath: [classes] },
      classes,
      7,
    );
    // JDK 8 throws the subclass; JDK 17 throws IndexOutOfBoundsException, which the control run
    // tells apart from a change of the patch.
    expect(golden.calls.find((c) => c.key === "demo.Pop#pop()|0")?.out).toBe(
      'throws java.lang.ArrayIndexOutOfBoundsException: "-1"',
    );
  });
});
