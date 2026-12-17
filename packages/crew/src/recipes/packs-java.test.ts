import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { findForbiddenImports } from "../agents/codemod.js";
import { loadPack, loadPackDir, PackError, packApplies, packRefusal, RECIPES_DIR } from "./pack.js";

async function packDir(yml: string): Promise<string> {
  const base = sunsetPath(["tests", "recipe packs"]);
  await mkdir(base, { recursive: true });
  const dir = join(await mkdtemp(join(base, "pack ")), "demo");
  await mkdir(join(dir, "gitar"), { recursive: true });
  await writeFile(join(dir, "pack.yml"), yml);
  await writeFile(join(dir, "guide.md"), "# rules\n");
  return dir;
}

const BASE = `name: demo
applies: { build: maven, javaBelow: 21 }
codemod:
  - id: step
    jdk: 17
    command: [mvn, "x:y"]
guide: guide.md
checks:
  classMajor: 65
  forbiddenImports: []
`;

async function issuesOf(yml: string): Promise<PackError> {
  const error = await loadPackDir(await packDir(yml)).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PackError);
  return error as PackError;
}

describe("java21 pack", () => {
  it("runs the recipe on JDK 17 and builds for class version 65", async () => {
    const pack = await loadPack("java21");
    expect(pack.applies).toEqual({ build: "maven", javaAtLeast: 17, javaBelow: 21 });
    expect(pack.requires).toEqual([]);
    expect(pack.checks.classMajor).toBe(65);
    expect(pack.codemod[0]?.jdk).toBe(17);
    expect(pack.codemod[0]?.command).toEqual([
      "mvn",
      "org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run",
      "-Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-migrate-java:3.42.1",
      "-Drewrite.activeRecipes=org.openrewrite.java.migrate.UpgradeToJava21",
    ]);
    for (const topic of ["Sequenced", "Thread.stop", "finalize", "dynamically", "Mockito"])
      expect(pack.guide.text).toContain(topic);
    expect(pack.gitar).toBe(join(RECIPES_DIR, "java21", "gitar/"));
  });

  it("applies from Java 17 up to, not including, 21", async () => {
    const pack = await loadPack("java21");
    expect(packApplies(pack, { build: "maven", javaLevel: 17 })).toBe(true);
    expect(packApplies(pack, { build: "maven", javaLevel: 21 })).toBe(false);
    expect(packApplies(pack, { build: "maven", javaLevel: 11 })).toBe(false);
    expect(packRefusal(pack, { build: "maven", javaLevel: 11, merged: [] })).toContain(
      "needs Java 17 already",
    );
    expect(packRefusal(pack, { build: "maven", javaLevel: 21, merged: [] })).toContain(
      "applies below Java 21",
    );
  });
});

describe("spring-boot-3 pack", () => {
  it("runs the Boot 3.5 recipe on JDK 17 and requires java17", async () => {
    const pack = await loadPack("spring-boot-3");
    expect(pack.applies).toEqual({ build: "maven", javaAtLeast: 17 });
    expect(pack.requires).toEqual(["java17"]);
    expect(pack.checks.classMajor).toBe(61);
    expect(pack.codemod[0]?.jdk).toBe(17);
    expect(pack.codemod[0]?.command).toEqual([
      "mvn",
      "org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run",
      "-Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-spring:6.37.1",
      "-Drewrite.activeRecipes=org.openrewrite.java.spring.boot3.UpgradeSpringBoot_3_5",
    ]);
    for (const topic of ["jakarta", "WebSecurityConfigurerAdapter", "Trailing slash", "javax.sql"])
      expect(pack.guide.text).toContain(topic);
  });

  it("refuses a module below Java 17 and one where java17 has not merged", async () => {
    const pack = await loadPack("spring-boot-3");
    const ok = { build: "maven", javaLevel: 17, merged: ["java17"] };
    expect(packRefusal(pack, ok)).toBeUndefined();
    expect(packRefusal(pack, { ...ok, javaLevel: 11 })).toBe(
      "pack spring-boot-3 needs Java 17 already, the module is at Java 11",
    );
    expect(packRefusal(pack, { ...ok, merged: [] })).toBe(
      "pack spring-boot-3 needs java17 to have merged for the module first",
    );
    expect(packRefusal(pack, { ...ok, merged: ["java21"] })).toContain("java17");
    expect(packRefusal(pack, { ...ok, javaLevel: null })).toContain("cannot tell");
    expect(packRefusal(pack, { ...ok, build: "gradle" })).toContain("needs a maven build");
    expect(packApplies(pack, { build: "maven", javaLevel: 21 })).toBe(true);
  });

  it("never forbids a package of the JDK", async () => {
    const pack = await loadPack("spring-boot-3");
    const jdk = [
      "javax.sql",
      "javax.crypto",
      "javax.net",
      "javax.security.auth",
      "javax.naming",
      "javax.xml.parsers",
      "javax.management",
    ];
    for (const forbidden of pack.checks.forbiddenImports)
      for (const name of jdk) {
        expect(forbidden === name || forbidden.startsWith(`${name}.`)).toBe(false);
        expect(name.startsWith(`${forbidden}.`)).toBe(false);
      }
    for (const must of [
      "javax.servlet",
      "javax.persistence",
      "javax.validation",
      "javax.annotation.PostConstruct",
      "javax.annotation.PreDestroy",
    ])
      expect(pack.checks.forbiddenImports).toContain(must);
  });

  it("flags jakarta candidates in a source tree and leaves the JDK's javax alone", async () => {
    const pack = await loadPack("spring-boot-3");
    const base = sunsetPath(["tests", "recipe packs"]);
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "imports "));
    await writeFile(
      join(dir, "A.java"),
      [
        "import javax.sql.DataSource;",
        "import javax.crypto.Mac;",
        "import javax.servlet.Filter;",
        "import static javax.persistence.Persistence.createEntityManagerFactory;",
        "import javax.annotation.PostConstruct;",
        "import javax.annotation.processing.Generated;",
        "import jakarta.servlet.Filter;",
        "",
      ].join("\n"),
    );
    const found = await findForbiddenImports(dir, pack.checks.forbiddenImports);
    expect(found.map((f) => `${f.line}:${f.import}`)).toEqual([
      "3:javax.servlet.Filter",
      "4:javax.persistence.Persistence.createEntityManagerFactory",
      "5:javax.annotation.PostConstruct",
    ]);
  });
});

