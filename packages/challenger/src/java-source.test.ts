import { describe, expect, it } from "vitest";
import { inventoryJava } from "./inventory.js";
import { isGap, JavaParseError, parseJava, tokenize } from "./java-source.js";
import { methodName } from "./surefire.js";
import { testMethodsOf } from "./test-migration.js";

describe("tokenize of a file without code", () => {
  const commentOnly = "// Licensed to someone\n/*\n * nothing here\n */\n\n";

  it("gives no tokens for a comment-only and an empty file, without parsing", () => {
    const parser = () => {
      throw new Error("must not parse");
    };
    expect(tokenize(commentOnly, parser)).toEqual([]);
    expect(tokenize("", parser)).toEqual([]);
    expect(tokenize(commentOnly)).toEqual([]);
    expect(tokenize("  \n")).toEqual([]);
  });

  it("lets the callers read a file with no classes", () => {
    for (const source of [commentOnly, ""]) {
      expect(parseJava(source)).toEqual({ packageName: "", classes: [], methods: [] });
      expect(inventoryJava("A.java", source)).toEqual([]);
      expect(testMethodsOf("A.java", source)).toEqual([]);
    }
  });

  it("still refuses a file that ends inside an open comment", () => {
    expect(() => tokenize("// x\n/* open")).toThrow(JavaParseError);
  });
});

describe("isGap", () => {
  it("accepts whitespace and comments only", () => {
    expect(isGap("")).toBe(true);
    expect(isGap(" \n\t// line\n/* a\nb */ // end")).toBe(true);
  });

  it("rejects code and unterminated block comments", () => {
    expect(isGap(" x ")).toBe(false);
    expect(isGap("/* open")).toBe(false);
    expect(isGap("/ /")).toBe(false);
  });

  it("stays fast on long adversarial input", () => {
    expect(isGap(`//${" ".repeat(200_000)}x`)).toBe(true);
    expect(isGap(`${" ".repeat(200_000)}x`)).toBe(false);
  });
});

describe("methodName", () => {
  it("cuts at the first parenthesis or bracket", () => {
    expect(methodName("adds()")).toBe("adds");
    expect(methodName("adds[2](int)")).toBe("adds");
    expect(methodName("adds(int)[2]")).toBe("adds");
    expect(methodName("plain ")).toBe("plain");
    expect(methodName("multi\nline(x\ny)")).toBe("multi\nline");
  });
});

describe("parseJava brackets", () => {
  it("reads calls named like Object members, digit-only strings and split calls", () => {
    const source = [
      "package p;",
      "import org.junit.Test;",
      "public class SampleTest {",
      "  @Test",
      "  public void splitCall() {",
      "    Info info = new Info(java.util.UUID.randomUUID().toString(),",
      '        "0156272364623", "", "x".valueOf(1).hashCode());',
      "    check(info.constructor(),",
      "        info);",
      "  }",
      "}",
    ].join("\n");
    const file = parseJava(source);
    expect(file.methods.map((m) => m.name)).toEqual(["splitCall"]);
    expect(file.methods[0]?.body?.some((t) => t.image === "toString")).toBe(true);
  });

  it("still refuses a file the parser rejects", () => {
    expect(() => parseJava("class A { void f() { g(); }")).toThrow();
  });
});
