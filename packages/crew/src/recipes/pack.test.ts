import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseLocatedYaml, sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import {
  assertNoPackOnlyKeys,
  expandPackPlaceholders,
  jdkForClassMajor,
  jdkHome,
  loadPack,
  loadPackDir,
  PackError,
  packApplies,
  packRecipeDigest,
  RECIPES_DIR,
} from "./pack.js";

async function packDir(
  name: string,
  yml: string,
  files: Record<string, string> = {},
): Promise<string> {
  const base = sunsetPath(["tests", "recipe packs"]);
  await mkdir(base, { recursive: true });
  const dir = join(await mkdtemp(join(base, "pack ")), name);
  await mkdir(join(dir, "gitar"), { recursive: true });
  await writeFile(join(dir, "pack.yml"), yml);
  await writeFile(join(dir, "guide.md"), "# rules\n");
  for (const [file, text] of Object.entries(files)) await writeFile(join(dir, file), text);
  return dir;
}

const GOOD = `name: demo
applies: { build: maven, javaBelow: 17 }
codemod:
  - id: step-one
    jdk: 17
    command: [mvn, "some:goal"]
guide: guide.md
checks:
  classMajor: 61
  forbiddenImports: [java.util.jar.Pack200, "sun.misc.*"]
gitar: gitar/
`;

async function issuesOf(yml: string, name = "demo"): Promise<PackError> {
  const error = await loadPackDir(await packDir(name, yml)).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PackError);
  return error as PackError;
}

describe("pack placeholders", () => {
  it("replaces {packDir} and keeps a path with a space as one argument", () => {
    expect(expandPackPlaceholders(["-Dx={packDir}/rewrite.yml", "b"], "/a b/c")).toEqual([
      "-Dx=/a b/c/rewrite.yml",
      "b",
    ]);
    expect(expandPackPlaceholders(["test"], "/a b")).toEqual(["test"]);
  });

  it("refuses an unknown placeholder and {packDir} in the program", async () => {
    const unknown = await issuesOf(GOOD.replace('"some:goal"', '"some:goal", "-Dx={other}"'));
    expect(unknown.issues.map((i) => i.key)).toContain("codemod.0.command.2");
    const program = await issuesOf(GOOD.replace("[mvn,", "[mvn{packDir},"));
    expect(program.issues.length).toBeGreaterThan(0);
  });
});

/** Steps the java17 recipe leaves out (task 131), and the one it replaces with its own. */
const EXCLUDED_STEPS = [
  "InstanceOfPatternMatch",
  "AddSerialAnnotationToSerialVersionUID",
  "UseTextBlocks",
  "UseTryWithResources",
  "BigDecimalRoundingConstantsToEnums",
  "PrimitiveWrapperClassConstructorToValueOf",
  "PathsGetToPathOf",
  "RedundantUtf8Charset",
  "OptionalNotPresentToIsEmpty",
  "OptionalNotEmptyToIsPresent",
  "OptionalStreamRecipe",
  "UsePredicateNot",
  "ReplaceMathRandomWithThreadLocalRandomRecipe",
  "UpdateGradleWrapper",
  "SetupJavaUpgradeJavaVersion",
  "UpgradeScala_2_12",
  "AddCommonAnnotationsDependencies",
  // The composites that held one of them.
  "org.openrewrite.java.migrate.UpgradeToJava17",
  "org.openrewrite.java.migrate.Java8toJava11",
  "org.openrewrite.java.migrate.UpgradeToJava8",
  "org.openrewrite.java.migrate.UpgradeToJava7",
  "org.openrewrite.java.migrate.UpgradePluginsForJava11",
  "org.openrewrite.java.migrate.UpgradePluginsForJava17",
];

interface RecipeDoc {
  name?: unknown;
  preconditions?: unknown;
  recipeList?: unknown;
}

