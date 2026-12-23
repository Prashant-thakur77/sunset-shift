import { chmod, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  belongsToNewJava,
  compareStarts,
  findPrograms,
  isProgramName,
  type ProgramStart,
  parseManifest,
  readExit,
  readManifest,
  startProgram,
} from "./program-start.js";
import { scratch } from "./test-support/fixture.js";

const SPRING_FAILURE = `
  .   ____          _
 :: Spring Boot ::                (v2.7.0)

2024-12-22 10:00:00.000 ERROR 1 --- [           main] o.s.boot.SpringApplication               : Application run failed

org.springframework.beans.factory.UnsatisfiedDependencyException: Error creating bean with name 'a'
\tat org.springframework.beans.factory.support.ConstructorResolver.createArgumentArray(ConstructorResolver.java:800)
\t... 20 common frames omitted
Caused by: org.springframework.beans.factory.BeanCreationException: Error creating bean with name 'b'
\tat x.y.Z.run(Z.java:1)
Caused by: org.springframework.beans.BeanInstantiationException: Failed to instantiate [x.B]
\tat x.y.Z.run(Z.java:2)
Caused by: java.lang.IllegalArgumentException: Unsupported class file major version 61
\tat org.springframework.asm.ClassReader.<init>(ClassReader.java:196)
\t... 30 common frames omitted
`;

const MAIN_THREAD = `Exception in thread "main" java.lang.IllegalStateException: no config
\tat demo.App.main(App.java:5)
`;

const USAGE = "Usage: app <file>\n  -v verbose\n";

const ANALYSIS = `***************************
APPLICATION FAILED TO START
***************************

Description:

Web server failed to start. Port 8080 was already in use.

Action:

Identify and stop the process.
`;

