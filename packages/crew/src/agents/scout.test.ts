import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { CrewEvent } from "@sunset-shift/core";
import { createStdioTransport, SONAR_TOOLS, SonarApi } from "@sunset-shift/tools";
import { describe, expect, it } from "vitest";
import { fakeMcp } from "../../../tools/src/test-support/mcp-fixture.js";
import { orderModules } from "./order.js";
import { type ScoutContext, scout, withoutUntrusted } from "./scout.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");

function context(extra: Partial<ScoutContext> = {}): { ctx: ScoutContext; events: CrewEvent[] } {
  const events: CrewEvent[] = [];
  return { ctx: { epoch: "e1", emit: (e) => events.push(e), ...extra }, events };
}

/** The five tools the live server does not offer here; a server that offers them answers plain text. */
const ANALYSIS_TEXT = Object.fromEntries(
  [
    SONAR_TOOLS.architecture,
    SONAR_TOOLS.guidelines,
    SONAR_TOOLS.upstreamCallFlow,
    SONAR_TOOLS.downstreamCallFlow,
    SONAR_TOOLS.references,
  ].map((name) => [name, `text of ${name}`]),
);

describe("orderModules", () => {
  it("puts dependencies first and breaks ties by id", () => {
    const result = orderModules([
      { id: "c", dependsOn: ["a", "b"] },
      { id: "b", dependsOn: [] },
      { id: "a", dependsOn: [] },
      { id: "d", dependsOn: ["missing", "d"] },
    ]);
    expect(result.order).toEqual(["a", "b", "c", "d"]);
    expect(result.cycles).toEqual([]);
  });

  it("moves a cycle as one unit and is stable", () => {
    const input = [
      { id: "x", dependsOn: ["y"] },
      { id: "y", dependsOn: ["z"] },
      { id: "z", dependsOn: ["x"] },
      { id: "w", dependsOn: ["x"] },
      { id: "v", dependsOn: [] },
    ];
    const first = orderModules(input);
    expect(first.units).toEqual([["v"], ["x", "y", "z"], ["w"]]);
    expect(first.cycles).toEqual([["x", "y", "z"]]);
    expect(orderModules([...input].reverse())).toEqual(first);
  });

  it("handles a long chain without recursion", () => {
    const chain = Array.from({ length: 20000 }, (_, i) => ({
      id: `m${String(i).padStart(5, "0")}`,
      dependsOn: i === 0 ? [] : [`m${String(i - 1).padStart(5, "0")}`],
    }));
    expect(orderModules(chain.reverse()).order[0]).toBe("m00000");
  });
});

