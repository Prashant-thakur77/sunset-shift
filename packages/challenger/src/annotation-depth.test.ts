import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  annotationDepth,
  buildInventory,
  inventoryJava,
  MAX_ANNOTATION_DEPTH,
  sha256,
} from "./inventory.js";

const depthOf = (s: string): number => annotationDepth(s).depth;

/** Seven annotations deep inside an array, the shape of the springdoc test. */
const deepOperation =
  "@RouterOperation(operation = @Operation(responses = @ApiResponse(content = @Content(array = @ArraySchema(schema = @Schema(implementation = String.class))))))";
const deepSource = `package p;
class DeepTest {
  @RouterOperations({ ${Array.from({ length: 12 }, () => deepOperation).join(",\n    ")} })
  @Test void t() { assertEquals(1, 1); }
}
`;

describe("annotationDepth", () => {
  it("counts plain nesting", () => {
    expect(depthOf("@A class X {}")).toBe(0);
    expect(depthOf("@A() class X {}")).toBe(1);
    expect(depthOf("@A(x = @B(y = @C(1)))")).toBe(3);
    expect(depthOf("@A(f(g(1))) @B(2)")).toBe(1);
  });

  it("counts arrays of annotations by their deepest member", () => {
    expect(depthOf("@A({ @B(1), @B(@C(2)), @B(3) })")).toBe(3);
  });

  it("ignores comments, strings, characters and text blocks", () => {
    expect(depthOf("// @A(@B(@C(\n@D(@E(1))")).toBe(2);
    expect(depthOf("/* @A(@B(\n@C( */ @X(1)")).toBe(1);
    expect(depthOf('String s = "@A(@B(@C(" + "\\" @D("; @X(1)')).toBe(1);
    expect(depthOf("char c = '@'; char d = '\\''; @X(1)")).toBe(1);
    expect(depthOf('String s = """\n @A(@B(@C(\n \\""" @D(\n"""; @X(1)')).toBe(1);
  });

  it("does not count @interface, and reads qualified names", () => {
    expect(depthOf("@interface Foo { }")).toBe(0);
    expect(depthOf("@interface Foo() { }")).toBe(0);
    expect(depthOf("@org.junit.Test(a = @a.b.C(1))")).toBe(2);
    expect(depthOf("@ a . B (x = @C(1))")).toBe(2);
  });

  it("reports the line where the limit was passed", () => {
    const r = annotationDepth("class X {\n@A(\n@B(\n@C(\n@D(\n@E(1)))))\n}");
    expect(r).toEqual({ depth: 5, overLine: 6 });
    expect(annotationDepth("@A(1)").overLine).toBe(0);
  });

  it("counts the newline after an unterminated literal", () => {
    const r = annotationDepth('class X {\nString s = "abc;\n\n@A(\n@B(\n@C(\n@D(\n@E(1)))))\n}');
    expect(r).toEqual({ depth: 5, overLine: 8 });
    const c = annotationDepth("class X {\nchar c = 'a;\n@A(\n@B(1))\n}", 1);
    expect(c).toEqual({ depth: 2, overLine: 4 });
  });

  it("counts the newline after a backslash at the end of a line", () => {
    const r = annotationDepth('class X {\nString s = "abc\\\n\n@A(\n@B(\n@C(\n@D(\n@E(1)))))\n}');
    expect(r).toEqual({ depth: 5, overLine: 8 });
  });

  it("handles unterminated constructs", () => {
    expect(depthOf("@A(@B(")).toBe(2);
    expect(depthOf("/* @A(")).toBe(0);
    expect(depthOf('"""\n @A(')).toBe(0);
    expect(depthOf("@")).toBe(0);
    expect(depthOf('"abc')).toBe(0);
  });
});

describe("annotation depth in the inventory", () => {
  const roots: string[] = [];
  afterAll(async () => {
    for (const r of roots) await rm(r, { recursive: true, force: true });
  });

  async function moduleWith(files: Record<string, string>): Promise<string> {
    const base = join(process.env.SUNSET_HOME ?? join(homedir(), ".cache", "sunset-shift"), "tmp");
    await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, "depth-"));
    roots.push(dir);
    const tests = join(dir, "src", "test", "java", "p");
    await mkdir(tests, { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(join(tests, name), text);
    return dir;
  }

  it("parses a file at depth 4", () => {
    const four = `class T { @A(a = @B(b = @C(c = @D(1)))) @Test void t() { assertEquals(1, 1); } }`;
    expect(depthOf(four)).toBe(MAX_ANNOTATION_DEPTH);
    expect(inventoryJava("T.java", four).map((m) => m.name)).toEqual(["t"]);
  });

  it("skips a depth 7 file quickly, keeping its sha256", async () => {
    expect(depthOf(deepSource)).toBe(7);
    const dir = await moduleWith({ "DeepTest.java": deepSource });
    const started = Date.now();
    const inventory = await buildInventory(dir);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(inventory.methods).toEqual([]);
    expect(inventory.files).toEqual([
      { path: "src/test/java/p/DeepTest.java", sha256: sha256(deepSource) },
    ]);
    expect(inventory.errors).toEqual([
      {
        file: "src/test/java/p/DeepTest.java",
        line: 3,
        message: "not parsed: annotations nested 7 deep, over the limit of 4",
        skipped: "annotation_depth",
      },
    ]);
  });

  it("builds a folder with both kinds of file", async () => {
    const ok =
      "class OkTest { @A(a = @B(b = @C(c = @D(1)))) @Test void ok() { assertEquals(1, 1); } }";
    const dir = await moduleWith({ "DeepTest.java": deepSource, "OkTest.java": ok });
    const inventory = await buildInventory(dir);
    expect(inventory.files.map((f) => f.path)).toEqual([
      "src/test/java/p/DeepTest.java",
      "src/test/java/p/OkTest.java",
    ]);
    expect(inventory.methods.map((m) => m.name)).toEqual(["ok"]);
    expect(inventory.errors.map((e) => e.file)).toEqual(["src/test/java/p/DeepTest.java"]);
  });
});