/** A zip with one entry, stored or deflated. */
function zipWith(name: string, text: string, deflated: boolean): Buffer {
  const raw = Buffer.from(text);
  const data = deflated ? deflateRawSync(raw) : raw;
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(deflated ? 8 : 0, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(deflated ? 8 : 0, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const body = Buffer.concat([local, nameBuf, data]);
  const directory = Buffer.concat([central, nameBuf]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, directory, end]);
}

const manifest = (mainClass: string | undefined): string =>
  `Manifest-Version: 1.0\r\n${mainClass === undefined ? "" : `Main-Class: ${mainClass}\r\n`}\r\n`;

describe("parseManifest", () => {
  it("joins continuation lines and stops at the first blank line", () => {
    const parsed = parseManifest(
      "Manifest-Version: 1.0\nMain-Class: org.springframework.boot.\n loader.JarLauncher\n\nMain-Class: other\n",
    );
    expect(parsed.get("main-class")).toBe("org.springframework.boot.loader.JarLauncher");
  });
  it("skips lines without a name", () => {
    expect(parseManifest(": x\nfoo\nA: b").get("a")).toBe("b");
  });
});

describe("readExit", () => {
  it("takes the innermost cause of the last trace of a Spring Boot failure", () => {
    const exit = readExit(SPRING_FAILURE);
    expect(exit.cause).toBe("java.lang.IllegalArgumentException");
    expect(exit.lines).toHaveLength(3);
    expect(exit.lines.at(-1)).toBe(
      "Caused by: java.lang.IllegalArgumentException: Unsupported class file major version 61",
    );
  });
  it("takes the exception of the main thread", () => {
    const exit = readExit(MAIN_THREAD);
    expect(exit.cause).toBe("java.lang.IllegalStateException");
    expect(exit.lines).toEqual([
      'Exception in thread "main" java.lang.IllegalStateException: no config',
    ]);
  });
  it("uses the first line of Spring's failure analysis", () => {
    const exit = readExit(ANALYSIS);
    expect(exit.cause).toBe("Web server failed to start. Port 8080 was already in use.");
  });
  it("gives no cause for a usage message and keeps its last lines", () => {
    const exit = readExit(USAGE);
    expect(exit.cause).toBeUndefined();
    expect(exit.lines).toEqual(["Usage: app <file>", "-v verbose"]);
  });
  it("cuts and redacts lines", () => {
    const long = `Exception in thread "main" a.B: ${"x".repeat(1000)}`;
    expect(readExit(long).lines[0]?.length).toBeLessThanOrEqual(300);
    const secret = readExit('Exception in thread "main" a.B: token s3cr3t-value-123', {
      SONAR_TOKEN: "s3cr3t-value-123",
    });
    expect(secret.lines.join("")).not.toContain("s3cr3t-value-123");
  });
  it("uses the last trace when there are two", () => {
    const text = `a.First: x\nCaused by: a.Deep: y\nb.SecondException: z\n`;
    expect(readExit(text).cause).toBe("b.SecondException");
  });
});

describe("findPrograms", () => {
  it("lists startable archives of the module and its submodules, Spring Boot first", async () => {
    const dir = join(await scratch("programs"), "my module");
    const write = async (path: string, mainClass: string | undefined, deflated: boolean) => {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(
        join(dir, path),
        zipWith("META-INF/MANIFEST.MF", manifest(mainClass), deflated),
      );
    };
    await write("target/app.jar", "demo.App", true);
    await write("target/app-sources.jar", "demo.App", false);
    await write("target/app-javadoc.jar", "demo.App", false);
    await write("target/app-tests.jar", "demo.App", false);
    await write("target/original-app.jar", "demo.App", false);
    await write("target/lib.jar", undefined, false);
    await write("target/app.jar.original", "demo.App", false);
    await write("sub/target/boot.war", "org.springframework.boot.loader.WarLauncher", false);
    await writeFile(join(dir, "target", "broken.jar"), "not a zip");
    const found = await findPrograms(dir, 5);
    expect(found.map((p) => p.relative)).toEqual(["sub/target/boot.war", "target/app.jar"]);
    expect(found.map((p) => p.springBoot)).toEqual([true, false]);
    expect(found[1]?.mainClass).toBe("demo.App");
    expect(await findPrograms(dir, 1)).toHaveLength(1);
    expect(await readManifest(join(dir, "nothing.jar"))).toBeUndefined();
  });
  it("names the helper archives", () => {
    expect(
      [
        "a.jar",
        "a.war",
        "a-sources.jar",
        "a-javadoc.jar",
        "a-tests.jar",
        "original-a.jar",
        "a.zip",
      ].map(isProgramName),
    ).toEqual([true, true, false, false, false, false, false]);
  });
});

describe("startProgram without a sandbox", () => {
  it("starts nothing", async () => {
    const result = await startProgram({
      javaHome: "/nowhere",
      archive: "/nowhere/a.jar",
      moduleDir: "/nowhere",
      sandbox: { active: false, reason: "no bwrap" },
    });
    expect(result).toMatchObject({ status: "not_run" });
    expect(result.status === "not_run" && result.reason).toContain("no bwrap");
  });
  it("says a missing archive is not run", async () => {
    const dir = await scratch("missing archive");
    const result = await startProgram({
      javaHome: "/nowhere",
      archive: join(dir, "a.jar"),
      moduleDir: dir,
      sandbox: { active: true, command: "/usr/bin/bwrap" },
    });
    expect(result.status).toBe("not_run");
  });
});

/** A fake `bwrap`: logs its options, drops them up to `--`, writes the status line, runs the rest. */
function fakeBwrapScript(argsFile: string): string {
  return `#!${process.execPath}
const fs = require("node:fs");
const cp = require("node:child_process");
const argv = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(argv));
const dd = argv.indexOf("--");
const opts = argv.slice(0, dd);
const rest = argv.slice(dd + 1);
const fd = Number(opts[opts.indexOf("--json-status-fd") + 1]);
const chdir = opts[opts.indexOf("--chdir") + 1];
const mode = fs.readFileSync(rest[rest.length - 1], "utf8").trim();
if (mode === "BWRAP_FAIL") {
  console.error("bwrap: No permissions to create new namespace");
  process.exit(1);
}
fs.writeSync(fd, JSON.stringify({ "child-pid": process.pid }) + "\\n");
if (mode === "NOEXEC") {
  console.error("bwrap: execvp " + rest[0] + ": No such file or directory");
  process.exit(1);
}
const child = cp.spawn(rest[0], rest.slice(1), { cwd: chdir, stdio: "inherit" });
child.on("exit", (code) => process.exit(code === null ? 143 : code));
`;
}

/** A fake `bin/java`: what it does is the text of the archive (its last argument). */
function fakeJavaScript(pidFile: string, termFile: string): string {
  // No extension, so below a `type: module` package it is an ES module: `import`, not `require`.
  return `#!${process.execPath}
import fs from "node:fs";
const mode = fs.readFileSync(process.argv[process.argv.length - 1], "utf8").trim();
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
const keep = () => setInterval(() => {}, 1000);
const byUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
if (mode === "spring") {
  console.log("Started Demo in 1.5 seconds (JVM running for 2.0)");
  keep();
} else if (mode === "stay") {
  console.log("hello");
  keep();
} else if (mode === "ignore-term") {
  process.on("SIGTERM", () => fs.writeFileSync(${JSON.stringify(termFile)}, "term"));
  console.log("hello");
  keep();
} else if (mode === "fail") {
  process.stderr.write('Exception in thread "main" java.lang.IllegalStateException: boom\\n');
  process.stderr.write("\\tat demo.App.main(App.java:5)\\n");
  process.stderr.write("Caused by: java.io.IOException: disk full\\n");
  process.exit(1);
} else if (mode === "exit0") {
  console.log("bye");
} else if (mode === "big") {
  for (let i = 0; i < 50000; i++) process.stdout.write("line " + i + " padding padding padding\\n");
} else if (mode === "listing") {
  console.log("LISTING " + JSON.stringify(fs.readdirSync(".", { recursive: true }).sort(byUnit)));
}
`;
}

interface Rig {
  root: string;
  moduleDir: string;
  archive: string;
  javaHome: string;
  bwrap: string;
  argsFile: string;
  pidFile: string;
  termFile: string;
}

/** A module folder (path with a space), a fake JDK, a fake bwrap and an archive whose text is `mode`. */
async function rig(mode: string): Promise<Rig> {
  const root = await scratch("start");
  const moduleDir = join(root, "my module");
  await mkdir(join(moduleDir, "target"), { recursive: true });
  const archive = join(moduleDir, "target", "app.jar");
  await writeFile(archive, mode);
  const javaHome = join(root, "jdk 17");
  await mkdir(join(javaHome, "bin"), { recursive: true });
  const pidFile = join(root, "java.pid");
  const termFile = join(root, "java.term");
  const argsFile = join(root, "bwrap-args.json");
  const java = join(javaHome, "bin", "java");
  await writeFile(java, fakeJavaScript(pidFile, termFile));
  await chmod(java, 0o755);
  const bwrap = join(root, "fake bwrap.cjs");
  await writeFile(bwrap, fakeBwrapScript(argsFile));
  await chmod(bwrap, 0o755);
  return { root, moduleDir, archive, javaHome, bwrap, argsFile, pidFile, termFile };
}

async function startRig(
  r: Rig,
  extra: Partial<Parameters<typeof startProgram>[0]> = {},
): Promise<ProgramStart> {
  return startProgram({
    javaHome: r.javaHome,
    archive: r.archive,
    moduleDir: r.moduleDir,
    sandbox: { active: true, command: r.bwrap },
    sandboxRoots: [r.root],
    limitMs: 10_000,
    killAfterMs: 100,
    ...extra,
  });
}

/** Whether a process still runs; a zombie that nobody collected yet counts as gone. */
async function alive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => undefined);
  return stat === undefined || !stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
}