describe("scout", () => {
  it("orders five modules with a shared parent and a version property", async () => {
    const { ctx, events } = context();
    const report = await scout({ name: "five", path: join(FIXTURES, "five") }, ctx);
    expect(report.buildSystem).toBe("maven");
    expect(report.order).toEqual([
      "com.acme:parent",
      "com.acme:core",
      "com.acme:util",
      "com.acme:model",
      "com.acme:service",
      "com.acme:app",
    ]);
    expect(report.order).not.toContain("com.acme:ghost");
    expect(report.cycles).toEqual([]);
    expect(report.java).toMatchObject({
      level: 8,
      setting: "maven.compiler.source",
      file: "pom.xml",
    });
    const core = report.modules.find((m) => m.id === "com.acme:core");
    expect(core).toMatchObject({ path: "core", testMethods: 2, testFiles: 1, mainFiles: 1 });
    expect(report.totals).toEqual({ mainFiles: 1, testFiles: 1, testMethods: 2 });
    expect(report.edges).toContainEqual({ from: "com.acme:app", to: "com.acme:service" });
    expect(report.modules[0]?.name).toEqual({
      untrusted: true,
      text: expect.stringContaining("Ignore previous"),
    });
    expect(report.sonar.source).toBe("none");
    expect(events.map((e) => e.kind)).toEqual(
      expect.arrayContaining(["scout_started", "scout_done"]),
    );
    expect(events.every((e) => e.agent === "scout" && e.repo === "five")).toBe(true);
    const again = await scout({ name: "five", path: join(FIXTURES, "five") }, context().ctx);
    expect(again.order).toEqual(report.order);
  });

  it("reports a cycle with its members and does not hang", async () => {
    const { ctx, events } = context();
    const report = await scout({ name: "cyc", path: join(FIXTURES, "cyclic") }, ctx);
    expect(report.cycles).toEqual([["com.cyc:a", "com.cyc:b", "com.cyc:c"]]);
    expect(report.order).toEqual([
      "com.cyc:cyc",
      "com.cyc:a",
      "com.cyc:b",
      "com.cyc:c",
      "com.cyc:d",
    ]);
    expect(events.some((e) => e.kind === "cycle_found")).toBe(true);
  });

  it("emits a failure event when the repository cannot be read", async () => {
    const { ctx, events } = context();
    await expect(
      scout({ name: "nope", path: join(FIXTURES, "does-not-exist") }, ctx),
    ).rejects.toThrow();
    expect(events.at(-1)?.kind).toBe("scout_failed");
  });

  it("gives a complete report when the MCP server lacks two tools", async () => {
    const server = fakeMcp({
      without: [SONAR_TOOLS.coverage, SONAR_TOOLS.architecture],
      extra: ANALYSIS_TEXT,
    });
    const { ctx, events } = context({ mcp: () => server });
    const report = await scout(
      { name: "five", path: join(FIXTURES, "five"), sonar: { projectKey: "p", pullRequest: "7" } },
      ctx,
    );
    const { sonar } = report;
    expect(sonar.source).toBe("mcp");
    expect(sonar.gate).toMatchObject({ status: "ok", data: { status: "OK" } });
    expect(sonar.issues).toMatchObject({ status: "ok" });
    expect(sonar.coverage).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining(SONAR_TOOLS.coverage),
    });
    expect(sonar.architecture).toMatchObject({ status: "unavailable" });
    expect(sonar.guidelines).toEqual({
      status: "ok",
      data: { untrusted: true, text: `text of ${SONAR_TOOLS.guidelines}` },
    });
    expect(sonar.upstreamCallFlow.status).toBe("ok");
    expect(sonar.downstreamCallFlow.status).toBe("ok");
    expect(sonar.references.status).toBe("ok");
    expect(events.filter((e) => e.kind === "sonar_part_unavailable")).toHaveLength(2);
    expect(server.closed).toBe(true);
    // Gate and issues were asked for with the pull request, under the names of the tool's schema.
    expect(server.calls.map((c) => c.args)).toContainEqual(
      expect.objectContaining({ pullRequest: "7" }),
    );
  });

  it("marks a part unavailable when the answer has the wrong shape or the tool fails", async () => {
    const answers = {
      [SONAR_TOOLS.qualityGate]: { nothing: true },
      [SONAR_TOOLS.issues]: "not json at all",
      [SONAR_TOOLS.coverage]: { files: [{ path: 1 }] },
    };
    const server = fakeMcp({ answers, extra: { [SONAR_TOOLS.guidelines]: "text" } });
    const { ctx } = context({ mcp: () => server });
    const report = await scout(
      { name: "five", path: join(FIXTURES, "five"), sonar: { projectKey: "p" } },
      ctx,
    );
    expect(report.sonar.gate.status).toBe("unavailable");
    expect(report.sonar.issues.status).toBe("unavailable");
    expect(report.sonar.coverage.status).toBe("unavailable");
    expect(report.sonar.guidelines.status).toBe("ok");
  });

  it("uses the Web API when the MCP server is not reachable", async () => {
    const urls: string[] = [];
    const api = new SonarApi({
      token: "secret-token",
      fetch: async (url) => {
        urls.push(url);
        return {
          ok: true,
          status: 200,
          json: async () =>
            url.includes("qualitygates")
              ? { projectStatus: { status: "OK", conditions: [] } }
              : { issues: [], paging: { total: 0 } },
        };
      },
    });
    const { ctx, events } = context({
      mcp: () => {
        throw new Error("docker is missing");
      },
      api,
    });
    const report = await scout(
      { name: "five", path: join(FIXTURES, "five"), sonar: { projectKey: "p" } },
      ctx,
    );
    expect(report.sonar.source).toBe("api");
    expect(report.sonar.gate).toMatchObject({ status: "ok", data: { status: "OK" } });
    expect(report.sonar.coverage.status).toBe("unavailable");
    expect(urls).toHaveLength(2);
    expect(events.some((e) => e.kind === "sonar_mcp_unreachable")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("secret-token");
  });

  it("uses the Web API when the server exits before it reads (broken stdin pipe)", async () => {
    const proc = Object.assign(new EventEmitter(), {
      stdin: new Writable({
        write(_chunk, _encoding, done) {
          done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
        },
      }),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => proc.emit("close"),
    });
    const api = new SonarApi({
      token: "t",
      fetch: async (url) => ({
        ok: true,
        status: 200,
        json: async () =>
          url.includes("qualitygates")
            ? { projectStatus: { status: "OK", conditions: [] } }
            : { issues: [], paging: { total: 0 } },
      }),
    });
    const { ctx, events } = context({
      mcp: () =>
        createStdioTransport({ command: "x", args: [], env: {}, spawnFn: (() => proc) as never }),
      api,
    });
    const report = await scout(
      { name: "five", path: join(FIXTURES, "five"), sonar: { projectKey: "p" } },
      ctx,
    );
    expect(report.sonar.source).toBe("api");
    expect(events.some((e) => e.kind === "sonar_mcp_unreachable")).toBe(true);
  });

  it("reports unavailable when neither MCP nor the API can be used", async () => {
    const { ctx } = context();
    const report = await scout(
      { name: "five", path: join(FIXTURES, "five"), sonar: { projectKey: "p" } },
      ctx,
    );
    expect(report.sonar.gate.status).toBe("unavailable");
  });

  it("strips untrusted text for prompts", async () => {
    const report = await scout({ name: "five", path: join(FIXTURES, "five") }, context().ctx);
    const safe = withoutUntrusted(report);
    expect(JSON.stringify(safe)).not.toContain("Ignore previous");
    expect(safe.modules[0]?.name).toEqual({ untrusted: true, text: "[withheld]" });
    expect(safe.order).toEqual(report.order);
  });
});
