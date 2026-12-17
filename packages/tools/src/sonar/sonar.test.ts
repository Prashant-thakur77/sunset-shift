import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { fakeMcp, loadMcpFixture, schemaProblems } from "../test-support/mcp-fixture.js";
import { SonarApi } from "./api.js";
import {
  createStdioTransport,
  dockerTransport,
  type McpTransport,
  SONAR_TOOLS,
  SonarMcpClient,
  sonarDockerArgs,
} from "./mcp.js";
import { parseCoverage, parseGate, parseIssuePage } from "./types.js";

type Fetch = ConstructorParameters<typeof SonarApi>[0]["fetch"];

describe("SonarApi", () => {
  it("sends the token as the Basic user name and pages through issues", async () => {
    const seen: { url: string; auth: string }[] = [];
    const fetch: Fetch = async (url, init) => {
      seen.push({ url, auth: init.headers.Authorization ?? "" });
      const page = Number(new URL(url).searchParams.get("p"));
      const count = page === 1 ? 500 : 3;
      const issues = Array.from({ length: count }, (_, i) => ({
        key: `k${page}-${i}`,
        rule: "r",
        message: "m",
      }));
      return { ok: true, status: 200, json: async () => ({ issues, paging: { total: 503 } }) };
    };
    const api = new SonarApi({ token: "tok", fetch });
    const issues = await api.issues({ projectKey: "p k", pullRequest: "9" });
    expect(issues).toHaveLength(503);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.auth).toBe(`Basic ${Buffer.from("tok:").toString("base64")}`);
    const first = new URL(seen[0]?.url ?? "");
    expect(first.searchParams.get("componentKeys")).toBe("p k");
    expect(first.searchParams.get("pullRequest")).toBe("9");
    expect(first.searchParams.get("resolved")).toBe("false");
    expect(first.searchParams.get("ps")).toBe("500");
  });

  it("reads the gate and fails without leaking the token", async () => {
    const good: Fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ projectStatus: { status: "OK", conditions: [] } }),
    });
    expect(
      await new SonarApi({ token: "t", fetch: good }).qualityGate({ projectKey: "p" }),
    ).toEqual({ status: "OK", conditions: [] });
    const bad: Fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const error = await new SonarApi({ token: "topsecret", fetch: bad })
      .qualityGate({ projectKey: "p" })
      .catch((e: Error) => e);
    expect((error as Error).message).toContain("401");
    expect((error as Error).message).not.toContain("topsecret");
    expect(
      () => new SonarApi({ token: "", fetch: good, tokenVariable: "SONARQUBE_TOKEN" }),
    ).toThrow("SONARQUBE_TOKEN");
    expect(new SonarApi({ token: "t", fetch: good, baseUrl: "https://x.example/" })).toBeDefined();
  });
});

describe("shape checks", () => {
  it("rejects wrong shapes", () => {
    expect(() => parseGate(null)).toThrow();
    expect(() => parseGate({ status: "OK", conditions: "x" })).toThrow();
    expect(() => parseGate({ status: "OK", conditions: [{ status: "OK" }] })).toThrow();
    expect(() => parseGate({ status: "OK", conditions: [1] })).toThrow();
    expect(() => parseIssuePage({})).toThrow();
    expect(() => parseIssuePage({ issues: [1] })).toThrow();
    expect(() => parseIssuePage({ issues: [{ key: "k" }] })).toThrow();
    expect(() => parseCoverage({})).toThrow();
    expect(() => parseCoverage({ files: [1] })).toThrow();
    expect(parseIssuePage({ issues: [], total: 4 }).total).toBe(4);
  });
});

function fake(
  offered: string[],
  onCall?: (name: string) => unknown,
): McpTransport & { calls: string[]; closed: boolean } {
  const state = { calls: [] as string[], closed: false };
  return Object.assign(state, {
    async request(method: string, params: Record<string, unknown>) {
      if (method === "tools/list") {
        return params.cursor === undefined
          ? { tools: offered.slice(0, 1).map((name) => ({ name })), nextCursor: "2" }
          : { tools: offered.slice(1).map((name) => ({ name })) };
      }
      if (method === "initialize") return {};
      const name = params.name as string;
      state.calls.push(name);
      return onCall?.(name) ?? { content: [{ type: "text", text: "{}" }] };
    },
    notify() {},
    async close() {
      state.closed = true;
    },
  });
}

