/**
 * The Scout and the Characterizer read the roster's base commit, not the clone's default branch: a
 * remote whose default branch `main` has one more module and one more test than `sunset-base`.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CrewConfig,
  type CrewEvent,
  parseNightly,
  parseRoster,
  readEvents,
  sunsetPath,
} from "@sunset-shift/core";
import { createGitRunner } from "@sunset-shift/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { characterize } from "./agents/characterizer.js";
import { scout } from "./agents/scout.js";
import { loadScout, saveScout } from "./scout-cache.js";
import { fakeManifest, fakeMaven, fakeMemory } from "./test-support/characterizer.js";
import { realReports } from "./wiring.js";

let home: string;

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "base commit "));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const EPOCH = "2026-12-22";
const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
const env = () => ({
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
  NIGHT_BUDGET_USD: "10",
  REPO_BUDGET_USD: "5",
});

const CONFIG: CrewConfig = {
  budget: { nightUsd: 10, repoUsd: 5 },
  roster: parseRoster("repos:\n  - repo: o/a\n    branch: sunset-base\n    packs: [java17]\n"),
  nightly: parseNightly(
    JSON.stringify({
      timezone: "UTC",
      start: "22:00",
      end: "05:00",
      maxModulesPerNight: 5,
      maxAttemptsPerModule: 3,
      maxEnvironmentRetries: 2,
      parallelModules: 2,
      minLineCoverage: 0.5,
    }),
  ),
};

const git = () => createGitRunner({ allowLocal: true, env: env() });

const pom = (artifact: string, modules: readonly string[]): string =>
  [
    "<project>",
    "  <modelVersion>4.0.0</modelVersion>",
    "  <groupId>com.acme</groupId>",
    `  <artifactId>${artifact}</artifactId>`,
    "  <version>1.0</version>",
    modules.length === 0 ? "" : "  <packaging>pom</packaging>",
    modules.length === 0
      ? ""
      : `  <modules>${modules.map((m) => `<module>${m}</module>`).join("")}</modules>`,
    "</project>",
    "",
  ].join("\n");

const testClass = (methods: number): string =>
  [
    "package com.acme;",
    "import org.junit.jupiter.api.Test;",
    "class CoreTest {",
    ...Array.from({ length: methods }, (_, i) => `  @Test\n  void t${i}() {}`),
    "}",
    "",
  ].join("\n");

interface Remote {
  clone: string;
  base: string;
  main: string;
}

async function write(root: string, path: string, text: string): Promise<void> {
  const file = join(root, path);
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text);
}

/** A remote: `sunset-base` with module core and one test; `main` adds module extra and a test. */
async function remote(): Promise<Remote> {
  const run = git();
  const origin = join(home, "origin repo");
  await mkdir(origin, { recursive: true });
  const commit = async (message: string): Promise<string> => {
    await run({ args: ["add", "."], cwd: origin });
    await run({ args: [...IDENTITY, "commit", "--quiet", "-m", message], cwd: origin });
    return (await run({ args: ["rev-parse", "HEAD"], cwd: origin })).stdout.trim();
  };
  await run({ args: ["init", "--quiet", "-b", "main"], cwd: origin });
  await write(origin, "pom.xml", pom("parent", ["core"]));
  await write(origin, "core/pom.xml", pom("core", []));
  await write(
    origin,
    "core/src/main/java/com/acme/Core.java",
    "package com.acme;\nclass Core {}\n",
  );
  await write(origin, "core/src/test/java/com/acme/CoreTest.java", testClass(1));
  const base = await commit("base");
  await run({ args: ["branch", "sunset-base"], cwd: origin });
  await write(origin, "pom.xml", pom("parent", ["core", "extra"]));
  await write(origin, "extra/pom.xml", pom("extra", []));
  await write(origin, "core/src/test/java/com/acme/CoreTest.java", testClass(2));
  const main = await commit("newer");
  const clone = sunsetPath(["clones", "o__a"], env());
  await mkdir(join(clone, ".."), { recursive: true });
  await run({ args: ["clone", "--quiet", "--", origin, clone] });
  return { clone, base, main };
}

const reportsOf = (r: Remote) =>
  realReports(env(), CONFIG, {
    epoch: EPOCH,
    runsDir: join(home, "runs"),
    fetch: (() => {
      throw new Error("no network in a test");
    }) as unknown as typeof fetch,
    git: git(),
    impl: {
      ensureClone: (async () => r.clone) as never,
      // The real Scout without SonarQube: no MCP server and no Web API in a test.
      scout: ((repo: Parameters<typeof scout>[0], ctx: Parameters<typeof scout>[1]) =>
        scout(repo, { epoch: ctx.epoch, emit: ctx.emit })) as never,
    },
  });

