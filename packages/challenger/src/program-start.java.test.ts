/**
 * `startProgram` on real JDKs, in the file sandbox without network. Needs JAVA8_HOME, JAVA17_HOME
 * and a working `bwrap`; the tests are skipped without the sandbox. Small programs are compiled
 * and packed into jars here.
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { type ProgramStart, startProgram } from "./program-start.js";
import { buildSandbox } from "./sandbox.js";
import { scratch } from "./test-support/fixture.js";

const run = promisify(execFile);
const sandbox = await buildSandbox();

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const PROGRAMS: Record<string, string> = {
  Stays: `public class Stays { public static void main(String[] a) throws Exception {
    System.out.println("Started Stays in 1.5 seconds (JVM running for 2.0)"); Thread.sleep(300000); } }`,
  Waits: `public class Waits { public static void main(String[] a) throws Exception { Thread.sleep(300000); } }`,
  Throws: `public class Throws { public static void main(String[] a) {
    throw new IllegalStateException("boom"); } }`,
  Loader: `public class Loader { public static void main(String[] a) throws Exception {
    java.net.URLClassLoader l = (java.net.URLClassLoader) ClassLoader.getSystemClassLoader();
    System.out.println("Started Loader in 0.1 seconds"); Thread.sleep(300000); } }`,
  Server: `public class Server { public static void main(String[] a) throws Exception {
    java.net.ServerSocket s = new java.net.ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"));
    java.net.Socket c = new java.net.Socket("127.0.0.1", s.getLocalPort());
    System.out.println("Started Server in 0.1 seconds"); Thread.sleep(300000); } }`,
  Net: `public class Net { public static void main(String[] a) throws Exception {
    try { new java.net.Socket().connect(new java.net.InetSocketAddress("1.1.1.1", 80), 3000);
      System.exit(5); } catch (java.io.IOException e) { System.exit(6); } } }`,
  Child: `public class Child { public static void main(String[] a) throws Exception {
    new ProcessBuilder("sleep", "7777.31").start();
    System.out.println("Started Child in 0.1 seconds"); Thread.sleep(300000); } }`,
};

/** Compiles `name` with the JDK 8 compiler and packs it into an executable jar in `target/`. */
async function build(dir: string, name: string): Promise<string> {
  const java8 = env("JAVA8_HOME");
  const classes = join(dir, "classes", name);
  await mkdir(classes, { recursive: true });
  const source = join(dir, `${name}.java`);
  await writeFile(source, PROGRAMS[name] ?? "");
  // A tiny class: 2 minutes and 1 MiB of compiler output are ample.
  const limits = { timeout: 120_000, maxBuffer: 1024 * 1024 };
  await run(join(java8, "bin", "javac"), ["-d", classes, source], limits);
  await mkdir(join(dir, "target"), { recursive: true });
  const jar = join(dir, "target", `${name}.jar`);
  await run(join(java8, "bin", "jar"), ["cfe", jar, name, "-C", classes, "."], limits);
  return jar;
}

async function start(name: string, jdk: string, limitMs = 8_000): Promise<ProgramStart> {
  const dir = join(await scratch(`start-${name}`), "my module");
  await mkdir(dir, { recursive: true });
  const archive = await build(dir, name);
  return startProgram({
    javaHome: env(jdk),
    archive,
    moduleDir: dir,
    limitMs,
    killAfterMs: 2_000,
    sandbox,
  });
}

/** Processes whose command line holds `marker`. */
async function processesWith(marker: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const text = await readFile(join("/proc", name, "cmdline"), "utf8").catch(() => "");
    if (text.includes(marker)) found.push(name);
  }
  return found;
}

describe.skipIf(!sandbox.active)("startProgram on real JDKs", () => {
  it("sees Spring's line and ends the program", async () => {
    expect(await start("Stays", "JAVA17_HOME")).toEqual({ status: "started" });
  });
  it("reports a program that waits as running", async () => {
    expect(await start("Waits", "JAVA8_HOME", 3_000)).toEqual({ status: "running" });
  });
  it("reports an exception with its class", async () => {
    const result = await start("Throws", "JAVA17_HOME");
    expect(result).toMatchObject({
      status: "exited",
      exitCode: 1,
      cause: "java.lang.IllegalStateException",
    });
  });
  it("runs a URLClassLoader cast on Java 8 and ends on Java 17", async () => {
    expect(await start("Loader", "JAVA8_HOME")).toEqual({ status: "started" });
    expect(await start("Loader", "JAVA17_HOME")).toMatchObject({
      status: "exited",
      cause: "java.lang.ClassCastException",
    });
  });
  it("lets a server listen on the loopback address", async () => {
    expect(await start("Server", "JAVA17_HOME")).toEqual({ status: "started" });
  });
  it("has no network", async () => {
    expect(await start("Net", "JAVA17_HOME")).toMatchObject({ status: "exited", exitCode: 6 });
  });
  it("leaves no process behind", async () => {
    expect(await start("Child", "JAVA17_HOME")).toEqual({ status: "started" });
    expect(await processesWith("7777.31")).toEqual([]);
  });
});
