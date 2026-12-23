/**
 * End to end on real JDKs: needs JAVA8_HOME, JAVA17_HOME, `mvn` and a Maven repository primed by
 * `scripts/prime-maven.sh` (OpenRewrite plugin, rewrite-migrate-java and what the fixtures need).
 * Maven runs offline. Fixture paths contain spaces.
 */
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { captureManifest, type Manifest, runMaven } from "@sunset-shift/challenger";
import { type CrewEvent, sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { loadPack, type RecipePack } from "../recipes/pack.js";
import { type CodemodContext, codemod } from "./codemod.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHALLENGER_FIXTURE = join(HERE, "..", "..", "..", "challenger", "fixtures", "java8-module");
const JAXB_FIXTURE = join(HERE, "..", "..", "fixtures", "java8-jaxb");
const ANNOTATIONS_FIXTURE = join(HERE, "..", "..", "fixtures", "java8-annotations");
const DEPENDENCY_PLUGIN = "org.apache.maven.plugins:maven-dependency-plugin:3.8.1";

/** Code the style recipes of UpgradeToJava17 would rewrite and the java17 pack leaves alone. */
const STYLE_SAMPLE_PATH = "src/main/java/com/example/calc/StyleSample.java";
const STYLE_SAMPLE = `package com.example.calc;

import java.nio.file.Path;
import java.nio.file.Paths;

public class StyleSample {
  public int length(Object o) {
    if (o instanceof String) {
      String s = (String) o;
      return s.length();
    }
    return -1;
  }

  public String text() {
    return "first line\\n"
        + "second line\\n"
        + "third line\\n";
  }

  public Path path() {
    return Paths.get("a", "b");
  }
}
`;
const maven = { localRepo: sunsetPath(["m2"]), offline: true, timeoutMs: 600_000 };

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function copy(fixture: string, prefix: string): Promise<string> {
  const base = sunsetPath(["worktrees", "tests", "codemod java"]);
  await mkdir(base, { recursive: true });
  const dir = join(await mkdtemp(join(base, `${prefix} `)), "java8 module");
  await cp(fixture, dir, { recursive: true });
  return dir;
}

function context(events: CrewEvent[]): CodemodContext {
  return { epoch: "java-test", emit: (e) => events.push(e), maxEnvironmentRetries: 2, ...maven };
}

async function runTwice(dir: string, pack: RecipePack, manifest: Manifest) {
  const events: CrewEvent[] = [];
  // The copy has no commit: the codemod makes its repository and measures from a snapshot.
  const input = {
    repo: "fixtures",
    module: "m",
    modulePath: ".",
    dir,
    baseCommit: "0".repeat(40),
    pack,
    manifest,
  };
  const first = await codemod(input, context(events));
  const second = await codemod(input, context(events));
  return { first, second, events };
}

describe("java17 codemod on JDK 8, build on JDK 17", () => {
  it("brings the 008 fixture to class version 61 with no model call", async () => {
    const pack = await loadPack("java17");
    const dir = await copy(CHALLENGER_FIXTURE, "java8-module");
    const manifest = await captureManifest(dir, {
      ...maven,
      emit: () => undefined,
      javaHome: env("JAVA8_HOME"),
      targetClassVersion: 61,
    });
    const { first, second, events } = await runTwice(dir, pack, manifest);
    expect(first.state, JSON.stringify(first)).toBe("codemod-only");
    expect(first.changedFiles).toEqual(["pom.xml"]);
    expect(first.classMajors).toEqual([61]);
    expect(first.restoredTestFiles).toEqual([]);
    expect(await readFile(join(dir, "pom.xml"), "utf8")).not.toContain("rewrite-maven-plugin");
    expect(second.changedFiles).toEqual([]);
    expect(second.state).toBe("codemod-only");
    expect(events.filter((e) => e.kind === "module_codemod_only")).toHaveLength(2);
  });

  it("leaves pattern matching, text blocks and Path.of to the project", async () => {
    const pack = await loadPack("java17");
    const dir = await copy(CHALLENGER_FIXTURE, "java8-module style");
    await writeFile(join(dir, STYLE_SAMPLE_PATH), STYLE_SAMPLE);
    const manifest = await captureManifest(dir, {
      ...maven,
      emit: () => undefined,
      javaHome: env("JAVA8_HOME"),
      targetClassVersion: 61,
    });
    const events: CrewEvent[] = [];
    const input = {
      repo: "fixtures",
      module: "m",
      modulePath: ".",
      dir,
      baseCommit: "0".repeat(40),
      pack,
      manifest,
    };
    const result = await codemod(input, context(events));
    expect(result.state, JSON.stringify(result)).toBe("codemod-only");
    expect(result.classMajors).toEqual([61]);
    // Only the build moves to Java 17; the class comes back byte for byte.
    expect(result.changedFiles).toEqual(["pom.xml"]);
    expect(await readFile(join(dir, STYLE_SAMPLE_PATH), "utf8")).toBe(STYLE_SAMPLE);
  });

  it("adds the annotation library with scope compile, on the runtime class path", async () => {
    const pack = await loadPack("java17");
    const dir = await copy(ANNOTATIONS_FIXTURE, "java8-annotations");
    const manifest = await captureManifest(dir, {
      ...maven,
      emit: () => undefined,
      javaHome: env("JAVA8_HOME"),
      targetClassVersion: 61,
    });
    const events: CrewEvent[] = [];
    const input = {
      repo: "fixtures",
      module: "m",
      modulePath: ".",
      dir,
      baseCommit: "0".repeat(40),
      pack,
      manifest,
    };
    const result = await codemod(input, context(events));
    // Without the library the module does not even compile on JDK 17.
    expect(result.state, JSON.stringify(result)).toBe("codemod-only");
    expect(result.changedFiles).toEqual(["pom.xml"]);
    const pom = await readFile(join(dir, "pom.xml"), "utf8");
    expect(pom).toContain("<artifactId>jakarta.annotation-api</artifactId>");
    expect(pom).not.toContain("<scope>provided</scope>");

    const tree = join(dir, "target", "runtime tree.txt");
    const run = await runMaven({
      ...maven,
      cwd: dir,
      args: [`${DEPENDENCY_PLUGIN}:tree`, "-Dscope=runtime", `-DoutputFile=${tree}`],
      javaHome: env("JAVA17_HOME"),
    });
    expect(run.exitCode, run.outputTail).toBe(0);
    expect(await readFile(tree, "utf8")).toMatch(
      /jakarta\.annotation:jakarta\.annotation-api:jar:1\.3\.\d+:compile/,
    );
  });

  it("leaves a residue for the JAXB and reflection fixture", async () => {
    const pack = await loadPack("java17");
    const dir = await copy(JAXB_FIXTURE, "java8-jaxb");
    const green = await runMaven({
      ...maven,
      cwd: dir,
      args: ["test"],
      javaHome: env("JAVA8_HOME"),
    });
    expect(green.exitCode, green.outputTail).toBe(0);
    expect(Object.values(green.results).reduce((n, o) => n + o.passed, 0)).toBe(3);

    // The residue never reaches the Challenger, so the manifest is not read.
    const { first, second } = await runTwice(dir, pack, {} as unknown as Manifest);
    expect(first.state, JSON.stringify(first)).toBe("migrator");
    // The codemod adds the JAXB API and runtime by itself: the marshalling test passes.
    const xmlPoms =
      (await readFile(join(dir, "pom.xml"), "utf8")) +
      (await readFile(join(dir, "xml", "pom.xml"), "utf8"));
    expect(first.changedFiles).toEqual(["pom.xml", "xml/pom.xml"]);
    expect(xmlPoms).toContain("jakarta.xml.bind-api");
    expect(xmlPoms).toContain("<version>2.3.3</version>");
    expect(xmlPoms).toContain("jaxb-runtime");
    expect(xmlPoms).toContain("<version>2.3.9</version>");
    expect(first.residue.failingTests.map((t) => t.id)).toEqual([
      "com.example.xml.CharsTest#readsTheBackingArray",
    ]);
    expect(first.residue.failingTests[0]?.message.text).toContain("InaccessibleObjectException");
    const packer = "archive/src/main/java/com/example/archive/Packer.java";
    expect(first.residue.compileErrors.length).toBeGreaterThan(0);
    for (const error of first.residue.compileErrors) {
      expect(error.file).toBe(packer);
      expect(error.line).toBeGreaterThan(0);
    }
    expect(first.residue.forbiddenImports).toEqual([
      { file: packer, line: 9, import: "java.util.jar.Pack200" },
    ]);
    expect(second.changedFiles).toEqual([]);
  });
});
