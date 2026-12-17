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

  it("orders by code unit, uppercase before lowercase", () => {
    expect(["b", "a", "B", "A"].sort(compareCodeUnits)).toEqual(["A", "B", "a", "b"]);
  });

  it("returns 0 for equal strings", () => {
    expect(compareCodeUnits("x", "x")).toBe(0);
    expect(compareCodeUnits("a", "b")).toBe(-1);
    expect(compareCodeUnits("b", "a")).toBe(1);
  });
});
