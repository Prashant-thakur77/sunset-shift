import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkLibraries,
  jarVersion,
  LIBRARIES,
  type LibrariesInput,
  librariesVerdict,
  libraryEvidence,
  parseReader,
  type ReaderRunner,
} from "./class-reader.js";
import type { ProbeRun } from "./framework-reader.js";
import { fakeJar } from "./test-support/fake-jar.js";
import { scratch } from "./test-support/fixture.js";

const MAGIC = [0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61];
const BUDDY = "net/bytebuddy/ByteBuddy";
const ENTRY = "net/bytebuddy/utility/OpenedClassReader.class";

async function setup(
  classText: string,
  runner: ReaderRunner,
  jar = "byte-buddy-1.10.18.jar",
  entry = ENTRY,
): Promise<{ input: LibrariesInput; events: string[] }> {
  const dir = await scratch("libraries");
  await mkdir(join(dir, "target", "classes"), { recursive: true });
  await writeFile(
    join(dir, "target", "classes", "App.class"),
    Buffer.concat([Buffer.from(MAGIC), Buffer.from(classText)]),
  );
  const path = join(dir, jar);
  await writeFile(path, fakeJar([entry]));
  const events: string[] = [];
  return {
    events,
    input: {
      worktree: dir,
      javaHome: "/jdk",
      classes: [{ file: "target/classes/App.class", major: 61 }],
      classpath: [path],
      oldMajor: 52,
      emit: (kind) => events.push(kind),
      runner,
    },
  };
}

const says =
  (stdout: string, extra: Partial<ProbeRun> = {}): ReaderRunner =>
  async () => ({ stdout, stderr: "", code: 0, timedOut: false, ...extra });

