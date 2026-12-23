/**
 * The harness's security manager on real JDKs 8 and 17: target code that writes a file through an
 * interface the reference list cannot see, starts a process or calls `System.exit` is refused, the
 * file is not written and the harness goes on to the next call. Needs JAVA8_HOME and JAVA17_HOME.
 */
import { execFile } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { jvmHarness } from "./jvm.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);

const SOURCES: Record<string, string> = {
  "Sink.java": `package demo;
public interface Sink { void put(String path) throws Exception; }
`,
  "FileSink.java": `package demo;
public class FileSink implements Sink {
  public void put(String path) throws Exception { new java.io.FileWriter(path).close(); }
}
`,
  "Hidden.java": `package demo;
public class Hidden {
  static Sink sink() throws Exception { return (Sink) Class.forName("demo.File" + "Sink").newInstance(); }
  public static String write(String path) throws Exception { sink().put(path); return "wrote"; }
  public static String swallow(String path) {
    try { sink().put(path); return "wrote"; } catch (SecurityException e) { return "caught"; } catch (Exception e) { return "other"; }
  }
  public static String spawn() throws Exception { new ProcessBuilder("true").start(); return "spawned"; }
  public static String exit() { System.exit(7); return "after"; }
  public static int twice(int n) { java.util.function.IntUnaryOperator f = x -> 2 * x; return f.applyAsInt(n); }
  public static int methods() throws Exception { return Class.forName("demo.FileSink").getDeclaredMethods().length; }
}
`,
};

SOURCES["Leak.java"] = `package demo;
public class Leak {
  static final java.util.concurrent.CountDownLatch GO = new java.util.concurrent.CountDownLatch(1);
  static final java.util.concurrent.CountDownLatch DONE = new java.util.concurrent.CountDownLatch(1);
  public static String start(final String path) {
    Thread t = new Thread(new Runnable() {
      public void run() {
        try {
          GO.await();
          new java.io.FileWriter(path).close();
        } catch (Throwable e) {
          // the refusal is what the test looks for
        } finally {
          DONE.countDown();
        }
      }
    });
    t.setDaemon(true);
    t.start();
    return "started";
  }
  public static String finish() throws Exception {
    GO.countDown();
    return DONE.await(30, java.util.concurrent.TimeUnit.SECONDS) ? "finished" : "stuck";
  }
}
`;

SOURCES["Pool.java"] = `package demo;
public class Pool {
  static java.util.concurrent.ExecutorService pool;
  static synchronized java.util.concurrent.ExecutorService pool() {
    if (pool == null) pool = java.util.concurrent.Executors.newSingleThreadExecutor(new java.util.concurrent.ThreadFactory() {
      public Thread newThread(Runnable r) { Thread t = new Thread(r); t.setDaemon(true); return t; }
    });
    return pool;
  }
  public static String start() throws Exception {
    return pool().submit(new java.util.concurrent.Callable<String>() {
      public String call() { return "ready"; }
    }).get();
  }
  public static String write(final String path) throws Exception {
    return pool().submit(new java.util.concurrent.Callable<String>() {
      public String call() {
        try { new java.io.FileWriter(path).close(); return "wrote"; } catch (Throwable e) { return "caught"; }
      }
    }).get();
  }
}
`;

const PROBE = `package demo;
public class Probe {
  public static String absent() {
    try { Class.forName("demo.Ab" + "sent"); return "found"; } catch (ClassNotFoundException e) { return "absent"; }
  }
  public static boolean beans() {
    return java.lang.management.ManagementFactory.getPlatformMBeanServer() != null;
  }
  public static String read(String path) {
    try { new java.io.FileInputStream(path).close(); return "read"; } catch (SecurityException e) { return "refused"; } catch (java.io.IOException e) { return "other"; }
  }
}
`;

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