describe("pack.yml requires and applies", () => {
  it("reads requires and javaAtLeast", async () => {
    const pack = await loadPackDir(
      await packDir(
        BASE.replace("javaBelow: 21", "javaAtLeast: 17").replace(
          "codemod:",
          "requires: [java17, other]\ncodemod:",
        ),
      ),
    );
    expect(pack.requires).toEqual(["java17", "other"]);
    expect(pack.applies).toEqual({ build: "maven", javaAtLeast: 17 });
  });

  it("names the key and line of a bad requires", async () => {
    const error = await issuesOf(
      BASE.replace("codemod:", 'requires: [demo, "Bad Name", java17, java17, 3]\ncodemod:'),
    );
    expect(error.issues.map((i) => `${i.key}@${i.line}`)).toEqual([
      "requires.0@3",
      "requires.1@3",
      "requires.3@3",
      "requires.4@3",
    ]);
    const notList = await issuesOf(BASE.replace("codemod:", "requires: java17\ncodemod:"));
    expect(notList.issues).toEqual([expect.objectContaining({ key: "requires", line: 3 })]);
  });

  it("needs a Java level and checks both bounds", async () => {
    const none = await issuesOf(
      BASE.replace("{ build: maven, javaBelow: 21 }", "{ build: maven }"),
    );
    expect(none.issues).toEqual([
      expect.objectContaining({ key: "applies", message: "needs javaBelow or javaAtLeast" }),
    ]);
    const bad = await issuesOf(BASE.replace("javaBelow: 21", "javaBelow: 21, javaAtLeast: 5"));
    expect(bad.issues).toEqual([expect.objectContaining({ key: "applies.javaAtLeast", line: 2 })]);
  });

  it("accepts jdk 21 and class version 65 only as known values", async () => {
    const pack = await loadPackDir(await packDir(BASE.replace("jdk: 17", "jdk: 21")));
    expect(pack.codemod[0]?.jdk).toBe(21);
    const error = await issuesOf(BASE.replace("jdk: 17", "jdk: 11"));
    expect(error.issues[0]?.message).toBe("must be 8, 17 or 21");
  });
});

describe("prime-maven.sh", () => {
  it("primes both new fixtures with the commands of the packs", async () => {
    const script = await readFile(join(RECIPES_DIR, "..", "scripts", "prime-maven.sh"), "utf8");
    expect(script).toContain("JAVA21_HOME:?JAVA21_HOME is not set");
    for (const name of ["java21", "spring-boot-3"]) {
      const pack = await loadPack(name);
      for (const arg of pack.codemod[0]?.command.slice(1) ?? [])
        expect(script).toContain(`  ${arg}\n`);
    }
    expect(script).toContain("packages/crew/fixtures/java17-seq");
    expect(script).toContain("packages/crew/fixtures/boot27");
  });
});
