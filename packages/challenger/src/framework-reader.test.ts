import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkFramework,
  type FrameworkInput,
  frameworkEvidence,
  frameworkVerdict,
  jarHas,
  moduleOf,
  openedBy,
  type ProbeRun,
  type ProbeRunner,
  parseProbe,
  springUse,
  springVersion,
} from "./framework-reader.js";
import { fakeJar } from "./test-support/fake-jar.js";
import { scratch } from "./test-support/fixture.js";

const MAGIC = [0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61];
const classBytes = (text: string): Buffer => Buffer.concat([Buffer.from(MAGIC), Buffer.from(text)]);
const ANNOTATION = "Lorg/springframework/boot/autoconfigure/SpringBootApplication;";

interface Setup {
  input: FrameworkInput;
  events: { kind: string; data: unknown }[];
  calls: string[];
}

async function setup(options: {
  classText?: string;
  xml?: string;
  jar?: boolean;
  jarName?: string;
  runner?: ProbeRunner;
  files?: Record<string, string>;
  classpath?: boolean;
}): Promise<Setup> {
  const dir = await scratch("framework");
  const classes = join(dir, "target", "classes", "demo");
  await mkdir(classes, { recursive: true });
  await writeFile(join(classes, "App.class"), classBytes(options.classText ?? "nothing"));
  if (options.xml !== undefined) {
    await mkdir(join(dir, "src", "main", "resources"), { recursive: true });
    await writeFile(join(dir, "src", "main", "resources", "beans.xml"), options.xml);
  }
  for (const [file, text] of Object.entries(options.files ?? {})) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), text);
  }
  const jar = join(dir, options.jarName ?? "spring-core-5.2.6.jar");
  await writeFile(
    jar,
    fakeJar(options.jar === false ? ["a/B.class"] : ["org/springframework/asm/ClassReader.class"]),
  );
  const events: Setup["events"] = [];
  const calls: string[] = [];
  const runner: ProbeRunner =
    options.runner ??
    (async (request) => {
      calls.push(request.classFile);
      return { stdout: "read ok\ngenerate ok\n", stderr: "", code: 0, timedOut: false };
    });
  return {
    events,
    calls,
    input: {
      worktree: dir,
      javaHome: "/jdk",
      classes: [{ file: "target/classes/demo/App.class", major: 61 }],
      classpath: options.classpath === false ? undefined : [jar],
      oldMajor: 52,
      emit: (kind, data) => events.push({ kind, data }),
      runner,
    },
  };
}

const run = (stdout: string, extra: Partial<ProbeRun> = {}): ProbeRunner => {
  return async () => ({ stdout, stderr: "", code: 0, timedOut: false, ...extra });
};