describe("harness security manager", () => {
  for (const jdk of ["JAVA8_HOME", "JAVA17_HOME"]) {
    it(`refuses file writes, processes and exit on ${jdk} and goes on`, async () => {
      const old = env("JAVA8_HOME");
      const javaHome = env(jdk);
      const dir = join(await scratch(`guard-${jdk}`), "target module");
      const src = join(dir, "src", "demo");
      const classes = join(dir, "classes");
      await mkdir(src, { recursive: true });
      await mkdir(classes, { recursive: true });
      const files = Object.keys(SOURCES).map((f) => join(src, f));
      for (const [name, text] of Object.entries(SOURCES)) await writeFile(join(src, name), text);
      // Three small classes: 2 minutes and 1 MiB of compiler output are ample.
      await run(join(old, "bin", "javac"), ["-d", classes, ...files], {
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      const target = join(dir, "written.txt");
      const id = (m: string): string => `demo.Hidden#${m}`;
      const result = await jvmHarness(old).call({ javaHome, classpath: [classes] }, [
        { key: "write", id: id("write(java.lang.String)"), args: [target] },
        { key: "swallow", id: id("swallow(java.lang.String)"), args: [target] },
        { key: "spawn", id: id("spawn()"), args: [] },
        { key: "exit", id: id("exit()"), args: [] },
        { key: "twice", id: id("twice(int)"), args: ["2"] },
        { key: "methods", id: id("methods()"), args: [] },
      ]);
      const by = new Map(result.rows.map((o) => [o.k, o]));
      expect(by.get("write")?.refused).toBe(`java.io.FilePermission ${target} write`);
      expect(by.get("swallow")?.refused).toBe(`java.io.FilePermission ${target} write`);
      expect(by.get("spawn")?.refused).toMatch(/^java\.io\.FilePermission .+ execute$/);
      expect(by.get("exit")?.refused).toBe("java.lang.RuntimePermission exitVM.7");
      expect(by.get("twice")?.r).toBe("Integer:4");
      expect(by.get("methods")?.r).toBe("Integer:1");
      const exists = await stat(target).then(
        () => true,
        () => false,
      );
      expect(exists).toBe(false);
    });

    it(`blames a refusal by a thread left over from an earlier call on no later call on ${jdk}`, async () => {
      const old = env("JAVA8_HOME");
      const javaHome = env(jdk);
      const dir = join(await scratch(`guard-leak-${jdk}`), "target module");
      const src = join(dir, "src", "demo");
      const classes = join(dir, "classes");
      await mkdir(src, { recursive: true });
      await mkdir(classes, { recursive: true });
      const files = Object.keys(SOURCES).map((f) => join(src, f));
      for (const [name, text] of Object.entries(SOURCES)) await writeFile(join(src, name), text);
      // Four small classes: 2 minutes and 1 MiB of compiler output are ample.
      await run(join(old, "bin", "javac"), ["-d", classes, ...files], {
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      const target = join(dir, "leaked.txt");
      // The second call releases the leftover thread and waits until it has been refused.
      const result = await jvmHarness(old).call({ javaHome, classpath: [classes] }, [
        { key: "start", id: "demo.Leak#start(java.lang.String)", args: [target] },
        { key: "finish", id: "demo.Leak#finish()", args: [] },
      ]);
      const by = new Map(result.rows.map((o) => [o.k, o]));
      expect(by.get("start")?.r).toBe('"started"');
      expect(by.get("finish")?.refused).toBeUndefined();
      expect(by.get("finish")?.r).toBe('"finished"');
      const exists = await stat(target).then(
        () => true,
        () => false,
      );
      expect(exists).toBe(false);
    });

    it(`refuses work handed to an executor made by an earlier call on ${jdk}`, async () => {
      const old = env("JAVA8_HOME");
      const javaHome = env(jdk);
      const dir = join(await scratch(`guard-pool-${jdk}`), "target module");
      const src = join(dir, "src", "demo");
      const classes = join(dir, "classes");
      await mkdir(src, { recursive: true });
      await mkdir(classes, { recursive: true });
      const files = Object.keys(SOURCES).map((f) => join(src, f));
      for (const [name, text] of Object.entries(SOURCES)) await writeFile(join(src, name), text);
      // Five small classes: 2 minutes and 1 MiB of compiler output are ample.
      await run(join(old, "bin", "javac"), ["-d", classes, ...files], {
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      const target = join(dir, "pooled.txt");
      // Call 1 makes the executor; call 2 hands it work that writes a file.
      const result = await jvmHarness(old).call({ javaHome, classpath: [classes] }, [
        { key: "start", id: "demo.Pool#start()", args: [] },
        { key: "write", id: "demo.Pool#write(java.lang.String)", args: [target] },
      ]);
      const by = new Map(result.rows.map((o) => [o.k, o]));
      expect(by.get("start")?.r).toBe('"ready"');
      expect(by.get("start")?.refused).toBeUndefined();
      expect(by.get("write")?.refused).toBe(`java.io.FilePermission ${target} write`);
      expect(result.rows.some((o) => o.refused_ambiguous !== undefined)).toBe(false);
      const exists = await stat(target).then(
        () => true,
        () => false,
      );
      expect(exists).toBe(false);
    });

    it(`lets the class loader search what a jar's manifest names on ${jdk}`, async () => {
      const old = env("JAVA8_HOME");
      const javaHome = env(jdk);
      const dir = join(await scratch(`guard-manifest-${jdk}`), "target module");
      const src = join(dir, "src", "demo");
      const classes = join(dir, "classes");
      const lib = join(dir, "lib");
      const res = join(dir, "res");
      for (const d of [src, classes, lib, res]) await mkdir(d, { recursive: true });
      await writeFile(join(src, "Probe.java"), PROBE);
      await writeFile(join(res, "x.txt"), "x\n");
      // One small class: 2 minutes and 1 MiB of compiler output are ample.
      await run(join(old, "bin", "javac"), ["-d", classes, join(src, "Probe.java")], {
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      // a.jar names a missing sibling and b.jar, which names a.jar again.
      const jars: [string, string][] = [
        ["a.jar", "missing.jar b.jar"],
        ["b.jar", "a.jar"],
      ];
      for (const [name, classPath] of jars) {
        const manifest = join(dir, `${name}.mf`);
        await writeFile(manifest, `Class-Path: ${classPath}\n`);
        // A jar of one small file: 2 minutes and 1 MiB of output are ample.
        await run(join(old, "bin", "jar"), ["cfm", join(lib, name), manifest, "-C", res, "x.txt"], {
          timeout: 120_000,
          maxBuffer: 1024 * 1024,
        });
      }
      const other = join(lib, "other.jar");
      await writeFile(other, "not read");
      const result = await jvmHarness(old).call(
        { javaHome, classpath: [classes, join(lib, "a.jar")] },
        [
          { key: "absent", id: "demo.Probe#absent()", args: [] },
          { key: "other", id: "demo.Probe#read(java.lang.String)", args: [other] },
        ],
      );
      const by = new Map(result.rows.map((o) => [o.k, o]));
      expect(by.get("absent")?.refused).toBeUndefined();
      expect(by.get("absent")?.r).toBe('"absent"');
      expect(by.get("other")?.refused).toBe(`java.io.FilePermission ${other} read`);
      expect(result.rows.some((o) => o.refused_ambiguous !== undefined)).toBe(false);
    });

    it(`opens nothing outside a jar's folder or below a named directory on ${jdk}`, async () => {
      const old = env("JAVA8_HOME");
      const javaHome = env(jdk);
      const dir = join(await scratch(`guard-manifest-hostile-${jdk}`), "target module");
      const src = join(dir, "src", "demo");
      const classes = join(dir, "classes");
      const lib = join(dir, "lib");
      const inner = join(lib, "inner");
      const res = join(dir, "res");
      for (const d of [src, classes, inner, res]) await mkdir(d, { recursive: true });
      await writeFile(join(src, "Probe.java"), PROBE);
      await writeFile(join(res, "x.txt"), "x\n");
      const secret = join(dir, "secret.txt");
      await writeFile(secret, "private\n");
      const below = join(inner, "y.txt");
      await writeFile(below, "y\n");
      // One small class: 2 minutes and 1 MiB of compiler output are ample.
      await run(join(old, "bin", "javac"), ["-d", classes, join(src, "Probe.java")], {
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      const manifest = join(dir, "c.jar.mf");
      await writeFile(manifest, "Class-Path: / ../secret.txt file:/etc/passwd inner/\n");
      // A jar of one small file: 2 minutes and 1 MiB of output are ample.
      await run(
        join(old, "bin", "jar"),
        ["cfm", join(lib, "c.jar"), manifest, "-C", res, "x.txt"],
        {
          timeout: 120_000,
          maxBuffer: 1024 * 1024,
        },
      );
      const read = "demo.Probe#read(java.lang.String)";
      const result = await jvmHarness(old).call(
        { javaHome, classpath: [classes, join(lib, "c.jar")] },
        [
          { key: "root", id: read, args: ["/"] },
          { key: "secret", id: read, args: [secret] },
          { key: "passwd", id: read, args: ["/etc/passwd"] },
          { key: "below", id: read, args: [below] },
          { key: "inner", id: read, args: [inner] },
        ],
      );
      const by = new Map(result.rows.map((o) => [o.k, o]));
      expect(by.get("root")?.refused).toBe("java.io.FilePermission / read");
      expect(by.get("secret")?.refused).toBe(`java.io.FilePermission ${secret} read`);
      expect(by.get("passwd")?.refused).toBe("java.io.FilePermission /etc/passwd read");
      expect(by.get("below")?.refused).toBe(`java.io.FilePermission ${below} read`);
      // The named directory itself may be opened; reading it as a file then fails otherwise.
      expect(by.get("inner")?.refused).toBeUndefined();
      expect(by.get("inner")?.r).toBe('"other"');
    });

    it(`lets the JDK look for its container before the guard, yet refuses a read of /proc/cgroups on ${jdk}`, async () => {
      const old = env("JAVA8_HOME");
      const javaHome = env(jdk);
      const dir = join(await scratch(`guard-cgroups-${jdk}`), "target module");
      const src = join(dir, "src", "demo");
      const classes = join(dir, "classes");
      await mkdir(src, { recursive: true });
      await mkdir(classes, { recursive: true });
      await writeFile(join(src, "Probe.java"), PROBE);
      // One small class: 2 minutes and 1 MiB of compiler output are ample.
      await run(join(old, "bin", "javac"), ["-d", classes, join(src, "Probe.java")], {
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
      });
      const result = await jvmHarness(old).call({ javaHome, classpath: [classes] }, [
        { key: "beans", id: "demo.Probe#beans()", args: [] },
        { key: "cgroups", id: "demo.Probe#read(java.lang.String)", args: ["/proc/cgroups"] },
      ]);
      const by = new Map(result.rows.map((o) => [o.k, o]));
      expect(by.get("beans")?.refused).toBeUndefined();
      expect(by.get("beans")?.r).toBe("Boolean:true");
      expect(by.get("cgroups")?.refused).toBe("java.io.FilePermission /proc/cgroups read");
    });
  }
});
