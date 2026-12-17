import { describe, expect, it } from "vitest";
import { compareCodeUnits } from "./compare.js";

describe("compareCodeUnits", () => {
  it("orders by code unit, not by locale", () => {
    expect(["b", "a", "B", "a"].sort(compareCodeUnits)).toEqual(["B", "a", "a", "b"]);
    expect(compareCodeUnits("a", "a")).toBe(0);
  });
});
