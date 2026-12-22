import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "@sunset-shift/core/test-support";
import { runGit } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import { keepLineEndings, latin1Git, restoreLineEndings } from "./line-endings.js";

const b = (text: string): Buffer => Buffer.from(text, "latin1");
const keep = (base: string, changed: string): string =>
  keepLineEndings(b(base), b(changed)).toString("latin1");

describe("keepLineEndings", () => {
  it("turns every CRLF into LF when the base has only LF", () => {
    expect(keep("a\nb\nc\n", "a\r\nx\nb\r\nc\r\n")).toBe("a\nx\nb\nc\n");
  });

  it("turns every lone LF into CRLF when the base has only CRLF", () => {
    expect(keep("a\r\nb\r\n", "a\nx\r\nb\n")).toBe("a\r\nx\r\nb\r\n");
  });

  it("gives a line of a mixed base its own ending, others the majority, LF on a tie", () => {
    // Base: "a" LF, "b" CRLF, "c" CRLF, "d" both: CRLF is the majority.
    const base = "a\nb\r\nc\r\nd\nd\r\n";
    expect(keep(base, "a\r\nb\nc\nd\nnew\n")).toBe("a\nb\r\nc\r\nd\r\nnew\r\n");
    // A tie: one LF line, one CRLF line.
    expect(keep("a\nb\r\n", "new\r\nb\n")).toBe("new\nb\r\n");
  });

  it("works on bytes and keeps a Latin-1 text and a lone CR inside a line", () => {
    const base = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a, 0x78, 0x0d, 0x79, 0x0a]);
    const changed = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a, 0x78, 0x0d, 0x79, 0x0d, 0x0a]);
    expect(keepLineEndings(base, changed)).toEqual(base);
  });

  it("returns changed as it is with a NUL byte on either side", () => {
    const changed = b("a\r\nb\r\n");
    expect(keepLineEndings(b("a\n\0b\n"), changed)).toBe(changed);
    const nul = b("a\r\n\0\r\n");
    expect(keepLineEndings(b("a\nb\n"), nul)).toBe(nul);
  });

  it("returns changed as it is when the base has no line end", () => {
    const changed = b("a\r\nb\n");
    expect(keepLineEndings(b("a"), changed)).toBe(changed);
    expect(keepLineEndings(b(""), changed)).toBe(changed);
  });

  it("keeps whether the file ends with a line end as changed has it", () => {
    expect(keep("a\nb\n", "a\r\nb")).toBe("a\nb");
    expect(keep("a\nb", "a\r\nb\r\n")).toBe("a\nb\n");
    expect(keep("a\r\nb", "a\nb\n")).toBe("a\r\nb\r\n");
  });
});

async function repo(): Promise<{ dir: string; base: string }> {
  const dir = join(scratchDir("line-endings"), "work tree");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "A.java"), "class A {\n  int x;\n}\n");
  writeFileSync(join(dir, "src", "B.java"), b("caf\xe9\r\nb\r\n"));
  writeFileSync(join(dir, "src", "C.java"), "c\n");
  await runGit(dir, ["init", "-q"]);
  await runGit(dir, ["add", "."]);
  await runGit(dir, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-q",
    "-m",
    "base",
  ]);
  return { dir, base: (await runGit(dir, ["rev-parse", "HEAD"])).trim() };
}

describe("restoreLineEndings", () => {
  it("writes only files that differ, in code unit order, and nothing on a second run", async () => {
    const { dir, base } = await repo();
    writeFileSync(join(dir, "src", "B.java"), b("caf\xe9\nb\nnew\n"));
    writeFileSync(join(dir, "src", "A.java"), "class A {\r\n  int x;\r\n}\r\n");
    writeFileSync(join(dir, "src", "New.java"), "n\r\n");
    const files = ["src/New.java", "src/B.java", "src/A.java", "src/Gone.java", "src/C.java"];
    expect(await restoreLineEndings(dir, latin1Git, base, files)).toEqual([
      "src/A.java",
      "src/B.java",
    ]);
    expect(readFileSync(join(dir, "src", "A.java"), "utf8")).toBe("class A {\n  int x;\n}\n");
    expect(readFileSync(join(dir, "src", "B.java"))).toEqual(b("caf\xe9\r\nb\r\nnew\r\n"));
    expect(readFileSync(join(dir, "src", "New.java"), "utf8")).toBe("n\r\n");
    expect(await runGit(dir, ["status", "--porcelain", "--", "src/A.java"])).toBe("");
    expect(await restoreLineEndings(dir, latin1Git, base, files)).toEqual([]);
  });

  it("never writes through a symbolic link", async () => {
    const { dir, base } = await repo();
    const outside = join(dir, "..", "outside.java");
    writeFileSync(outside, "class A {\r\n}\r\n");
    rmSync(join(dir, "src", "A.java"));
    symlinkSync(outside, join(dir, "src", "A.java"));
    expect(await restoreLineEndings(dir, latin1Git, base, ["src/A.java"])).toEqual([]);
    // A folder of the path that is a link: `src` points elsewhere, to a CRLF copy of C.java.
    const elsewhere = join(dir, "..", "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "C.java"), "c\r\n");
    renameSync(join(dir, "src"), join(dir, "..", "old-src"));
    symlinkSync(elsewhere, join(dir, "src"));
    expect(await restoreLineEndings(dir, latin1Git, base, ["src/C.java"])).toEqual([]);
    expect(readFileSync(outside, "utf8")).toBe("class A {\r\n}\r\n");
    expect(readFileSync(join(elsewhere, "C.java"), "utf8")).toBe("c\r\n");
  });

  it("returns nothing for no files and refuses a base that is not a full commit id", async () => {
    const { dir } = await repo();
    await expect(restoreLineEndings(dir, latin1Git, "HEAD", ["src/A.java"])).rejects.toThrow(
      "full commit id",
    );
    expect(await restoreLineEndings(dir, latin1Git, "a".repeat(40), [])).toEqual([]);
  });
});
