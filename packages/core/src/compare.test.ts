import { describe, expect, it } from "vitest";
import { compareCodeUnits } from "./compare.js";

describe("compareCodeUnits", () => {
  it("orders by code unit, not by locale", () => {
    expect(["b", "a", "B", "a", "é", "z"].sort(compareCodeUnits)).toEqual([
      "B",
      "a",
      "a",
      "b",
      "z",
      "é",
    ]);
  });

  it("returns 0 for equal strings", () => {
    expect(compareCodeUnits("x", "x")).toBe(0);
  });
});
