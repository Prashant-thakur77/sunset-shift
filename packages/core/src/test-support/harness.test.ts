import { describe, expect, it } from "vitest";
import { parseCompleteLines } from "./harness.js";

describe("parseCompleteLines", () => {
  it("ignores an unfinished last line", () => {
    const text = '{"method":"POST","key":"a"}\n{"method":"POST","ke';
    expect(parseCompleteLines(text)).toEqual([{ method: "POST", key: "a" }]);
  });

  it("parses every line when the file ends in a newline", () => {
    const text = '{"method":"POST","key":"a"}\n{"method":"GET","key":"b"}\n';
    expect(parseCompleteLines(text)).toHaveLength(2);
  });

  it("throws on a complete line that is not JSON", () => {
    expect(() => parseCompleteLines('{"method":\nnot json\n')).toThrow();
  });

  it("returns nothing for an empty file", () => {
    expect(parseCompleteLines("")).toEqual([]);
  });
});