/** The YAML documents of `recipes/java17/rewrite.yml`, its comments left out. */
async function java17Recipes(): Promise<{ text: string; docs: RecipeDoc[] }> {
  const text = await readFile(join(RECIPES_DIR, "java17", "rewrite.yml"), "utf8");
  const docs: RecipeDoc[] = [];
  for (const part of text.split(/^---$/m)) {
    const parsed = parseLocatedYaml(part);
    expect(parsed.problems).toEqual([]);
    if (parsed.value !== null && parsed.value !== undefined) docs.push(parsed.value as RecipeDoc);
  }
  return { text, docs };
}

/** Name of a recipeList entry: the string itself, or the single key of a step with parameters. */
function stepName(step: unknown): string {
  if (typeof step === "string") return step;
  const keys = Object.keys(step as Record<string, unknown>);
  expect(keys).toHaveLength(1);
  return keys[0] ?? "";
}

describe("recipes/java17/rewrite.yml", () => {
  it("names none of the excluded steps outside its comments", async () => {
    const { text } = await java17Recipes();
    const code = text
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    for (const name of EXCLUDED_STEPS) expect(code, name).not.toContain(name);
  });

  it("declares every sunsetshift recipe it lists, each with the upstream precondition", async () => {
    const { docs } = await java17Recipes();
    const declared = docs.map((d) => String(d.name));
    expect(new Set(declared).size).toBe(declared.length);
    expect(declared).toContain("sunsetshift.Java17");
    const listed = docs.flatMap((d) => (d.recipeList as unknown[]).map(stepName));
    const ours = listed.filter((n) => n.startsWith("sunsetshift."));
    expect(ours.length).toBeGreaterThan(0);
    for (const name of ours) expect(declared, name).toContain(name);
    // Every declared recipe but the root is used, and each keeps the composite's precondition.
    for (const name of declared.filter((n) => n !== "sunsetshift.Java17"))
      expect(ours, name).toContain(name);
    for (const doc of docs) expect(doc.preconditions).toEqual(["org.openrewrite.Singleton"]);
  });

  it("keeps the steps Java 17 needs and gives the annotation library scope compile", async () => {
    const { docs } = await java17Recipes();
    const listed = docs.flatMap((d) => (d.recipeList as unknown[]).map(stepName));
    for (const name of [
      "org.openrewrite.java.migrate.javax.AddJaxbDependenciesWithRuntime",
      "org.openrewrite.java.migrate.javax.AddJaxwsDependencies",
      "org.openrewrite.java.migrate.javax.AddInjectDependencies",
      "org.openrewrite.java.migrate.lombok.UpdateLombokToJava11",
      "org.openrewrite.java.migrate.UpgradeBuildToJava17",
      "org.openrewrite.java.migrate.UpgradeToJava6",
    ])
      expect(listed, name).toContain(name);
    const annotations = docs.find((d) => d.name === "sunsetshift.AddCommonAnnotations");
    const steps = (annotations?.recipeList ?? []) as Record<string, Record<string, unknown>>[];
    const add = steps.find(
      (s) => stepName(s) === "org.openrewrite.java.dependencies.AddDependency",
    );
    expect(add?.["org.openrewrite.java.dependencies.AddDependency"]).toMatchObject({
      groupId: "jakarta.annotation",
      artifactId: "jakarta.annotation-api",
      scope: "compile",
    });
    expect(JSON.stringify(docs)).not.toContain('"provided"');
  });
});