describe("checkLibraries", () => {
  it("parses lines and versions and names the library in the evidence", () => {
    expect(parseReader("result ok\n")).toEqual({ state: "ok", message: "" });
    expect(parseReader("result fail x y")).toEqual({ state: "fail", message: "x y" });
    expect(parseReader("result error z")?.state).toBe("error");
    expect(parseReader("result fail ")).toEqual({ state: "fail", message: "" });
    expect(parseReader("result error")).toEqual({ state: "error", message: "" });
    expect(parseReader("nothing")).toBeUndefined();
    expect(jarVersion("/m/byte-buddy-1.10.18.jar")).toBe("1.10.18");
    expect(jarVersion("/m/shaded.jar")).toBe("unknown version");
    const [buddy, , javassist] = LIBRARIES;
    if (buddy === undefined || javassist === undefined) throw new Error("libraries");
    const base = { library: buddy, version: "1.10.18", major: 61, module: "", message: "m" };
    expect(libraryEvidence(base)).toBe(
      "byte-buddy 1.10.18 cannot read Java 17 class files (m). A library or agent that works on class files then does nothing or fails, and no test has to show it. Raise it to 1.11.22 or later.",
    );
    expect(libraryEvidence({ ...base, major: 65, module: "a" })).toContain("supports Java 21");
    expect(libraryEvidence({ ...base, library: javassist })).not.toContain("Raise");
    const guice = LIBRARIES.find((l) => l.id === "guice");
    if (guice === undefined) throw new Error("guice");
    const hashed = libraryEvidence({
      ...base,
      library: guice,
      message: 'does not "opens java.lang" to unnamed module @7137feef',
    });
    expect(hashed).toContain("to unnamed module)");
    expect(hashed).not.toContain("@7137feef");
  });

  it("refuses a library that cannot read the classes", async () => {
    const s = await setup(BUDDY, says("result fail Unsupported class file major version 61\n"));
    const r = await checkLibraries(s.input);
    expect(r.check?.status).toBe("failed");
    expect(r.refusals).toEqual([
      {
        reason: "class_reader_too_old",
        evidence: expect.stringContaining("byte-buddy 1.10.18 cannot read Java 17 class files"),
      },
    ]);
  });

  it("passes a library that reads them", async () => {
    const s = await setup(BUDDY, says("result ok\n"));
    expect((await checkLibraries(s.input)).check?.status).toBe("passed");
  });

  it("adds no check when no production class refers to the library", async () => {
    const s = await setup("java/lang/Object", says("result fail x"));
    const r = await checkLibraries(s.input);
    expect(r.check).toBeUndefined();
    expect(s.events).toEqual(["check_skipped"]);
  });

  it("skips when the referred library is not on the class path", async () => {
    const s = await setup("org/objectweb/asm/Foo", says("result ok"), "x.jar", "a/B.class");
    expect((await checkLibraries(s.input)).check).toBeUndefined();
  });

  it("is not run when the probe fails, times out, cannot ask or the base was above Java 8", async () => {
    const failing = await setup(BUDDY, says("", { code: 1 }));
    expect(await checkLibraries(failing.input)).toMatchObject({
      check: { status: "not_run", cause: "environment" },
      refusals: [],
    });
    const slow = await setup(BUDDY, says("", { timedOut: true }));
    expect((await checkLibraries(slow.input)).check?.detail).toContain("limit of 60 s");
    const broken = await setup(BUDDY, async () => {
      throw new Error("no java");
    });
    expect((await checkLibraries(broken.input)).check?.detail).toContain("did not start");
    const cannot = await setup(BUDDY, says("result error NoSuchMethodError\n"));
    const c = await checkLibraries(cannot.input);
    expect(c.check?.status).toBe("not_run");
    expect(c.check?.cause).toBeUndefined();
    const old = await setup(BUDDY, says("result fail x"));
    expect((await checkLibraries({ ...old.input, oldMajor: 61 })).refusals).toEqual([]);
    const none = await setup(BUDDY, says("result ok"));
    expect((await checkLibraries({ ...none.input, classpath: undefined })).check?.detail).toContain(
      "no class path",
    );
  });

  it("asks Guice with the whole class path, the Guice jar first", async () => {
    const guice = "com/google/inject/Guice";
    const s = await setup(guice, says("result ok"), "guice-3.0.jar", `${guice}.class`);
    const other = join(s.input.worktree, "guava-1.jar");
    await writeFile(other, fakeJar(["a/B.class"]));
    const asked: Parameters<ReaderRunner>[0][] = [];
    const runner: ReaderRunner = async (request) => {
      asked.push(request);
      return { stdout: "result ok\n", stderr: "", code: 0, timedOut: false };
    };
    const jar = join(s.input.worktree, "guice-3.0.jar");
    const r = await checkLibraries({ ...s.input, classpath: [other, jar], runner });
    expect(r.check?.status).toBe("passed");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.classpath).toEqual([jar, other]);
    expect(asked[0]?.opens).toBeUndefined();
  });

  it("refuses Guice that cannot create an object, with the new text", async () => {
    const guice = "com/google/inject/Guice";
    const s = await setup(
      guice,
      says("result fail InaccessibleObjectException: Unable to make defineClass\n"),
      "guice-3.0.jar",
      `${guice}.class`,
    );
    const r = await checkLibraries(s.input);
    expect(r.check?.status).toBe("failed");
    expect(r.refusals[0]?.evidence).toBe(
      "guice 3.0 cannot create an object on Java 17 (InaccessibleObjectException: Unable to make defineClass). A program that injects a class then fails, and no test has to show it. Raise it to 5.0.1 or later.",
    );
    const cannot = await setup(
      guice,
      says("result error NoSuchMethodException\n"),
      "guice-3.0.jar",
      `${guice}.class`,
    );
    expect((await checkLibraries(cannot.input)).check?.status).toBe("not_run");
    const none = await setup(
      "java/lang/Object",
      says("result fail x"),
      "guice-3.0.jar",
      `${guice}.class`,
    );
    expect((await checkLibraries(none.input)).check).toBeUndefined();
  });

  it("opens java.lang for Guice when the POM does", async () => {
    const guice = "com/google/inject/Guice";
    const s = await setup(guice, says("result ok"), "guice-3.0.jar", `${guice}.class`);
    await writeFile(
      join(s.input.worktree, "pom.xml"),
      "<Add-Opens>java.base/java.lang</Add-Opens>",
    );
    const asked: Parameters<ReaderRunner>[0][] = [];
    const r = await checkLibraries({
      ...s.input,
      runner: async (request) => {
        asked.push(request);
        return { stdout: "result ok\n", stderr: "", code: 0, timedOut: false };
      },
    });
    expect(asked[0]?.opens).toBe(true);
    expect(r.check?.detail).toContain("--add-opens java.base/java.lang=ALL-UNNAMED");
  });

  it("looks at each module below a parent", async () => {
    const s = await setup(BUDDY, says("result ok"));
    const web = join(s.input.worktree, "web", "target", "classes");
    await mkdir(web, { recursive: true });
    await writeFile(join(web, "A.class"), Buffer.concat([Buffer.from(MAGIC), Buffer.from(BUDDY)]));
    const jar = join(s.input.worktree, "byte-buddy-1.10.18.jar");
    const r = await checkLibraries({
      ...s.input,
      classes: [{ file: "web/target/classes/A.class", major: 61 }],
      classpath: undefined,
      classpathOf: async () => [jar],
      runner: says("result fail Unsupported class file major version 61"),
    });
    expect(r.refusals[0]?.evidence).toContain("(module web)");
    const lost = await checkLibraries({
      ...s.input,
      classes: [{ file: "web/target/classes/A.class", major: 61 }],
      classpathOf: async () => {
        throw new Error("maven failed");
      },
    });
    expect(lost.check?.detail).toContain("maven failed");
  });
});

describe("librariesVerdict", () => {
  it("is not_run when nothing was measured", () => {
    const { check } = librariesVerdict({ ok: 0, refusals: [], notRun: [], environment: false });
    expect(check?.status).toBe("not_run");
    expect(check?.detail).toBe("nothing was measured");
  });

  it("passes with one measured probe", () => {
    const { check } = librariesVerdict({ ok: 1, refusals: [], notRun: [], environment: false });
    expect(check?.status).toBe("passed");
  });

  it("fails on a refusal", () => {
    const refusals = [{ reason: "class_reader_too_old" as const, evidence: "x" }];
    const result = librariesVerdict({ ok: 0, refusals, notRun: [], environment: false });
    expect(result.check?.status).toBe("failed");
    expect(result.refusals).toEqual(refusals);
  });
});