async function expectNoProcess(r: Rig): Promise<void> {
  const pid = Number(await readFile(r.pidFile, "utf8"));
  await vi.waitFor(async () => expect(await alive(pid)).toBe(false), { timeout: 5_000 });
}

async function listingOf(r: Rig, extra: Partial<Parameters<typeof startProgram>[0]> = {}) {
  const result = await startRig(r, extra);
  expect(result.status).toBe("exited");
  const line = result.status === "exited" ? (result.lines.at(-1) ?? "") : "";
  expect(line.startsWith("LISTING ")).toBe(true);
  return JSON.parse(line.slice("LISTING ".length)) as string[];
}

describe("startProgram with a fake sandbox and JDK", () => {
  it("ends the watch at Spring's line as started and leaves no process", async () => {
    const r = await rig("spring");
    expect(await startRig(r)).toEqual({ status: "started" });
    await expectNoProcess(r);
  });

  it("puts --unshare-net before --chdir and gives the status descriptor", async () => {
    const r = await rig("spring");
    await startRig(r);
    const args = JSON.parse(await readFile(r.argsFile, "utf8")) as string[];
    expect(args.indexOf("--unshare-net")).toBeGreaterThan(-1);
    expect(args.indexOf("--unshare-net")).toBeLessThan(args.indexOf("--chdir"));
    expect(args[args.indexOf("--json-status-fd") + 1]).toBe("3");
  });

  it("calls a program that stays running after the limit and ends it", async () => {
    const r = await rig("stay");
    expect(await startRig(r, { limitMs: 800 })).toEqual({ status: "running" });
    await expectNoProcess(r);
  });

  it("kills a program that ignores TERM", async () => {
    const r = await rig("ignore-term");
    expect(await startRig(r, { limitMs: 800 })).toEqual({ status: "running" });
    expect(await readFile(r.termFile, "utf8")).toBe("term");
    await expectNoProcess(r);
  });

  it("gives the cause and the lines of exit code 1", async () => {
    const r = await rig("fail");
    expect(await startRig(r)).toEqual({
      status: "exited",
      exitCode: 1,
      cause: "java.io.IOException",
      lines: ["Caused by: java.io.IOException: disk full"],
    });
  });

  it("reports exit code 0", async () => {
    const r = await rig("exit0");
    expect(await startRig(r)).toEqual({ status: "exited", exitCode: 0, lines: ["bye"] });
  });

  it("keeps the end of more than 200 KB of output", async () => {
    const r = await rig("big");
    const result = await startRig(r);
    expect(result.status).toBe("exited");
    const lines = result.status === "exited" ? result.lines : [];
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)?.startsWith("line 49999 ")).toBe(true);
  });

  it("copies the module's files, not target, .git or node_modules", async () => {
    const r = await rig("listing");
    await mkdir(join(r.moduleDir, "src"), { recursive: true });
    await mkdir(join(r.moduleDir, ".git"), { recursive: true });
    await mkdir(join(r.moduleDir, "node_modules", "m"), { recursive: true });
    await writeFile(join(r.moduleDir, "pom.xml"), "<project/>");
    await writeFile(join(r.moduleDir, "src", "A.java"), "class A {}");
    await writeFile(join(r.moduleDir, ".git", "HEAD"), "ref");
    await writeFile(join(r.moduleDir, "node_modules", "m", "i.js"), "x");
    const real = await realpath(r.moduleDir);
    await symlink("pom.xml", join(r.moduleDir, "rel-link"));
    await symlink(join(real, "pom.xml"), join(r.moduleDir, "abs-link"));
    expect(await listingOf(r)).toEqual(["abs-link", "pom.xml", "rel-link", "src", "src/A.java"]);
  });

  it("gives an empty working folder for a link that leaves the module", async () => {
    const r = await rig("listing");
    await writeFile(join(r.moduleDir, "pom.xml"), "<project/>");
    await symlink(r.root, join(r.moduleDir, "outside"));
    expect(await listingOf(r)).toEqual([]);
  });

  it("gives an empty working folder for a module above the size limit", async () => {
    const r = await rig("listing");
    await writeFile(join(r.moduleDir, "big.bin"), "x".repeat(100));
    expect(await listingOf(r, { maxCopyBytes: 10 })).toEqual([]);
    expect(await listingOf(r, { maxCopyBytes: 1000 })).toEqual(["big.bin"]);
  });

  it("says an archive that is not a file is not run", async () => {
    const r = await rig("exit0");
    const result = await startRig(r, { archive: r.moduleDir });
    expect(result).toMatchObject({ status: "not_run" });
    expect(result.status === "not_run" && result.reason).toContain("is not a file");
  });

  it("says a missing archive is not run", async () => {
    const r = await rig("exit0");
    const result = await startRig(r, { archive: join(r.root, "gone.jar") });
    expect(result.status === "not_run" && result.reason).toContain("gone.jar does not exist");
  });

  it("does not start anything in an inactive sandbox", async () => {
    const r = await rig("exit0");
    const result = await startRig(r, { sandbox: { active: false, reason: "no bwrap here" } });
    expect(result).toMatchObject({ status: "not_run" });
    expect(result.status === "not_run" && result.cause).toBeUndefined();
    expect(result.status === "not_run" && result.reason).toContain("no bwrap here");
  });

  it("calls a bwrap that fails before the program starts an environment fault", async () => {
    const r = await rig("BWRAP_FAIL");
    const result = await startRig(r);
    expect(result).toMatchObject({ status: "not_run", cause: "environment" });
    expect(result.status === "not_run" && result.reason).toContain("No permissions");
  });

  it("calls a program that bwrap could not execute an environment fault", async () => {
    const r = await rig("NOEXEC");
    expect(await startRig(r)).toMatchObject({ status: "not_run", cause: "environment" });
  });

  it("calls a bwrap that cannot be spawned an environment fault", async () => {
    const r = await rig("exit0");
    const result = await startRig(r, { sandbox: { active: true, command: join(r.root, "none") } });
    expect(result).toMatchObject({ status: "not_run", cause: "environment" });
  });

  it("calls a JDK without bin/java an environment fault", async () => {
    const r = await rig("exit0");
    const result = await startRig(r, { javaHome: join(r.root, "no jdk") });
    expect(result).toMatchObject({ status: "not_run", cause: "environment" });
  });
});