describe("loadPack", () => {
  it("loads the java17 pack", async () => {
    const pack = await loadPack("java17");
    expect(pack.name).toBe("java17");
    expect(pack.applies).toEqual({ build: "maven", javaBelow: 17 });
    expect(pack.checks.classMajor).toBe(61);
    expect(pack.codemod).toHaveLength(1);
    const step = pack.codemod[0];
    // JDK 8: the plugin compiles the project first, and javax.xml.bind does not exist on JDK 17.
    expect(step?.jdk).toBe(8);
    expect(step?.command).toEqual([
      "mvn",
      "org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run",
      "-Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-migrate-java:3.42.1",
      "-Drewrite.configLocation={packDir}/rewrite.yml",
      "-Drewrite.activeRecipes=sunsetshift.Java17",
      "-Drewrite.failOnInvalidActiveRecipes=true",
    ]);
    // One argument names the config file, inside the pack's own folder.
    const config = step?.command.filter((a) => a.startsWith("-Drewrite.configLocation=")) ?? [];
    expect(config).toEqual(["-Drewrite.configLocation={packDir}/rewrite.yml"]);
    const expanded = expandPackPlaceholders(step?.command.slice(1) ?? [], pack.dir);
    expect(expanded.filter((a) => a.startsWith("-Drewrite.configLocation="))).toEqual([
      `-Drewrite.configLocation=${join(RECIPES_DIR, "java17")}/rewrite.yml`,
    ]);
    expect(expanded.join("\n")).not.toContain("{packDir}");
    for (const topic of [
      "JAXB",
      "JAX-WS",
      "activation",
      "--add-opens",
      "Surefire",
      "Mockito",
      "Lombok",
      "JaCoCo",
      "SecurityManager",
      "CLDR",
    ])
      expect(pack.guide.text).toContain(topic);
    expect(pack.gitar).toBe(join(RECIPES_DIR, "java17", "gitar/"));
  });

  it("loads a valid pack and accepts a jdk given as text", async () => {
    const pack = await loadPackDir(await packDir("demo", GOOD.replace("jdk: 17", 'jdk: "8"')));
    expect(pack.codemod[0]?.jdk).toBe(8);
    expect(pack.checks.forbiddenImports).toEqual(["java.util.jar.Pack200", "sun.misc.*"]);
  });

  it("gitar is optional", async () => {
    const pack = await loadPackDir(await packDir("demo", GOOD.replace("gitar: gitar/\n", "")));
    expect(pack.gitar).toBeUndefined();
  });

  it("rejects an unknown key with its key and line", async () => {
    const error = await issuesOf(GOOD.replace("guide: guide.md", "guide: guide.md\nguid: x.md"));
    expect(error.issues).toEqual([expect.objectContaining({ key: "guid", line: 8 })]);
    expect(error.message).toContain("line 8: guid: unknown key");
  });

  it("rejects a nested unknown key", async () => {
    const error = await issuesOf(GOOD.replace("    jdk: 17", "    jdk: 17\n    shell: true"));
    expect(error.issues).toEqual([expect.objectContaining({ key: "codemod.0.shell", line: 6 })]);
  });

  it("rejects a command given as a string", async () => {
    const error = await issuesOf(
      GOOD.replace('command: [mvn, "some:goal"]', 'command: "mvn some:goal"'),
    );
    expect(error.issues).toEqual([expect.objectContaining({ key: "codemod.0.command", line: 6 })]);
  });

  it("rejects an unknown program, a wrong jdk and a duplicate id", async () => {
    const yml = GOOD.replace(
      '    command: [mvn, "some:goal"]',
      '    command: [bash, "-c", "x"]\n  - id: step-one\n    jdk: 11\n    command: [mvn]',
    );
    const error = await issuesOf(yml);
    expect(error.issues.map((i) => [i.key, i.line])).toEqual([
      ["codemod.0.command.0", 6],
      ["codemod.1.id", 7],
      ["codemod.1.jdk", 8],
    ]);
  });

  it("names missing keys and bad values", async () => {
    const yml = `name: Demo
applies: { build: gradle, javaBelow: 7, extra: 1 }
codemod: []
guide: ../outside.md
checks: { classMajor: 99, forbiddenImports: ["a..b", 3] }
gitar: missing/
`;
    const error = await issuesOf(yml);
    expect(error.issues.map((i) => `${i.key}@${i.line}`)).toEqual([
      "name@1",
      "applies.extra@2",
      "applies.build@2",
      "applies.javaBelow@2",
      "codemod@3",
      "guide@4",
      "checks.classMajor@5",
      "checks.forbiddenImports.0@5",
      "checks.forbiddenImports.1@5",
      "gitar@6",
    ]);
  });

  it("requires the top-level keys", async () => {
    const error = await issuesOf("name: demo\n");
    expect(error.issues.map((i) => i.key)).toEqual(["applies", "codemod", "guide", "checks"]);
  });

  it("rejects mistyped sections", async () => {
    const error = await issuesOf(
      "name: demo\napplies: [1]\ncodemod: [plain]\nguide: guide.md\nchecks: 3\n",
    );
    expect(error.issues.map((i) => i.key)).toEqual(["applies", "codemod.0", "checks"]);
    const other = await issuesOf(
      `${GOOD.replace('forbiddenImports: [java.util.jar.Pack200, "sun.misc.*"]', "forbiddenImports: none")}`.replace(
        "id: step-one",
        'id: "bad id"',
      ),
    );
    expect(other.issues.map((i) => i.key)).toEqual(["codemod.0.id", "checks.forbiddenImports"]);
  });

  it("rejects a file that is not a mapping, a name that differs from the directory and an empty guide", async () => {
    expect((await issuesOf("- a\n")).issues[0]).toMatchObject({ key: "(file)", line: 1 });
    expect((await issuesOf(GOOD, "other")).issues[0]).toMatchObject({ key: "name", line: 1 });
    const dir = await packDir("demo", GOOD, { "guide.md": "  \n" });
    await expect(loadPackDir(dir)).rejects.toThrow("guide: the guide file is empty");
    const noGuide = await packDir("demo", GOOD.replace("guide.md", "nothere.md"));
    await expect(loadPackDir(noGuide)).rejects.toThrow("cannot read nothere.md");
  });

  it("reports YAML syntax errors and duplicate keys with their line", async () => {
    const error = await issuesOf("name: demo\nname: again\n");
    expect(error.issues[0]).toMatchObject({ key: "(syntax)", line: 2 });
    const broken = await issuesOf("name: demo\napplies: { build: maven\n");
    expect(broken.issues[0]?.key).toBe("(syntax)");
  });

  it("refuses a bad pack name", async () => {
    await expect(loadPack("../etc")).rejects.toThrow("is not valid");
  });

  it("copies of the java17 pack stay valid", async () => {
    const base = sunsetPath(["tests", "recipe packs"]);
    await mkdir(base, { recursive: true });
    const root = await mkdtemp(join(base, "copy "));
    await cp(join(RECIPES_DIR, "java17"), join(root, "java17"), { recursive: true });
    const pack = await loadPack("java17", root);
    expect(pack.guide.text).toBe(await readFile(join(RECIPES_DIR, "java17", "guide.md"), "utf8"));
  });
});