describe("SonarMcpClient", () => {
  it("reads the paged tool list first and names a missing tool", async () => {
    const transport = fake([SONAR_TOOLS.qualityGate, SONAR_TOOLS.issues]);
    const client = await SonarMcpClient.connect(transport);
    expect(client.tools).toEqual([SONAR_TOOLS.qualityGate, SONAR_TOOLS.issues]);
    const part = await client.architecture({ projectKey: "p" });
    expect(part).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining(SONAR_TOOLS.architecture),
    });
    expect(transport.calls).toEqual([]);
    await client.close();
    expect(transport.closed).toBe(true);
  });

  it("pages issues and passes the pull request", async () => {
    let page = 0;
    const transport = fake([SONAR_TOOLS.issues], () => {
      page++;
      const issues = Array.from({ length: page === 1 ? 500 : 1 }, (_, i) => ({
        key: `${page}-${i}`,
        rule: "r",
        message: "m",
      }));
      return { content: [{ type: "text", text: JSON.stringify({ issues }) }] };
    });
    const client = await SonarMcpClient.connect(transport);
    const part = await client.issues({ projectKey: "p", pullRequest: "1" });
    expect(part.status === "ok" && part.data.length).toBe(501);
  });

  it("turns tool errors and bad content into unavailable", async () => {
    const all = Object.values(SONAR_TOOLS);
    const mode = { current: "error" };
    const transport = fake(all, () =>
      mode.current === "error"
        ? { isError: true, content: [{ type: "text", text: "boom" }] }
        : { nothing: 1 },
    );
    const client = await SonarMcpClient.connect(transport);
    expect(await client.qualityGate({ projectKey: "p" })).toEqual({
      status: "unavailable",
      reason: `${SONAR_TOOLS.qualityGate}: ${SONAR_TOOLS.qualityGate} refused the call: boom`,
    });
    mode.current = "shape";
    expect((await client.coverage({ projectKey: "p", maxCoverage: 50 })).status).toBe(
      "unavailable",
    );
    expect((await client.upstreamCallFlow()).status).toBe("unavailable");
    expect((await client.downstreamCallFlow({ a: 1 })).status).toBe("unavailable");
    expect((await client.references()).status).toBe("unavailable");
  });

  it("parses the real answers of the live server", async () => {
    const server = fakeMcp();
    const client = await SonarMcpClient.connect(server);
    const gate = await client.qualityGate({ projectKey: "org_project", pullRequest: "3" });
    expect(gate).toMatchObject({ status: "ok", data: { status: "OK" } });
    expect(gate.status === "ok" && gate.data.conditions[1]).toEqual({
      metric: "new_coverage",
      status: "OK",
      actual: "93.3",
      threshold: "80",
    });
    const issues = await client.issues({ projectKey: "org_project", pullRequest: "3" });
    expect(issues.status === "ok" && issues.data).toEqual([
      {
        key: "AaKB1nSNKcMxPPljPgmg",
        rule: "shell:S7688",
        severity: "MAJOR",
        component: { untrusted: true, text: "org_project:scripts/prime-maven.sh" },
        line: 28,
        message: { untrusted: true, text: expect.stringContaining("Use '[['") },
      },
    ]);
    const coverage = await client.coverage({ projectKey: "org_project", maxCoverage: 80 });
    expect(coverage.status === "ok" && coverage.data.map((f) => f.coverage)).toEqual([0, 87.5]);
    // Everything the client sent passed the schema check of the fixture.
    expect(server.calls.map((c) => c.name)).toEqual([
      SONAR_TOOLS.qualityGate,
      SONAR_TOOLS.issues,
      SONAR_TOOLS.coverage,
    ]);
  });

  it("sends only arguments the tool's inputSchema allows", async () => {
    const server = fakeMcp({
      extra: Object.fromEntries(
        [
          SONAR_TOOLS.architecture,
          SONAR_TOOLS.guidelines,
          SONAR_TOOLS.upstreamCallFlow,
          SONAR_TOOLS.downstreamCallFlow,
          SONAR_TOOLS.references,
        ].map((n) => [n, `text of ${n}`]),
      ),
    });
    const client = await SonarMcpClient.connect(server);
    const target = { projectKey: "org_project", pullRequest: "3" };
    const parts = [
      await client.qualityGate(target),
      await client.qualityGate({ projectKey: "org_project" }),
      await client.issues(target),
      await client.issues({ projectKey: "org_project" }),
      await client.coverage({ ...target, maxCoverage: 50 }),
      await client.coverage({ projectKey: "org_project" }),
    ];
    expect(parts.map((p) => p.status)).toEqual(["ok", "ok", "ok", "ok", "ok", "ok"]);
    const fixture = loadMcpFixture();
    for (const call of server.calls) {
      const tool = fixture.tools.find((t) => t.name === call.name);
      expect(tool, call.name).toBeDefined();
      expect(schemaProblems(tool?.inputSchema ?? {}, call.args), call.name).toEqual([]);
    }
    expect(server.calls[2]?.args).toMatchObject({
      projects: ["org_project"],
      pullRequest: "3",
      issueStatuses: ["OPEN", "CONFIRMED"],
      p: 1,
      ps: 500,
    });
    expect(server.calls[2]?.args).not.toHaveProperty("pullRequestId");
    // A wrong name fails the check: this is what the live server did with pullRequestId.
    const schema = fixture.tools[0]?.inputSchema ?? {};
    expect(schemaProblems(schema, { pullRequestId: "3" })).toEqual([
      "unknown argument pullRequestId",
    ]);
    expect(schemaProblems(schema, { p: "1", projects: "x", issueStatuses: ["DONE"] })).toHaveLength(
      3,
    );
    expect(schemaProblems(fixture.tools[2]?.inputSchema ?? {}, {})).toEqual([
      "missing argument projectKey",
    ]);
    // Tools never seen answering: the answer stays text, marked untrusted, whatever it holds.
    expect(await client.architecture({ any: 1 })).toEqual({
      status: "ok",
      data: { untrusted: true, text: `text of ${SONAR_TOOLS.architecture}` },
    });
    expect((await client.guidelines()).status).toBe("ok");
    expect((await client.upstreamCallFlow()).status).toBe("ok");
    expect((await client.downstreamCallFlow()).status).toBe("ok");
    expect((await client.references()).status).toBe("ok");
  });

  it("names a refused input and an unknown tool as the reason", async () => {
    const refused = await SonarMcpClient.connect(fakeMcp({ refuse: [SONAR_TOOLS.issues] }));
    const a = await refused.issues({ projectKey: "p" });
    expect(a).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("unrecognized key"),
    });
    const unknown = await SonarMcpClient.connect(fakeMcp({ unknown: [SONAR_TOOLS.coverage] }));
    const b = await unknown.coverage({ projectKey: "p" });
    expect(b).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("Unknown tool"),
    });
    const missing = await SonarMcpClient.connect(fakeMcp({ without: [SONAR_TOOLS.coverage] }));
    expect(await missing.coverage({ projectKey: "p" })).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("not offered"),
    });
  });

  it("fails to connect when tools/list has the wrong shape", async () => {
    const transport: McpTransport = {
      request: async (method) => (method === "tools/list" ? { nope: 1 } : {}),
      notify() {},
      close: async () => {},
    };
    await expect(SonarMcpClient.connect(transport)).rejects.toThrow("tools list");
  });
});