describe("helpers", () => {
  it("reads the module of a class, the version of a jar and the probe lines", () => {
    expect(moduleOf("target/classes/a/B.class")).toBe("");
    expect(moduleOf("x/y/target/classes/a/B.class")).toBe("x/y");
    expect(springVersion("/m/spring-core-5.2.6.jar")).toBe("5.2.6");
    expect(springVersion("/m/other.jar")).toBe("unknown version");
    expect(parseProbe("read ok\ngenerate fail X: y\n")).toEqual({
      read: { state: "ok", message: "" },
      generate: { state: "fail", message: "X: y" },
    });
    expect(parseProbe("read fail \ngenerate error\n")).toEqual({
      read: { state: "fail", message: "" },
      generate: { state: "error", message: "" },
    });
    expect(parseProbe("read ok\n")).toBeUndefined();
    expect(parseProbe("read error E\ngenerate ok")?.read.state).toBe("error");
  });

  it("finds an entry of a jar and says no for anything else", async () => {
    const dir = await scratch("jar");
    const jar = join(dir, "a.jar");
    await writeFile(jar, fakeJar(["x/Y.class", "z"]));
    expect(await jarHas(jar, "x/Y.class")).toBe(true);
    expect(await jarHas(jar, "x/Z.class")).toBe(false);
    await writeFile(join(dir, "bad.jar"), "not a zip");
    expect(await jarHas(join(dir, "bad.jar"), "x")).toBe(false);
    expect(await jarHas(join(dir, "missing.jar"), "x")).toBe(false);
  });

  it("recognises the ways Spring is told to scan", () => {
    expect(springUse([ANNOTATION]).scans).toBe(true);
    expect(springUse(["org/springframework/boot/SpringApplication"]).scans).toBe(true);
    expect(springUse(["org/springframework/context/annotation/ComponentScans"]).scans).toBe(true);
    const config = "org/springframework/context/annotation/Configuration;";
    expect(springUse([config]).scans).toBe(true);
    expect(springUse(["Lorg/springframework/stereotype/Component;"]).scans).toBe(true);
    expect(springUse(["Lorg/springframework/stereotype/Service;"]).scans).toBe(true);
    expect(springUse(["Lorg/springframework/web/bind/annotation/RestController;"]).scans).toBe(
      true,
    );
    expect(springUse(["Lorg/aspectj/lang/annotation/Aspect;"]).scans).toBe(false);
    expect(
      springUse([
        "Lorg/aspectj/lang/annotation/Aspect;",
        "Lorg/springframework/stereotype/Component;",
      ]).scans,
    ).toBe(true);
    expect(
      springUse([
        config,
        "org/springframework/context/annotation/AnnotationConfigApplicationContext",
      ]).scans,
    ).toBe(true);
    expect(springUse(["java/lang/Object"])).toEqual({ scans: false, configuration: false });
  });

  it("writes the evidence for the worker", () => {
    const base = {
      version: "5.2.6",
      major: 61,
      module: "",
      failed: "read" as const,
      message: "Unsupported class file major version 61",
      argLines: [],
    };
    expect(frameworkEvidence(base)).toBe(
      "Spring 5.2.6 cannot read Java 17 class files (Unsupported class file major version 61), so the application fails while it scans for components. Raise Spring to 5.3.3 or later (Spring Boot 2.5.5 or later) in the module that sets its version.",
    );
    expect(frameworkEvidence({ ...base, major: 65, module: "web" })).toContain(
      "a version that supports Java 21",
    );
    expect(frameworkEvidence({ ...base, major: 65, module: "web" })).toContain("(module web)");
    const generate = frameworkEvidence({
      ...base,
      failed: "generate",
      argLines: ["--add-opens java.base/java.lang=ALL-UNNAMED"],
    });
    expect(generate).toContain("cannot generate subclasses");
    expect(generate).toContain(
      "The JVM option in the test configuration does not reach the application.",
    );
  });
});

describe("openedBy matches the exact package", () => {
  const pomWith = async (text: string): Promise<string> => {
    const dir = await scratch("opened-by");
    await writeFile(join(dir, "pom.xml"), `<project>${text}</project>`);
    return dir;
  };
  it("does not take java.lang.invoke or java.lang.reflect for java.lang", async () => {
    const dir = await pomWith(
      "<Add-Opens>java.base/java.lang.invoke java.base/java.lang.reflect</Add-Opens>",
    );
    expect(await openedBy(dir)).toBeUndefined();
    expect(await openedBy(dir, "java.lang.invoke")).toContain("java.base/java.lang.invoke");
    expect(await openedBy(dir, "java.lang.reflect")).toBeDefined();
  });
  it("finds the package among several entries", async () => {
    const dir = await pomWith(
      "<Add-Opens>java.base/java.util\n    java.base/java.lang java.base/java.lang.invoke</Add-Opens>",
    );
    expect(await openedBy(dir)).toBeDefined();
    expect(await openedBy(dir, "java.lang.invoke")).toBeDefined();
    expect(await openedBy(dir, "java.io")).toBeUndefined();
  });
  it("does not take a war for opening java.lang.invoke", async () => {
    const dir = await pomWith("<packaging>war</packaging>");
    expect(await openedBy(dir)).toBeDefined();
    expect(await openedBy(dir, "java.lang.invoke")).toBeUndefined();
  });
});

