/**
 * The probe on a real JDK 17 with a stand-in `org.springframework.asm.ClassReader` that throws for
 * a major version above 58, as Spring 5.2's does. Needs JAVA17_HOME.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parseReader, runReaderProbe } from "./class-reader.js";
import { parseProbe, runProbe } from "./framework-reader.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);

const READER = `package org.springframework.asm;
public class ClassReader {
  public ClassReader(byte[] b) {
    int major = ((b[6] & 0xff) << 8) | (b[7] & 0xff);
    if (major > 58) throw new IllegalArgumentException("Unsupported class file major version " + major);
  }
}
`;

const OPENED = `package net.bytebuddy.utility;
public class OpenedClassReader {
  public static Object of(byte[] b) {
    int major = ((b[6] & 0xff) << 8) | (b[7] & 0xff);
    if (major > 58) throw new IllegalArgumentException("Unsupported class file major version " + major);
    return new Object();
  }
}
`;

describe("the probe on a real JDK", () => {
  it("reports the message of a ClassReader that cannot read the class", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await scratch("probe");
    const src = join(dir, "src", "org", "springframework", "asm");
    const out = join(dir, "spring");
    await mkdir(src, { recursive: true });
    await mkdir(out, { recursive: true });
    await writeFile(join(src, "ClassReader.java"), READER);
    await run(join(java17, "bin", "javac"), ["-d", out, join(src, "ClassReader.java")], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    const classFile = join(dir, "App.class");
    await writeFile(classFile, Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61]));
    const result = await runProbe({ javaHome: java17, springJar: out, classFile });
    expect(result.timedOut).toBe(false);
    const parsed = parseProbe(result.stdout);
    expect(parsed?.read).toEqual({
      state: "fail",
      message: "Unsupported class file major version 61",
    });
    // The stand-in has no Enhancer: the probe says so instead of failing.
    expect(parsed?.generate.state).toBe("error");
  });

  it("reports a stand-in OpenedClassReader that throws above major 58", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await scratch("reader");
    const src = join(dir, "src", "net", "bytebuddy", "utility");
    const out = join(dir, "bytebuddy");
    await mkdir(src, { recursive: true });
    await mkdir(out, { recursive: true });
    await writeFile(join(src, "OpenedClassReader.java"), OPENED);
    await run(join(java17, "bin", "javac"), ["-d", out, join(src, "OpenedClassReader.java")], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    const classFile = join(dir, "App.class");
    await writeFile(classFile, Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61]));
    const result = await runReaderProbe({
      javaHome: java17,
      library: "byte-buddy",
      jar: out,
      classFile,
    });
    expect(parseReader(result.stdout)).toEqual({
      state: "fail",
      message: "Unsupported class file major version 61",
    });
  });
});