describe("the Scout reads the roster's branch", () => {
  it("reports the modules and test count of sunset-base and keys the report by its commit", async () => {
    const r = await remote();
    const report = (await reportsOf(r))["o/a"];
    expect(report?.modules.map((m) => m.id)).toEqual(["com.acme:core", "com.acme:parent"]);
    expect(report?.totals.testMethods).toBe(1);
    const saved = loadScout(env(), EPOCH, "o/a");
    expect(saved.status === "ok" && saved.saved.sha).toBe(r.base);
    const resolved = readEvents(join(home, "runs", EPOCH)).find(
      (e: CrewEvent) => e.kind === "scout.base_resolved",
    );
    expect(resolved?.data).toEqual({ branch: "sunset-base", sha: r.base });
    // The clone's own working tree is untouched and still on the default branch.
    expect(existsSync(join(r.clone, "extra", "pom.xml"))).toBe(true);
  });

  it("does not reuse a report saved for another commit", async () => {
    const r = await remote();
    const stale = (await reportsOf(r))["o/a"];
    if (stale === undefined) throw new Error("no report");
    saveScout(env(), EPOCH, "o/a", {
      sha: r.main,
      savedAt: new Date().toISOString(),
      report: { ...stale, totals: { mainFiles: 0, testFiles: 0, testMethods: 99 } },
    });
    const report = (await reportsOf(r))["o/a"];
    expect(report?.totals.testMethods).toBe(1);
    const kinds = readEvents(join(home, "runs", EPOCH)).map((e: CrewEvent) => e.kind);
    expect(kinds).toContain("scout.cache_ignored");
    const saved = loadScout(env(), EPOCH, "o/a");
    expect(saved.status === "ok" && saved.saved.sha).toBe(r.base);
  });
});

describe("the Characterizer measures the base commit", () => {
  const MODULE = { id: "com.acme:core", path: "core" };

  function context(extra: Partial<Parameters<typeof characterize>[2]> = {}) {
    const events: CrewEvent[] = [];
    const memory = fakeMemory();
    const seen: { dir: string; head: string; extra: boolean; test: string }[] = [];
    const run = git();
    const ctx: Parameters<typeof characterize>[2] = {
      epoch: EPOCH,
      runDir: join(home, "runs", EPOCH),
      emit: (e) => events.push(e),
      memory,
      javaHome: "/jdk8",
      targetClassVersion: 61,
      runner: fakeMaven({ coverage: () => ({ covered: 9, missed: 1 }), calls: [] }),
      git: run,
      env: env(),
      capture: async (dir) => {
        seen.push({
          dir,
          head: (await run({ args: ["rev-parse", "HEAD"], cwd: dir })).stdout.trim(),
          extra: existsSync(join(dir, "..", "extra")),
          test: await readFile(join(dir, "src/test/java/com/acme/CoreTest.java"), "utf8"),
        });
        return fakeManifest("base");
      },
      ...extra,
    };
    return { ctx, events, memory, seen };
  }

  it("captures in a worktree below SUNSET_HOME whose HEAD and files are those of sunset-base", async () => {
    const r = await remote();
    const c = context();
    const result = await characterize(
      { name: "o/a", path: r.clone, baseCommit: r.base },
      MODULE,
      c.ctx,
    );
    expect(result).toMatchObject({ state: "captured", baseCommit: r.base });
    expect(c.seen).toHaveLength(1);
    const [first] = c.seen;
    expect(first?.head).toBe(r.base);
    expect(first?.extra).toBe(false);
    expect(first?.test).toBe(testClass(1));
    expect(first?.dir.startsWith(join(home, "worktrees"))).toBe(true);
    const checked = c.events.find((e) => e.kind === "capture_commit_checked");
    expect(checked?.data).toEqual({ measured: r.base, expected: r.base });
    // A restart finds the stored manifest and captures nothing again.
    expect(
      await characterize({ name: "o/a", path: r.clone, baseCommit: r.base }, MODULE, c.ctx),
    ).toMatchObject({ state: "captured", created: false });
    expect(c.seen).toHaveLength(1);
  });

  it("stops with capture_failed and stores nothing when the measured commit is another", async () => {
    const r = await remote();
    // A checkout that is the clone's own working tree, on the default branch.
    const c = context({ checkout: async () => r.clone });
    const result = await characterize(
      { name: "o/a", path: r.clone, baseCommit: r.base },
      MODULE,
      c.ctx,
    );
    expect(result).toEqual({
      state: "stopped",
      kind: "capture_failed",
      reason: `measured ${r.main}, expected ${r.base}`,
    });
    expect(c.seen).toHaveLength(0);
    expect(c.memory.records.size).toBe(0);
    const manifests = join(home, "runs", EPOCH, "manifests");
    expect(existsSync(manifests) ? readdirSync(manifests) : []).toEqual([]);
    expect(c.events.map((e) => e.kind)).toContain("characterize_done");
  });
});
