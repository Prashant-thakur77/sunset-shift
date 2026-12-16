import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { sunsetHome, sunsetPath } from "./paths.js";

describe("sunsetHome", () => {
  it("defaults to ~/.cache/sunset-shift", () => {
    expect(sunsetHome({}, "/home/owner")).toBe(join("/home/owner", ".cache", "sunset-shift"));
    expect(sunsetHome({ SUNSET_HOME: "  " }, "/home/owner")).toBe(
      join("/home/owner", ".cache", "sunset-shift"),
    );
  });

  it("uses SUNSET_HOME when set, including paths with spaces", () => {
    expect(sunsetHome({ SUNSET_HOME: "/data/SUN SHIFT" })).toBe("/data/SUN SHIFT");
    expect(sunsetHome({ SUNSET_HOME: "rel" })).toBe(resolve("rel"));
  });

  it("builds paths below the home", () => {
    expect(sunsetPath(["worktrees", "a"], { SUNSET_HOME: "/data/sun" })).toBe(
      join("/data/sun", "worktrees", "a"),
    );
  });
});
