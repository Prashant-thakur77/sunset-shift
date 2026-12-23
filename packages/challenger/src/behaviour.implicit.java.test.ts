/**
 * The harness on a real JDK 8 and JDK 17: a message that quotes an implicit exception (its text
 * changed in Java 14) is no difference, a project exception that changes its own text is, and a
 * recorded out-of-memory answer of the old build is not compared. Needs JAVA8_HOME and JAVA17_HOME.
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
public class Wrap {
  static boolean java8() { return "1.8".equals(System.getProperty("java.specification.version")); }
  static void npe() { Object o = null; o.toString(); }
  public static class Own extends RuntimeException {
    public Own(String s) { super("own words " + s); }
  }
  public static int once(int n) {
    try { npe(); } catch (NullPointerException e) { throw new RuntimeException(e); }
    return n;
  }
  public static int twice(int n) {
    try { npe(); } catch (NullPointerException e) {
      throw new RuntimeException(new IllegalStateException(e));
    }
    return n;
  }
  public static int words(int n) {
    try { npe(); } catch (NullPointerException e) { throw new RuntimeException("failed: " + e, e); }
    return n;
  }
  public static int own(int n) {
    throw new RuntimeException(new Own(java8() ? "eight" : "seventeen"));
  }
  public static int memory(int n) {
    if (java8()) throw new OutOfMemoryError();
    return n;
  }
}
`;

describe("harness on JDK 8 and 17, messages that quote implicit exceptions", () => {
  it("strips the quoted text, keeps a project exception and skips an old out-of-memory answer", async () => {
    const java8 = process.env.JAVA8_HOME;
    if (!java8) throw new Error("JAVA8_HOME is not set");
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = join(await scratch("harness-implicit"), "target module");
    const src = join(dir, "src", "demo");
    const classes = join(dir, "classes");
    await mkdir(src, { recursive: true });
    await mkdir(classes, { recursive: true });
    await writeFile(join(src, "Wrap.java"), SOURCE);
    // One small class: 2 minutes and 1 MiB of compiler output are ample.
    await run(join(java8, "bin", "javac"), ["-d", classes, join(src, "Wrap.java")], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    const harness = jvmHarness(java8, 300);
    const old = { javaHome: java8, classpath: [classes] };
    const golden = await recordGolden(harness, old, classes, 7);
    const out = (name: string): string | undefined =>
      golden.calls.find((c) => c.key === `demo.Wrap#${name}(int)|0`)?.out;
    expect(out("once")).toBe('throws java.lang.RuntimeException: "java.lang.NullPointerException"');
    expect(out("memory")).toBe("throws java.lang.OutOfMemoryError");

    const result = await compareGolden(
      harness,
      { javaHome: java17, classpath: [classes] },
      golden,
      { old },
    );
    // Only the project's own exception, whose text changed, is refused.
    expect(result.refusals.length).toBeGreaterThan(0);
    expect(result.refusals.every((r) => r.evidence.startsWith("demo.Wrap#own(int)"))).toBe(true);
    expect([...result.changed]).toEqual(["demo.Wrap#own(int)"]);
    expect(result.check.detail).toContain("calls not compared: the old build ran out of memory");
  });
});