describe("stdio transport", () => {
  /** A fake child process: answers each request line from `reply`. */
  function child(reply: (message: Record<string, unknown>) => string | undefined) {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const proc = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      kill: () => proc.emit("close"),
    });
    let buffer = "";
    stdin.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, at)) as Record<string, unknown>;
        buffer = buffer.slice(at + 1);
        const out = reply(message);
        if (out !== undefined) stdout.write(`${out}\n`);
      }
    });
    stdin.on("end", () => proc.emit("close"));
    return proc;
  }

  it("matches answers to requests, reports errors and closes on stdin end", async () => {
    const proc = child((m) =>
      m.id === undefined
        ? undefined
        : m.method === "fail"
          ? JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { message: "bad" } })
          : `noise\n${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { echoed: m.method } })}`,
    );
    const transport = createStdioTransport({
      command: "x",
      args: [],
      env: {},
      spawnFn: (() => proc) as never,
    });
    expect(await transport.request("ping", {})).toEqual({ echoed: "ping" });
    await expect(transport.request("fail", {})).rejects.toThrow("MCP error: bad");
    transport.notify("note");
    await transport.close();
    await transport.close();
    await expect(transport.request("late", {})).rejects.toThrow("closed");
  });

  it("turns a broken stdin pipe into rejected requests, also in close()", async () => {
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
    const transport = createStdioTransport({
      command: "x",
      args: [],
      env: {},
      spawnFn: (() => proc) as never,
    });
    await expect(transport.request("ping", {})).rejects.toThrow("MCP server input failed");
    await expect(transport.request("again", {})).rejects.toThrow("closed");
    await transport.close();
  });

  it("does not throw from close() when the pipe breaks while ending", async () => {
    const proc = Object.assign(new EventEmitter(), {
      stdin: new Writable({
        final(done) {
          done(Object.assign(new Error("end EPIPE"), { code: "EPIPE" }));
        },
        write(_chunk, _encoding, done) {
          done();
        },
      }),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => proc.emit("close"),
    });
    const transport = createStdioTransport({
      command: "x",
      args: [],
      env: {},
      spawnFn: (() => proc) as never,
    });
    await expect(transport.close()).resolves.toBeUndefined();
    await expect(transport.request("late", {})).rejects.toThrow("closed");
  });

  it("times out a silent server", async () => {
    const proc = child(() => undefined);
    const transport = createStdioTransport({
      command: "x",
      args: [],
      env: {},
      timeoutMs: 20,
      spawnFn: (() => proc) as never,
    });
    await expect(transport.request("slow", {})).rejects.toThrow("timed out");
    await transport.close();
  });

  it("passes variable names, never values, on the docker command line", () => {
    const args = sonarDockerArgs();
    expect(args).toEqual([
      "run",
      "-i",
      "--rm",
      "--init",
      "-e",
      "SONARQUBE_TOKEN",
      "-e",
      "SONARQUBE_ORG",
      "-e",
      "SONARQUBE_URL",
      "mcp/sonarqube",
    ]);
    expect(() => dockerTransport({ SONARQUBE_ORG: "o", SONARQUBE_URL: "u" })).toThrow(
      "SONARQUBE_TOKEN is not set",
    );
  });
});
