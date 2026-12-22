/**
 * The Scout's saved reports: each report is saved as it is made, reused after a restart when the
 * commit is the same, and the transports it starts are released when a repository is done.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CrewConfig,
  parseNightly,
  parseRoster,
  readEvents,
  sunsetPath,
} from "@sunset-shift/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadScout, SAVED_SCOUT_VERSION, saveScout, scoutFile } from "./scout-cache.js";
import { realReports, type WiringImpl } from "./wiring.js";

let home: string;

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "scout-cache "));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const CONFIG: CrewConfig = {
  budget: { nightUsd: 10, repoUsd: 5 },
  roster: parseRoster(
    "repos:\n  - repo: o/a\n    packs: [java17]\n  - repo: o/b\n    packs: [junit5]\n",
  ),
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

const EPOCH = "2026-12-20";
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
const runDir = () => join(home, "runs", EPOCH);

const reportOf = (repo: string) => ({
  repo,
  buildSystem: "maven",
  java: null,
  modules: [],
  edges: [],
  order: [],
  units: [],
  cycles: [],
  totals: { mainFiles: 0, testFiles: 0, testMethods: 0 },
  problems: [],
  sonar: { source: "none" },
});

interface Fixture {
  scouted: string[];
  shas: Record<string, string>;
  failing: Set<string>;
  opened: Array<{ closed: number }>;
  impl: Partial<WiringImpl>;
}

function fixture(): Fixture {
  const f: Fixture = {
    scouted: [],
    shas: { o__a: "a".repeat(40), o__b: "b".repeat(40) },
    failing: new Set(),
    opened: [],
    impl: {},
  };
  f.impl = {
    ensureClone: (async (spec: { name: string }) => join(home, spec.name)) as never,
    resolveCommit: (async (clone: string) => f.shas[clone.split("/").pop() ?? ""] ?? "") as never,
    prepareWorktree: (async (clone: string, request: { baseCommit: string }) => ({
      path: clone,
      baseCommit: request.baseCommit,
    })) as never,
    scout: (async (target: { name: string }, ctx: { mcp?: () => unknown }) => {
      f.scouted.push(target.name);
      ctx.mcp?.();
      if (f.failing.has(target.name)) throw new Error("scout broke");
      return reportOf(target.name);
    }) as never,
    sonarMcp: (() => {
      const t = { closed: 0 };
      f.opened.push(t);
      return {
        request: async () => ({}),
        notify: () => undefined,
        close: async () => {
          t.closed++;
        },
      };
    }) as never,
  };
  return f;
}

const run = (f: Fixture) =>
  realReports(env(), CONFIG, {
    epoch: EPOCH,
    runsDir: join(home, "runs"),
    fetch: (() => {
      throw new Error("no network in a test");
    }) as unknown as typeof fetch,
    git: (async () => ({ stdout: "", stderr: "" })) as never,
    impl: f.impl,
  });

const kinds = () => readEvents(runDir()).map((e) => e.kind);

describe("realReports saved reports", () => {
  it("first call scouts and saves each repository with its sha and time", async () => {
    const f = fixture();
    const reports = await run(f);
    expect(f.scouted).toEqual(["o/a", "o/b"]);
    expect(Object.keys(reports)).toEqual(["o/a", "o/b"]);
    const loaded = loadScout(env(), EPOCH, "o/a");
    expect(loaded.status).toBe("ok");
    if (loaded.status === "ok") {
      expect(loaded.saved.sha).toBe("a".repeat(40));
      expect(Number.isNaN(Date.parse(loaded.saved.savedAt))).toBe(false);
    }
    expect(existsSync(scoutFile(env(), EPOCH, "o/b"))).toBe(true);
  });

  it("second call with the same shas scouts nothing and emits scout.reused for each", async () => {
    const f = fixture();
    await run(f);
    f.scouted.length = 0;
    const reports = await run(f);
    expect(f.scouted).toEqual([]);
    expect(Object.keys(reports)).toEqual(["o/a", "o/b"]);
    const reused = readEvents(runDir()).filter((e) => e.kind === "scout.reused");
    expect(reused).toHaveLength(2);
    expect(reused[0]).toMatchObject({
      agent: "scout",
      repo: "o/a",
      data: { sha: "a".repeat(40) },
    });
    expect(typeof reused[0]?.data?.savedAt).toBe("string");
  });

  it("a changed sha scouts that repository again and ignores the old report", async () => {
    const f = fixture();
    await run(f);
    f.scouted.length = 0;
    f.shas.o__b = "c".repeat(40);
    await run(f);
    expect(f.scouted).toEqual(["o/b"]);
    expect(kinds()).toContain("scout.cache_ignored");
    const again = loadScout(env(), EPOCH, "o/b");
    expect(again.status === "ok" && again.saved.sha).toBe("c".repeat(40));
  });

  it("a truncated or invalid saved file is ignored without showing its contents", async () => {
    const f = fixture();
    await run(f);
    f.scouted.length = 0;
    writeFileSync(scoutFile(env(), EPOCH, "o/a"), '{"sha":"SECRET-TEXT');
    writeFileSync(
      scoutFile(env(), EPOCH, "o/b"),
      JSON.stringify({ sha: "x", savedAt: "t", report: 3 }),
    );
    await run(f);
    expect(f.scouted).toEqual(["o/a", "o/b"]);
    const ignored = readEvents(runDir()).filter((e) => e.kind === "scout.cache_ignored");
    expect(ignored).toHaveLength(2);
    expect(JSON.stringify(ignored)).not.toContain("SECRET-TEXT");
  });

  it("a failed repository is not saved and is tried on the next call", async () => {
    const f = fixture();
    f.failing.add("o/b");
    const reports = await run(f);
    expect(Object.keys(reports)).toEqual(["o/a"]);
    expect(existsSync(scoutFile(env(), EPOCH, "o/b"))).toBe(false);
    f.failing.clear();
    f.scouted.length = 0;
    await run(f);
    expect(f.scouted).toEqual(["o/b"]);
  });

  it("neither scouts nor saves when the roster's branch cannot be resolved", async () => {
    const f = fixture();
    f.impl.resolveCommit = (async () => {
      throw new Error("no such branch");
    }) as never;
    const reports = await run(f);
    expect(Object.keys(reports)).toEqual([]);
    expect(f.scouted).toEqual([]);
    expect(existsSync(scoutFile(env(), EPOCH, "o/a"))).toBe(false);
    expect(kinds()).toContain("scout.failed");
  });

  it("closes every MCP transport it started after each repository (transports are what grows)", async () => {
    const f = fixture();
    await run(f);
    expect(f.opened).toHaveLength(2);
    expect(f.opened.every((t) => t.closed === 1)).toBe(true);
  });

  it("emits scout.save_failed and keeps the report when the save fails", async () => {
    const f = fixture();
    mkdirSync(join(home, "scout"), { recursive: true });
    writeFileSync(join(home, "scout", EPOCH), "a file where the folder should be");
    const reports = await run(f);
    expect(Object.keys(reports)).toEqual(["o/a", "o/b"]);
    expect(kinds()).toContain("scout.save_failed");
  });
});

describe("saveScout", () => {
  const saved = {
    sha: "d".repeat(40),
    savedAt: "2026-12-20T00:00:00.000Z",
    report: reportOf("o/a") as never,
  };

  it("writes atomically: no file at the final path until the rename", () => {
    const target = scoutFile(env(), EPOCH, "o/a");
    let existedBefore: boolean | undefined;
    saveScout(env(), EPOCH, "o/a", saved, {
      rename: (from, to) => {
        existedBefore = existsSync(to);
        expect(existsSync(from)).toBe(true);
        expect(loadScout(env(), EPOCH, "o/a").status).toBe("missing");
        writeFileSync(to, "x");
        rmSync(from);
      },
    });
    expect(existedBefore).toBe(false);
    expect(existsSync(target)).toBe(true);
  });

  it("leaves no temporary file and no final file when the rename fails", () => {
    expect(() =>
      saveScout(env(), EPOCH, "o/a", saved, {
        rename: () => {
          throw new Error("killed");
        },
      }),
    ).toThrow("killed");
    expect(readdirSync(join(home, "scout", EPOCH))).toEqual([]);
  });

  it("loads a saved report back", () => {
    saveScout(env(), EPOCH, "o/a", saved);
    expect(loadScout(env(), EPOCH, "o/a")).toMatchObject({
      status: "ok",
      saved: { sha: saved.sha, version: SAVED_SCOUT_VERSION },
    });
  });

  it.each([
    [undefined, "the saved file has no format version"],
    [2, "the saved file has format version 2, expected 1"],
  ])("treats format version %s as invalid", (version, reason) => {
    const file = scoutFile(env(), EPOCH, "o/a");
    mkdirSync(join(home, "scout", EPOCH), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ ...saved, ...(version === undefined ? {} : { version }) }),
    );
    expect(loadScout(env(), EPOCH, "o/a")).toEqual({ status: "invalid", reason });
  });

  it("refuses a file over the limit without reading it", () => {
    let reads = 0;
    const result = loadScout(
      env(),
      EPOCH,
      "o/a",
      {
        size: () => 11,
        read: () => {
          reads += 1;
          return "";
        },
      },
      10,
    );
    expect(result).toEqual({ status: "invalid", reason: "the saved file is too large" });
    expect(reads).toBe(0);
  });
});
