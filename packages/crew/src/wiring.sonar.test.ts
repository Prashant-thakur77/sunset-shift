import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type CrewConfig,
  type EnvSource,
  parseNightly,
  parseRoster,
  sunsetPath,
} from "@sunset-shift/core";
import { type SonarIssue, untrusted } from "@sunset-shift/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScoutContext } from "./agents/scout.js";
import {
  moduleIssues,
  moduleOpenIssues,
  realReports,
  SONAR_MCP_URL,
  sonarMcpEnv,
} from "./wiring.js";

let home: string;

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "wiring sonar "));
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

const PROJECT = "org_o_a";

const issue = (key: string, file: string): SonarIssue => ({
  key,
  rule: "r",
  severity: "MAJOR",
  component: untrusted(`${PROJECT}:${file}`),
  message: untrusted("m"),
});

const keysOf = (issues: readonly SonarIssue[] | undefined): string[] | undefined =>
  issues?.map((i) => i.key);

describe("Scout context", () => {
  it("gives the Scout an MCP factory and no request is made when it is not called", async () => {
    const seen: ScoutContext[] = [];
    const impl = {
      ensureClone: (async () => join(home, "clone")) as never,
      resolveCommit: (async () => "a".repeat(40)) as never,
      prepareWorktree: (async (clone: string, spec: { baseCommit: string }) => ({
        path: clone,
        baseCommit: spec.baseCommit,
      })) as never,
      scout: (async (_repo: unknown, ctx: ScoutContext) => {
        seen.push(ctx);
        return {} as never;
      }) as never,
    };
    const e = env() as EnvSource;
    await realReports(
      e,
      CONFIG,
      {
        epoch: "2026-09-22",
        runsDir: join(home, "runs"),
        fetch: (() => {
          throw new Error("no request");
        }) as never,
        impl: impl as never,
      },
      undefined,
    );
    const [ctx] = seen;
    expect(typeof ctx?.mcp).toBe("function");
    expect(ctx?.api).toBeDefined();
  });

  it("gives the MCP child the three variable names, with the crew values, and the host's PATH", () => {
    const e = env() as EnvSource;
    const child = sonarMcpEnv({ ...e, PATH: "/usr/bin", DOCKER_HOST: "unix:///run/docker.sock" });
    expect(child.SONARQUBE_TOKEN).toBe(e.SONAR_TOKEN);
    expect(child.SONARQUBE_ORG).toBe(e.SONAR_ORG);
    expect(child.SONARQUBE_URL).toBe(SONAR_MCP_URL);
    expect(child.PATH).toBe("/usr/bin");
    expect(child.DOCKER_HOST).toBe("unix:///run/docker.sock");
    expect(child.HOME).toBeUndefined();
  });

  it("names a missing crew variable without its value", () => {
    const e: Record<string, string | undefined> = { ...env() };
    delete e.SONAR_TOKEN;
    expect(() => sonarMcpEnv(e)).toThrow(/SONAR_TOKEN/);
  });
});

describe("module open issues", () => {
  const reactor = ["core", "core/sub", "other"];

  it("keeps a module's own files and drops the files of a nested module", () => {
    const issues = [
      issue("a", "core/src/A.java"),
      issue("b", "core/sub/src/B.java"),
      issue("c", "other/C.java"),
      issue("d", "core2/D.java"),
    ];
    expect(keysOf(moduleIssues(issues, PROJECT, "core", reactor))).toEqual(["a"]);
    expect(keysOf(moduleIssues(issues, PROJECT, "core/sub", reactor))).toEqual(["b"]);
    expect(keysOf(moduleIssues(issues, PROJECT, ".", [".", "core", "other"]))).toEqual(["d"]);
    const root = [issue("r", "pom.xml"), ...issues];
    expect(keysOf(moduleIssues(root, PROJECT, ".", reactor))).toEqual(["r", "d"]);
  });

  it("returns undefined when an issue names no file of the project", () => {
    const foreign = { ...issue("x", "core/A.java"), component: untrusted("other:core/A.java") };
    expect(moduleIssues([foreign], PROJECT, "core", reactor)).toBeUndefined();
  });

  it("reads the issues through the API and filters them by module", async () => {
    const part = await moduleOpenIssues({
      api: { issues: async () => [issue("a", "core/A.java"), issue("c", "other/C.java")] },
      projectKey: PROJECT,
      token: "sonar-token-bbbbbbbbbbbb",
      module: { path: "core" },
      reactorPaths: async () => reactor,
      onUnfiltered: () => {
        throw new Error("not expected");
      },
    });
    expect(part).toEqual({ status: "ok", data: [issue("a", "core/A.java")] });
  });

  it("keeps the issues whole, with a reason, when they carry no file", async () => {
    const reasons: string[] = [];
    const part = await moduleOpenIssues({
      api: { issues: async () => [{ ...issue("x", ""), component: untrusted("bare") }] },
      projectKey: PROJECT,
      token: "sonar-token-bbbbbbbbbbbb",
      module: { path: "core" },
      reactorPaths: async () => reactor,
      onUnfiltered: (reason) => reasons.push(reason),
    });
    expect(part.status).toBe("ok");
    expect(reasons).toHaveLength(1);
  });

  it("keeps the fetched issues whole, with a reason, when the reactor cannot be read", async () => {
    const token = "sonar-token-bbbbbbbbbbbb";
    const reasons: string[] = [];
    const fetched = [issue("a", "core/A.java"), issue("c", "other/C.java")];
    const part = await moduleOpenIssues({
      api: { issues: async () => fetched },
      projectKey: PROJECT,
      token,
      module: { path: "core" },
      reactorPaths: async () => {
        throw new Error(`unparsable pom.xml with ${token}\nsecond line`);
      },
      onUnfiltered: (reason) => reasons.push(reason),
    });
    expect(part).toEqual({ status: "ok", data: fetched });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("reactor");
    expect(reasons[0]).toContain("unparsable pom.xml");
    expect(reasons[0]).not.toContain(token);
    expect(reasons[0]).not.toContain("second line");
  });

  it("gives unavailable with a short reason and never the token when the API fails", async () => {
    const token = "sonar-token-bbbbbbbbbbbb";
    const part = await moduleOpenIssues({
      api: {
        issues: async () => {
          throw new Error(`request with ${token} failed`);
        },
      },
      projectKey: PROJECT,
      token,
      module: { path: "core" },
      reactorPaths: async () => reactor,
      onUnfiltered: () => {},
    });
    expect(part.status).toBe("unavailable");
    expect(JSON.stringify(part)).not.toContain(token);
  });
});
