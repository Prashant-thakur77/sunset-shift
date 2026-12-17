/**
 * A fake SonarQube MCP server built from `fixtures/sonar-mcp.json`, which was cut from the live
 * server's answers. Every `tools/call` is checked against the `inputSchema` of the fixture, so an
 * argument the real server would refuse makes the call fail here too.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpTransport } from "../sonar/mcp.js";

const FIXTURE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "sonar-mcp.json",
);

type Json = Record<string, unknown>;

export interface McpFixture {
  tools: { name: string; inputSchema: Json }[];
  answers: Record<string, unknown>;
  refused: string;
  unknownTool: { code: number; message: string; data: string };
}

export const loadMcpFixture = (): McpFixture =>
  JSON.parse(readFileSync(FIXTURE, "utf8")) as McpFixture;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function checkValue(value: unknown, schema: Json, where: string, problems: string[]): void {
  const type = schema.type;
  if (type === "string" && typeof value !== "string") problems.push(`${where} must be a string`);
  else if (type === "number" && typeof value !== "number")
    problems.push(`${where} must be a number`);
  else if (type === "array") {
    if (!Array.isArray(value)) {
      problems.push(`${where} must be an array`);
      return;
    }
    const items = schema.items;
    if (isRecord(items)) {
      for (const [i, v] of value.entries()) checkValue(v, items, `${where}[${i}]`, problems);
    }
  }
  const allowed = schema.enum;
  if (Array.isArray(allowed) && !allowed.includes(value))
    problems.push(`${where} must be one of ${allowed.join(", ")}`);
}

/** Problems of `args` against an input schema: unknown names, missing required ones, wrong types. */
export function schemaProblems(schema: Json, args: Json): string[] {
  const problems: string[] = [];
  const properties = isRecord(schema.properties) ? schema.properties : {};
  for (const name of Object.keys(args)) {
    const property = properties[name];
    if (!isRecord(property)) {
      if (schema.additionalProperties === false) problems.push(`unknown argument ${name}`);
      continue;
    }
    checkValue(args[name], property, name, problems);
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const name of required) {
    if (typeof name === "string" && !(name in args)) problems.push(`missing argument ${name}`);
  }
  return problems;
}

export interface FakeMcp extends McpTransport {
  /** Every tool call: name and arguments, in order. */
  calls: { name: string; args: Json }[];
  closed: boolean;
}

export interface FakeMcpOptions {
  /** Tools to leave out of the list, as the server does for an organization without them. */
  without?: readonly string[];
  /** Replaces the answer of a tool. */
  answers?: Record<string, unknown>;
  /** Tools whose call answers `isError` with the fixture's refusal text. */
  refuse?: readonly string[];
  /** Tools that answer with the JSON-RPC error of an unknown tool though they are listed. */
  unknown?: readonly string[];
  /** Extra tool names the server offers; their schema accepts nothing, their answer is plain text. */
  extra?: Record<string, string>;
}

export function fakeMcp(options: FakeMcpOptions = {}): FakeMcp {
  const fixture = loadMcpFixture();
  const skipped = new Set(options.without ?? []);
  const state = { calls: [] as { name: string; args: Json }[], closed: false };
  const listed = [
    ...fixture.tools.filter((t) => !skipped.has(t.name)).map((t) => t.name),
    ...Object.keys(options.extra ?? {}).filter((name) => !skipped.has(name)),
  ];
  return Object.assign(state, {
    async request(method: string, params: Json): Promise<unknown> {
      if (method === "initialize") return { protocolVersion: "2025-06-18" };
      if (method === "tools/list") return { tools: listed.map((name) => ({ name })) };
      if (method !== "tools/call") throw new Error(`MCP error: unknown method ${method}`);
      const name = params.name as string;
      const args = (params.arguments ?? {}) as Json;
      state.calls.push({ name, args });
      if (options.unknown?.includes(name))
        throw new Error(`MCP error: ${fixture.unknownTool.message}`);
      const extra = options.extra?.[name];
      if (extra !== undefined && !skipped.has(name))
        return { content: [{ type: "text", text: extra }], isError: false };
      const tool = fixture.tools.find((t) => t.name === name);
      if (tool === undefined || skipped.has(name))
        throw new Error(`MCP error: ${fixture.unknownTool.message}`);
      const problems = schemaProblems(tool.inputSchema, args);
      if (problems.length > 0 || options.refuse?.includes(name)) {
        const text = problems.length > 0 ? problems.join("; ") : fixture.refused;
        return { content: [{ type: "text", text }], isError: true };
      }
      const answer = options.answers?.[name] ?? fixture.answers[name];
      const text = typeof answer === "string" ? answer : JSON.stringify(answer, null, 2);
      return { content: [{ type: "text", text }], isError: false };
    },
    notify() {},
    async close() {
      state.closed = true;
    },
  });
}

export const FIXTURE_DIR = join(dirname(FIXTURE));
