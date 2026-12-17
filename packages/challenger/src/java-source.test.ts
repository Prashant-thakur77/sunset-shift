import { describe, expect, it } from "vitest";
import { isGap } from "./java-source.js";
import { methodName } from "./surefire.js";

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
