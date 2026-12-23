import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type CrewConfig,
  type EnvSource,
  parseNightly,
  parseRoster,
  sunsetPath,
} from "@sunset-shift/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { restoreManifest, storeManifest } from "./agents/characterizer.js";
import { fakeManifest } from "./test-support/characterizer.js";
import { frozenTestFiles, realNight, realNightDeps, sonarProjectKey } from "./wiring.js";

let home: string;

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "wiring "));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const CONFIG: CrewConfig = {
  budget: { nightUsd: 10, repoUsd: 5 },
  roster: parseRoster("repos:\n  - repo: o/a\n    packs: [java17]\n"),
  nightly: parseNightly(
    JSON.stringify({
      timezone: "UTC",
      start: "22:00",
      end: "05:00",
      maxModulesPerNight: 5,
      maxAttemptsPerModule: 3,
      maxEnvironmentRetries: 2,
      parallelModules: 2,
    }),
  ),
};

const env = (): Record<string, string> => ({
  SUNSET_HOME: home,
  MODEL_PROVIDER: "fake",
  MODEL_API_KEY: "model-key-aaaaaaaaaaaa",
  SONAR_TOKEN: "sonar-token-bbbbbbbbbbbb",
  SONAR_ORG: "org",
  GITHUB_TOKEN: "github-token-cccccccccccc",
  TARGET_ORG: "target",
  JAVA8_HOME: "/jdk8",
  JAVA17_HOME: "/jdk17",
  JAVA21_HOME: "/jdk21",
});

const noNetwork = (() => {
  throw new Error("the wiring must not make a request when it is built");
}) as unknown as typeof fetch;

const options = () => ({
  epoch: "2026-09-22",
  runsDir: join(home, "runs"),
  fetch: noNetwork,
});

describe("realNightDeps", () => {
  it("builds every part of the night from a complete environment, with no request", () => {
    const night = realNight(env(), CONFIG, options());
    try {
      const { deps } = night;
      expect(typeof deps.clerk).toBe("function");
      expect(typeof deps.moduleInput).toBe("function");
      expect(typeof deps.lessons.lessons).toBe("function");
      expect(typeof deps.approvals.state).toBe("function");
      expect(deps.budget?.status().level).toBe("ok");
      expect(deps.budget?.status().capUsd).toBe(10);
      const pipeline = deps.pipeline({} as never);
      expect(pipeline.nightly.maxAttemptsPerModule).toBe(3);
      expect(typeof pipeline.characterize).toBe("function");
      expect(typeof pipeline.migrate).toBe("function");
      expect(typeof pipeline.gatekeep).toBe("function");
      expect(night.runDir).toBe(join(home, "runs", "2026-09-22"));
    } finally {
      night.budget.close();
    }
  });

  it("restores the manifest of an earlier epoch through the pipeline's manifest store", async () => {
    const night = realNight(env(), CONFIG, options());
    try {
      const store = night.deps.pipeline({} as never).manifestStore;
      if (store === undefined) throw new Error("the wiring sets no manifest store");
      expect(store.runDir).toBe(join(home, "runs", "2026-09-22"));
      const module = { id: "com.acme:core", path: "." };
      const key = { repo: "o/a", module: module.id, baseCommit: "b".repeat(40) };
      const earlier = { memory: store.memory, runDir: join(home, "runs", "2026-09-21") };
      const first = await storeManifest(earlier, module, key, fakeManifest("a"));
      const restored = await restoreManifest(store, module, key, () => undefined);
      expect(restored).toEqual({ state: "copied", fromEpoch: "2026-09-21" });
      expect(existsSync(join(store.runDir, "manifests", basename(first.path)))).toBe(true);
    } finally {
      night.budget.close();
    }
  });

  it("returns the dependencies alone from realNightDeps", () => {
    const deps = realNightDeps(env(), CONFIG, options());
    expect(typeof deps.pipeline).toBe("function");
    deps.budget?.close?.();
  });

  it("names GITHUB_TOKEN when it is missing and shows no value", () => {
    const { GITHUB_TOKEN: _removed, ...rest } = env();
    let message = "";
    try {
      realNightDeps(rest, CONFIG, options());
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("GITHUB_TOKEN");
    for (const value of Object.values(rest)) expect(message).not.toContain(value);
  });

  it("names DASHBOARD_PUBLIC_URL at startup when it is not an https origin, and shows no value", () => {
    const bad = "http://secret-host-value.example.test";
    expect(() => realNight({ ...env(), DASHBOARD_PUBLIC_URL: bad }, CONFIG, options())).toThrow(
      /^Invalid environment: DASHBOARD_PUBLIC_URL: must be an https URL with a host$/,
    );
  });

  it.each(["JAVA8_HOME", "JAVA17_HOME", "JAVA21_HOME"])("names %s when it is missing", (name) => {
    const source: Record<string, string | undefined> = env();
    source[name] = undefined;
    expect(() => realNightDeps(source as EnvSource, CONFIG, options())).toThrow(name);
  });

  it("refuses a gates file that cannot be read", () => {
    expect(() => realNightDeps(env(), CONFIG, { ...options(), repoRoot: home })).toThrow();
  });
});

describe("helpers", () => {
  it("names the SonarQube project from the organization and the repository", () => {
    expect(sonarProjectKey("org", "o/a")).toBe("org_o_a");
  });

  it("lists the test files of a module in code unit order", () => {
    const tree = join(home, "tree");
    mkdirSync(join(tree, "mod", "src", "test", "java", "p"), { recursive: true });
    writeFileSync(join(tree, "mod", "src", "test", "java", "p", "B.java"), "");
    writeFileSync(join(tree, "mod", "src", "test", "java", "p", "A.java"), "");
    writeFileSync(join(tree, "mod", "src", "test", "java", "Z.java"), "");
    expect(frozenTestFiles(tree, "mod")).toEqual([
      "mod/src/test/java/Z.java",
      "mod/src/test/java/p/A.java",
      "mod/src/test/java/p/B.java",
    ]);
    expect(frozenTestFiles(tree, "absent")).toEqual([]);
    mkdirSync(join(tree, "src", "test"), { recursive: true });
    writeFileSync(join(tree, "src", "test", "T.java"), "");
    expect(frozenTestFiles(tree, ".")).toEqual(["src/test/T.java"]);
  });
});
