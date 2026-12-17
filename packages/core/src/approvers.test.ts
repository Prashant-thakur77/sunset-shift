import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  DEFAULT_APPROVERS,
  loadApprovers,
  parseApprovers,
  parseNightly,
} from "./config.js";
import { scratchDir } from "./test-support/harness.js";

describe("approvers.json", () => {
  it("parses ids and defaults each list to empty", () => {
    expect(parseApprovers('{"slack":["U1"],"discord":[]}')).toEqual({ slack: ["U1"], discord: [] });
    expect(parseApprovers("{}")).toEqual(DEFAULT_APPROVERS);
  });

  it("names the field at fault", () => {
    expect(() => parseApprovers('{"slack":[""]}', "approvers.json")).toThrow(ConfigError);
    expect(() => parseApprovers('{"teams":[]}')).toThrow(/teams: unknown field/);
    expect(() => parseApprovers("nope")).toThrow(/not valid JSON/);
  });

  it("loads the file, and an absent file means nobody", async () => {
    const dir = scratchDir("approvers");
    expect(await loadApprovers(dir)).toEqual({ slack: [], discord: [] });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "approvers.json"), '{"slack":["U7"]}');
    expect(await loadApprovers(dir)).toEqual({ slack: ["U7"], discord: [] });
    writeFileSync(join(dir, "approvers.json"), "[");
    await expect(loadApprovers(dir)).rejects.toThrow(ConfigError);
  });

  it("checks the dashboard port of nightly.json", () => {
    const base = {
      timezone: "UTC",
      start: "22:00",
      end: "05:00",
      maxModulesPerNight: 1,
      maxAttemptsPerModule: 1,
      maxEnvironmentRetries: 0,
      parallelModules: 1,
    };
    expect(parseNightly(JSON.stringify({ ...base, dashboardPort: 4180 })).dashboardPort).toBe(4180);
    expect(() => parseNightly(JSON.stringify({ ...base, dashboardPort: 70000 }))).toThrow(
      ConfigError,
    );
  });
});