const exited = (exitCode: number, cause?: string, lines: string[] = []): ProgramStart => ({
  status: "exited",
  exitCode,
  ...(cause === undefined ? {} : { cause }),
  lines,
});
const started: ProgramStart = { status: "started" };
const running: ProgramStart = { status: "running" };

describe("compareStarts", () => {
  it("judges nothing when a side was not run", () => {
    const skipped: ProgramStart = { status: "not_run", reason: "no sandbox" };
    expect(compareStarts(skipped, started)).toMatchObject({ verdict: "not_judged" });
    expect(compareStarts(started, skipped).detail).toContain("no sandbox");
  });
  it("is worse when a working program ends with another code", () => {
    const after = exited(1, "java.lang.IllegalArgumentException", [
      "Caused by: java.lang.IllegalArgumentException: Unsupported class file major version 61",
    ]);
    const result = compareStarts(started, after);
    expect(result.verdict).toBe("worse");
    expect(result.detail).toContain("started on Java 8");
    expect(result.detail).toContain(
      "exit code 1 on Java 17: java.lang.IllegalArgumentException: Unsupported class file major version 61",
    );
    expect(compareStarts(running, exited(2)).verdict).toBe("worse");
    expect(compareStarts(exited(0), exited(3)).verdict).toBe("worse");
  });
  it("is worse when a server ends at once, same when a program that ended stays ended", () => {
    expect(compareStarts(started, exited(0)).verdict).toBe("worse");
    expect(compareStarts(running, exited(0)).detail).toContain("not running");
    expect(compareStarts(exited(0), exited(0)).verdict).toBe("same");
    expect(compareStarts(started, running).verdict).toBe("same");
    expect(compareStarts(exited(0), started).verdict).toBe("same");
  });
  it("is same when a failing old program got further", () => {
    expect(compareStarts(exited(1), started).verdict).toBe("same");
    expect(compareStarts(exited(1), running).verdict).toBe("same");
    expect(compareStarts(exited(1), exited(0)).verdict).toBe("same");
  });
  it("is not judged, naming the place, when both stop at the same cause or code", () => {
    const same = compareStarts(
      exited(1, "a.B", ["Caused by: a.B: no db"]),
      exited(1, "a.B", ["Caused by: a.B: no db"]),
    );
    expect(same.verdict).toBe("not_judged");
    expect(same.detail).toContain(
      "same place: a.B: no db. Whether the new program starts beyond it",
    );
    const usage = compareStarts(exited(2), exited(2));
    expect(usage.verdict).toBe("not_judged");
    expect(usage.detail).toContain("same place: exit code 2.");
  });
  it("is worse only for a cause that belongs to Java 9 to 17", () => {
    const old = exited(1, "a.B");
    expect(
      compareStarts(old, exited(1, "java.lang.reflect.InaccessibleObjectException")).verdict,
    ).toBe("worse");
    expect(compareStarts(old, exited(1, "c.D")).verdict).toBe("not_judged");
    expect(compareStarts(exited(1), exited(2)).verdict).toBe("not_judged");
    expect(compareStarts(exited(1, "a.B"), exited(1)).verdict).toBe("not_judged");
  });
});

