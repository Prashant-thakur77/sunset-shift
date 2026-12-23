/**
 * The probe on a real JDK 17 with a stand-in `org.springframework.asm.ClassReader` that throws for
 * a major version above 58, as Spring 5.2's does. Needs JAVA17_HOME.
 */
import { execFile } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parseReader, runReaderProbe } from "./class-reader.js";
import { frameworkEvidence, parseProbe, runProbe } from "./framework-reader.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);

/** A jar of the local Maven repository that `scripts/prime-maven.sh` fills; a missing one is an error. */
async function primedJar(group: string, name: string, version: string): Promise<string> {
  const home = process.env.SUNSET_HOME ?? join(homedir(), ".cache", "sunset-shift");
  const jar = join(home, "m2", ...group.split("."), name, version, `${name}-${version}.jar`);
  try {
    await access(jar);
  } catch {
    throw new Error(`${jar} is missing: run scripts/prime-maven.sh`);
  }
  return jar;
}

/** Compiles a small real class with `javac --release 17` and returns the path of `App.class`. */
async function realClass(java17: string, dir: string): Promise<string> {
  const src = join(dir, "real-src");
  const out = join(dir, "real-out");
  await mkdir(src, { recursive: true });
  await mkdir(out, { recursive: true });
  await writeFile(join(src, "App.java"), "public class App { int value() { return 1; } }\n");
  await run(join(java17, "bin", "javac"), ["--release", "17", "-d", out, join(src, "App.java")], {
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  });
  return join(out, "App.class");
}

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

  it("judges the real spring-core jars as the table says", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await scratch("real-spring");
    const classFile = await realClass(java17, dir);
    const probe = async (version: string, opens: boolean) => {
      const springJar = await primedJar("org.springframework", "spring-core", version);
      const result = await runProbe({
        javaHome: java17,
        springJar,
        classFile,
        ...(opens ? { opens: true } : {}),
      });
      expect(result.timedOut).toBe(false);
      const parsed = parseProbe(result.stdout);
      if (parsed === undefined) throw new Error(`no result: ${result.stdout} ${result.stderr}`);
      return parsed;
    };
    const states = (p: Awaited<ReturnType<typeof probe>>) => [p.read.state, p.generate.state];
    // 3.2.5: cannot read, cannot generate, with or without the option.
    expect(states(await probe("3.2.5.RELEASE", false))).toEqual(["fail", "fail"]);
    // 5.0.9: reads; generates only with the option.
    const closed = await probe("5.0.9.RELEASE", false);
    expect(states(closed)).toEqual(["ok", "fail"]);
    expect(closed.generate.message).toContain("InaccessibleObjectException");
    expect(states(await probe("5.0.9.RELEASE", true))).toEqual(["ok", "ok"]);
    expect((await probe("5.2.6.RELEASE", false)).read.state).toBe("fail");
    expect(states(await probe("5.3.39", false))).toEqual(["ok", "ok"]);
    expect(
      frameworkEvidence({
        version: "5.0.9.RELEASE",
        major: 61,
        module: "",
        failed: "generate",
        message: closed.generate.message,
        argLines: [],
      }),
    ).toContain("Add-Opens: java.base/java.lang");
  });

  it("judges the real ByteBuddy jars: 1.10.18 cannot read major 61, 1.11.22 can", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await scratch("real-bytebuddy");
    const classFile = await realClass(java17, dir);
    const ask = async (version: string) => {
      const jar = await primedJar("net.bytebuddy", "byte-buddy", version);
      const result = await runReaderProbe({
        javaHome: java17,
        library: "byte-buddy",
        jar,
        classFile,
      });
      return parseReader(result.stdout);
    };
    expect((await ask("1.10.18"))?.state).toBe("fail");
    expect((await ask("1.11.22"))?.state).toBe("ok");
  });

  it("judges the real Guice jars: 3.0 cannot create an object on Java 17, 5.0.1 can", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await scratch("real-guice");
    const classFile = await realClass(java17, dir);
    const others = [
      await primedJar("javax.inject", "javax.inject", "1"),
      await primedJar("aopalliance", "aopalliance", "1.0"),
      await primedJar("com.google.guava", "guava", "33.7.2-jre"),
      await primedJar("com.google.guava", "failureaccess", "1.0.3"),
    ];
    const ask = async (version: string) => {
      const jar = await primedJar("com.google.inject", "guice", version);
      const result = await runReaderProbe({
        javaHome: java17,
        library: "guice",
        jar,
        classpath: [jar, ...others],
        classFile,
      });
      return parseReader(result.stdout);
    };
    expect((await ask("3.0"))?.state).toBe("fail");
    expect((await ask("5.0.1"))?.state).toBe("ok");
  });

  /** Compiles a `feign.DefaultMethodHandler` with the given constructor body; returns the class folder. */
  async function feignStandIn(java17: string, name: string, body: string): Promise<string> {
    const dir = await scratch(name);
    const src = join(dir, "src", "feign");
    const out = join(dir, "feign");
    await mkdir(src, { recursive: true });
    await mkdir(out, { recursive: true });
    await writeFile(
      join(src, "DefaultMethodHandler.java"),
      `package feign;\npublic class DefaultMethodHandler {\n  public DefaultMethodHandler(java.lang.reflect.Method m) throws Exception {\n${body}\n  }\n}\n`,
    );
    await run(join(java17, "bin", "javac"), ["-d", out, join(src, "DefaultMethodHandler.java")], {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    });
    await writeFile(join(dir, "App.class"), Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61]));
    return dir;
  }

  const IMPL_LOOKUP =
    '    java.lang.reflect.Field f = java.lang.invoke.MethodHandles.Lookup.class.getDeclaredField("IMPL_LOOKUP");\n    f.setAccessible(true);';

  it("fails a Feign stand-in that opens IMPL_LOOKUP on Java 17, and passes with the package opened", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await feignStandIn(java17, "feign-closed", IMPL_LOOKUP);
    const ask = async (opens: boolean) => {
      const result = await runReaderProbe({
        javaHome: java17,
        library: "feign",
        jar: join(dir, "feign"),
        classFile: join(dir, "App.class"),
        ...(opens ? { opens: true, opensPackage: "java.lang.invoke" } : {}),
      });
      return parseReader(result.stdout);
    };
    const closed = await ask(false);
    expect(closed?.state).toBe("fail");
    expect(closed?.message).toContain("java.lang.invoke");
    expect((await ask(true))?.state).toBe("ok");
  });

  it("passes a Feign stand-in that does not touch IMPL_LOOKUP", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await feignStandIn(java17, "feign-open", "");
    const result = await runReaderProbe({
      javaHome: java17,
      library: "feign",
      jar: join(dir, "feign"),
      classFile: join(dir, "App.class"),
    });
    expect(parseReader(result.stdout)).toEqual({ state: "ok", message: "" });
  });

  it("says error for a class path without feign.DefaultMethodHandler", async () => {
    const java17 = process.env.JAVA17_HOME;
    if (!java17) throw new Error("JAVA17_HOME is not set");
    const dir = await scratch("feign-none");
    await writeFile(join(dir, "App.class"), Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61]));
    const result = await runReaderProbe({
      javaHome: java17,
      library: "feign",
      jar: dir,
      classFile: join(dir, "App.class"),
    });
    expect(parseReader(result.stdout)?.state).toBe("error");
  });
});
