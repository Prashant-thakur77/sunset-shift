import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError } from "./config.js";
import { loadEol, parseEol } from "./eol.js";
import { REPO_ROOT, scratchDir } from "./test-support/harness.js";

const good = {
  source: "endoflife.date",
  retrieved: "2026-12-17",
  entries: [{ product: "Node.js", cycle: "22", support: "support", endOfLife: "2027-04-30" }],
};

describe("config/eol.json", () => {
  it("loads the shipped file", async () => {
    const eol = await loadEol(join(REPO_ROOT, "config", "eol.json"));
    expect(eol.source).toBe("endoflife.date");
    expect(eol.entries.length).toBeGreaterThan(10);
  });

  it("accepts a valid file", () => {
    expect(parseEol(JSON.stringify(good)).entries).toHaveLength(1);
  });

  it.each([
    ["not JSON", "{"],
    ["an unknown field", JSON.stringify({ ...good, extra: 1 })],
    ["no entries", JSON.stringify({ ...good, entries: [] })],
    ["a bad date", JSON.stringify({ ...good, retrieved: "17/12/2026" })],
    ["an impossible date", JSON.stringify({ ...good, retrieved: "2026-13-45" })],
  ])("rejects %s with a ConfigError that names the file", (_name, text) => {
    expect(() => parseEol(text, "eol.json")).toThrow(ConfigError);
    expect(() => parseEol(text, "eol.json")).toThrow(/eol\.json/);
  });

  it("names the field at fault", () => {
    const text = JSON.stringify({ ...good, entries: [{ ...good.entries[0], endOfLife: "soon" }] });
    expect(() => parseEol(text)).toThrow(/entries\.0\.endOfLife/);
  });

  it("reports an unreadable file", async () => {
    const dir = scratchDir("eol");
    await expect(loadEol(join(dir, "missing.json"))).rejects.toThrow(/cannot be read/);
    writeFileSync(join(dir, "ok.json"), JSON.stringify(good));
    await expect(loadEol(join(dir, "ok.json"))).resolves.toMatchObject({ retrieved: "2026-12-17" });
  });
});