describe("belongsToNewJava", () => {
  const hit = (cause: string, ...lines: string[]): boolean => belongsToNewJava({ cause, lines });
  it("knows the list", () => {
    expect(hit("x", "Unsupported class file major version 61")).toBe(true);
    expect(hit("java.lang.UnsupportedClassVersionError")).toBe(true);
    expect(hit("x", 'module java.base does not "opens java.lang" to unnamed module')).toBe(true);
    expect(hit("x", 'module java.base does not "exports sun.nio.ch"')).toBe(true);
    expect(hit("java.lang.IllegalAccessError", "module java.base cannot access")).toBe(true);
    expect(hit("java.lang.IllegalAccessError", "plain")).toBe(false);
    for (const pkg of [
      "javax/xml/bind/JAXBException",
      "javax.activation.DataSource",
      "javax.annotation.Resource",
      "javax.jws.WebService",
      "javax.xml.ws.Service",
      "sun/misc/Unsafe",
      "sun.reflect.Reflection",
      "com/sun/Foo",
    ]) {
      expect(
        hit("java.lang.NoClassDefFoundError", `Caused by: java.lang.NoClassDefFoundError: ${pkg}`),
      ).toBe(true);
      expect(hit("java.lang.ClassNotFoundException", pkg)).toBe(true);
    }
    expect(hit("java.lang.NoClassDefFoundError", "org/other/Thing")).toBe(false);
    expect(hit("x", "javax/xml/bind/JAXBException")).toBe(false);
    expect(
      hit(
        "java.lang.ClassCastException",
        "class jdk.internal.loader.ClassLoaders$AppClassLoader cannot be cast",
      ),
    ).toBe(true);
    expect(hit("java.lang.ClassCastException", "other")).toBe(false);
  });
});
