import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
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
  it("is same, naming the place, when both stop at the same cause or code", () => {
    const same = compareStarts(
      exited(1, "a.B", ["Caused by: a.B: no db"]),
      exited(1, "a.B", ["Caused by: a.B: no db"]),
    );
    expect(same.verdict).toBe("same");
    expect(same.detail).toContain("same place: a.B: no db");
    const usage = compareStarts(exited(2), exited(2));
    expect(usage.verdict).toBe("same");
    expect(usage.detail).toContain("exit code 2");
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