describe("checkFramework", () => {
  it("does not apply to a module with no class Spring reads or scans", async () => {
    const s = await setup({ classText: "Lorg/aspectj/lang/annotation/Aspect;" });
    const r = await checkFramework(s.input);
    expect(r.check).toBeUndefined();
    expect(s.calls).toEqual([]);
    expect(s.events.map((e) => e.kind)).toEqual(["check_skipped"]);
    expect(s.events[0]?.data).toMatchObject({
      detail: "no production class is read or scanned by Spring",
    });
  });

  it("applies to a library whose classes carry Spring annotations and words the evidence for it", async () => {
    const s = await setup({
      classText: "Lorg/springframework/stereotype/Component;",
      runner: run("read fail Unsupported class file major version 61\ngenerate ok\n"),
    });
    await writeFile(
      join(s.input.worktree, "pom.xml"),
      "<project><packaging>war</packaging></project>",
    );
    const r = await checkFramework(s.input);
    expect(r.check?.status).toBe("failed");
    expect(r.refusals[0]?.evidence).toContain("a program that uses these classes fails");
    expect(r.refusals[0]?.evidence).not.toContain("the application fails");
    expect(r.check?.detail).not.toContain("add-opens");
    const both = await setup({
      classText: "Lorg/aspectj/lang/annotation/Aspect;Lorg/springframework/stereotype/Component;",
    });
    expect((await checkFramework(both.input)).check?.status).toBe("passed");
    const config = await setup({
      classText: "Lorg/springframework/context/annotation/Configuration;",
    });
    expect((await checkFramework(config.input)).check?.status).toBe("passed");
  });

  it("words the evidence of a library", () => {
    const base = {
      version: "5.2.6",
      major: 61,
      module: "",
      failed: "generate" as const,
      message: "x",
      argLines: [],
      library: true,
    };
    expect(frameworkEvidence(base)).toContain("so a program that uses these classes fails when");
  });

  it("does not apply without Spring's reader on the class path", async () => {
    const s = await setup({ classText: ANNOTATION, jar: false });
    expect((await checkFramework(s.input)).check).toBeUndefined();
    expect(s.events.map((e) => e.kind)).toEqual(["check_skipped"]);
  });

  it("applies to an annotation, an XML component-scan and an auto-loaded configuration", async () => {
    const annotated = await setup({ classText: ANNOTATION });
    expect((await checkFramework(annotated.input)).check?.status).toBe("passed");
    const xml = await setup({ xml: '<context:component-scan base-package="a"/>' });
    expect((await checkFramework(xml.input)).check?.status).toBe("passed");
    const config = "Lorg/springframework/context/annotation/Configuration;";
    const factories = await setup({
      classText: config,
      files: { "src/main/resources/META-INF/spring.factories": "x=y" },
    });
    expect((await checkFramework(factories.input)).check?.status).toBe("passed");
    const alone = await setup({ classText: config });
    expect((await checkFramework(alone.input)).check?.status).toBe("passed");
    const none = await setup({ classText: "nothing" });
    expect((await checkFramework(none.input)).check).toBeUndefined();
  });

  it("refuses a Spring that cannot read the classes, with the evidence", async () => {
    const s = await setup({
      classText: ANNOTATION,
      runner: run("read fail Unsupported class file major version 61\ngenerate ok\n"),
    });
    const r = await checkFramework(s.input);
    expect(r.check?.status).toBe("failed");
    expect(r.refusals).toEqual([
      {
        reason: "framework_too_old",
        evidence:
          "Spring 5.2.6 cannot read Java 17 class files (Unsupported class file major version 61), so the application fails while it scans for components. Raise Spring to 5.3.3 or later (Spring Boot 2.5.5 or later) in the module that sets its version.",
      },
    ]);
  });

  it("refuses a Spring that cannot generate subclasses and names the JVM option", async () => {
    const s = await setup({
      classText: ANNOTATION,
      runner: run("read ok\ngenerate fail InaccessibleObjectException: defineClass\n"),
    });
    const r = await checkFramework({
      ...s.input,
      argLines: ["-Xmx1g --add-opens java.base/java.lang=ALL-UNNAMED"],
    });
    expect(r.refusals[0]?.evidence).toContain("cannot generate subclasses");
    expect(r.refusals[0]?.evidence).toContain("does not reach the application");
  });

  it("is not run when the program fails, times out, cannot ask or has no class path", async () => {
    const failing = await setup({
      classText: ANNOTATION,
      runner: run("", { code: 1, stderr: "boom" }),
    });
    const a = await checkFramework(failing.input);
    expect(a.check).toMatchObject({ status: "not_run", cause: "environment" });
    expect(a.refusals).toEqual([]);
    const slow = await setup({
      classText: ANNOTATION,
      runner: run("", { timedOut: true, code: -1 }),
    });
    expect((await checkFramework(slow.input)).check?.detail).toContain("limit of 60 s");
    const broken = await setup({
      classText: ANNOTATION,
      runner: async () => {
        throw new Error("no java");
      },
    });
    expect((await checkFramework(broken.input)).check?.detail).toContain("did not start");
    const cannot = await setup({
      classText: ANNOTATION,
      runner: run("read error X\ngenerate ok\n"),
    });
    expect((await checkFramework(cannot.input)).check?.status).toBe("not_run");
    const none = await setup({ classText: ANNOTATION, classpath: false });
    expect((await checkFramework(none.input)).check?.detail).toContain("no class path");
  });

  it("runs the probe with java.lang opened for a jar with Add-Opens and for a war, and says so", async () => {
    const asked: (boolean | undefined)[] = [];
    const watch: ProbeRunner = async (request) => {
      asked.push(request.opens);
      return { stdout: "read ok\ngenerate ok\n", stderr: "", code: 0, timedOut: false };
    };
    const manifest = await setup({ classText: ANNOTATION, runner: watch });
    await writeFile(
      join(manifest.input.worktree, "pom.xml"),
      "<project><Add-Opens>java.base/java.lang</Add-Opens></project>",
    );
    const a = await checkFramework(manifest.input);
    expect(a.check?.detail).toContain(
      "--add-opens java.base/java.lang=ALL-UNNAMED because the POM",
    );
    const war = await setup({ classText: ANNOTATION, runner: watch });
    await writeFile(
      join(war.input.worktree, "pom.xml"),
      "<project><packaging>war</packaging></project>",
    );
    expect((await checkFramework(war.input)).check?.detail).toContain("war without");
    const boot = await setup({ classText: ANNOTATION, runner: watch });
    await writeFile(
      join(boot.input.worktree, "pom.xml"),
      "<project><packaging>war</packaging><artifactId>spring-boot-maven-plugin</artifactId></project>",
    );
    await checkFramework(boot.input);
    const plain = await setup({ classText: ANNOTATION, runner: watch });
    await checkFramework(plain.input);
    expect(asked).toEqual([true, true, undefined, undefined]);
  });

  it("does not refuse when the base commit was already above Java 8", async () => {
    const s = await setup({ classText: ANNOTATION, runner: run("read fail x\ngenerate ok\n") });
    const r = await checkFramework({ ...s.input, oldMajor: 61 });
    expect(r.check?.status).toBe("not_run");
    expect(r.refusals).toEqual([]);
  });

  it("looks at each module below a parent and names the failing one", async () => {
    const s = await setup({ classText: "nothing" });
    const web = join(s.input.worktree, "web", "target", "classes");
    await mkdir(web, { recursive: true });
    await writeFile(join(web, "A.class"), classBytes(ANNOTATION));
    const jar = join(s.input.worktree, "spring-core-5.2.6.jar");
    const r = await checkFramework({
      ...s.input,
      classes: [{ file: "web/target/classes/A.class", major: 61 }],
      classpath: undefined,
      classpathOf: async () => [jar],
      runner: run("read fail Unsupported class file major version 61\ngenerate ok\n"),
    });
    expect(r.refusals[0]?.evidence).toContain("(module web)");
    const lost = await checkFramework({
      ...s.input,
      classes: [{ file: "web/target/classes/A.class", major: 61 }],
      classpath: undefined,
      classpathOf: async () => {
        throw new Error("maven failed");
      },
    });
    expect(lost.check?.detail).toContain("maven failed");
  });
});

describe("frameworkVerdict", () => {
  const base = { refusals: [], notRun: [], optionNotes: [], environment: false };

  it("is not_run when nothing was measured", () => {
    const { check } = frameworkVerdict({ ...base, ok: 0 });
    expect(check?.status).toBe("not_run");
    expect(check?.detail).toBe("nothing was measured");
  });

  it("passes with one measured probe", () => {
    expect(frameworkVerdict({ ...base, ok: 1 }).check?.status).toBe("passed");
  });

  it("fails on a refusal", () => {
    const refusals = [{ reason: "framework_too_old" as const, evidence: "x" }];
    const result = frameworkVerdict({ ...base, ok: 0, refusals });
    expect(result.check?.status).toBe("failed");
    expect(result.refusals).toEqual(refusals);
  });
});