describe("prime-maven.sh", () => {
  it("primes the same plugin, recipe artifact and recipe as the java17 pack", async () => {
    const pack = await loadPack("java17");
    const script = await readFile(join(RECIPES_DIR, "..", "scripts", "prime-maven.sh"), "utf8");
    // In the script the pack's folder is "$root/recipes/java17", quoted for the space it may hold.
    for (const arg of pack.codemod[0]?.command.slice(1) ?? [])
      expect(script).toContain(
        arg.includes("{packDir}")
          ? `  "${expandPackPlaceholders([arg], "$root/recipes/java17")[0]}"\n`
          : `  ${arg}\n`,
      );
    expect(script).toContain("packages/crew/fixtures/java8-jaxb");
    expect(script).toContain("packages/crew/fixtures/java8-annotations");
    // The recipe runs on JDK 8, as the pack says, and never on JDK 17.
    expect(script).toMatch(/retry_mvn "\$JAVA8_HOME" "\$\{?rewrite\[@\]/);
    expect(script).not.toMatch(/retry_mvn "\$JAVA17_HOME" "\$\{?rewrite\[@\]/);
    expect(script).toContain("maven-dependency-plugin:3.8.1");
    expect(script).toContain(":go-offline");
  });

  it("runs the junit5 pack's command on JDK 17 on its fixture", async () => {
    const pack = await loadPack("junit5");
    const script = await readFile(join(RECIPES_DIR, "..", "scripts", "prime-maven.sh"), "utf8");
    for (const arg of pack.codemod[0]?.command.slice(1) ?? [])
      expect(script).toContain(`  ${arg}\n`);
    expect(script).toContain("packages/crew/fixtures/junit4");
    expect(script).toContain(`retry_mvn "$JAVA17_HOME" "$\{junit5_rewrite[@]}"`);
  });
});

describe("challengeMode", () => {
  it("the junit5 pack turns on test-migration mode", async () => {
    const pack = await loadPack("junit5");
    expect(pack.challengeMode).toBe("test-migration");
    expect(pack.codemod).toEqual([
      {
        id: "junit4-to-junit5",
        jdk: 17,
        command: [
          "mvn",
          "org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run",
          "-Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-testing-frameworks:3.44.0",
          "-Drewrite.activeRecipes=org.openrewrite.java.testing.junit5.JUnit4to5Migration",
        ],
      },
    ]);
    expect((await loadPack("java17")).challengeMode).toBeUndefined();
  });

  it("refuses the field in any other pack, with key and line", async () => {
    const error = await issuesOf(`${GOOD}challengeMode: test-migration\n`);
    expect(error.issues).toEqual([
      expect.objectContaining({
        key: "challengeMode",
        line: 12,
        message: expect.stringContaining("only in recipes/junit5/pack.yml"),
      }),
    ]);
    // A copy named junit5 outside recipes/ is not the junit5 pack either.
    const copy = await issuesOf(
      `${GOOD.replace("name: demo", "name: junit5")}challengeMode: test-migration\n`,
      "junit5",
    );
    expect(copy.issues.map((i) => i.key)).toEqual(["challengeMode"]);
    const bad = await issuesOf(`${GOOD}challengeMode: anything\n`);
    expect(bad.issues[0]?.message).toContain("must be one of test-migration");
  });

  it("refuses it in .sunset.yml and in its overrides", () => {
    expect(() =>
      assertNoPackOnlyKeys(".sunset.yml", "budget: 3\nchallengeMode: test-migration\n"),
    ).toThrow("line 2: challengeMode: is set only by recipes/junit5/pack.yml");
    const nested =
      "modules:\n  - path: core\n    overrides:\n      challengeMode: test-migration\n";
    const error = (() => {
      try {
        assertNoPackOnlyKeys(".sunset.yml", nested);
        return undefined;
      } catch (e) {
        return e as PackError;
      }
    })();
    expect(error?.issues).toEqual([
      expect.objectContaining({ key: "modules.0.overrides.challengeMode", line: 4 }),
    ]);
    expect(() => assertNoPackOnlyKeys(".sunset.yml", "budget: 3\n")).not.toThrow();
    expect(() => assertNoPackOnlyKeys(".sunset.yml", "a: [\n")).toThrow(PackError);
  });
});

describe("helpers", () => {
  it("packApplies compares build and level", async () => {
    const pack = await loadPack("java17");
    expect(packApplies(pack, { build: "maven", javaLevel: 8 })).toBe(true);
    expect(packApplies(pack, { build: "maven", javaLevel: 17 })).toBe(false);
    expect(packApplies(pack, { build: "maven", javaLevel: null })).toBe(false);
    expect(packApplies(pack, { build: "gradle", javaLevel: 8 })).toBe(false);
  });

  it("jdkHome names the variable, never a value", () => {
    expect(jdkHome(17, { JAVA17_HOME: "/jdk17" })).toBe("/jdk17");
    expect(() => jdkHome(8, { JAVA8_HOME: " " })).toThrow("JAVA8_HOME is not set");
    expect(jdkHome(21, { JAVA21_HOME: "/jdk21" })).toBe("/jdk21");
    expect(() => jdkHome(21, { JAVA17_HOME: "/jdk17" })).toThrow("JAVA21_HOME is not set");
  });

  it("jdkForClassMajor", () => {
    expect(jdkForClassMajor(61)).toBe(17);
    expect(jdkForClassMajor(52)).toBe(8);
    expect(jdkForClassMajor(65)).toBe(21);
    expect(() => jdkForClassMajor(66)).toThrow("no JDK known for class version 66");
  });
});
