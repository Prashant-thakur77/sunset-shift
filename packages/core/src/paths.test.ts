import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { moduleSlug, sunsetHome, sunsetPath } from "./paths.js";

describe("moduleSlug", () => {
  it("keeps a valid id as it is", () => {
    expect(moduleSlug("core-1.2_x")).toBe("core-1.2_x");
  });

  it("makes a Maven id readable and valid, with a hash of the id", () => {
    expect(moduleSlug("org.acme:billing")).toMatch(/^org\.acme_billing-[0-9a-f]{10}$/);
  });

  it("differs for ids that would read the same", () => {
    const slugs = new Set(["a:b", "a_b", "a/b", "a b", "a_b-"].map(moduleSlug));
    expect(slugs.size).toBe(5);
  });

  it("is always a valid name, also for empty, dotted, long and non-ASCII ids", () => {
    for (const id of ["", ".", "..", "x".repeat(500), "é:ü/ß", "../x", "a\nb"]) {
      const slug = moduleSlug(id);
      expect(slug).toMatch(/^[A-Za-z0-9_.-]+$/);
      expect(slug).not.toBe(".");
      expect(slug).not.toBe("..");
      expect(slug.length).toBeLessThanOrEqual(91);
    }
    expect(moduleSlug("x".repeat(500))).not.toBe(moduleSlug(`${"x".repeat(499)}y`));
  });
});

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
