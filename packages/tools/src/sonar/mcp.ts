/**
 * SonarQube MCP client over stdio (newline-delimited JSON-RPC 2.0), with typed wrappers for the
 * tools the crew uses. The tool list is read first; a tool the server does not offer for this
 * organization makes that part `unavailable` with the reason, and the night goes on. Every answer is
 * checked for its shape at run time; a wrong shape is `unavailable` too.
 *
 * Omega's `McpStdioClient` was not used: it hands the child only a minimal environment, and the
 * `docker run -e NAME` form needs the variables in the docker client's own environment (see
 * docs/deviations.md).
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { systemProgram } from "@sunset-shift/core";
import {
  type FileCoverage,
  isRecord,
  MAX_PAGES,
  ok,
  PAGE_SIZE,
  type Part,
  parseCoverage,
  parseGate,
  parseIssuePage,
  type QualityGate,
  type SonarIssue,
  type Target,
  type Untrusted,
  unavailable,
  untrusted,
} from "./types.js";

export interface McpTransport {
  /** Sends a request and resolves with its `result`; rejects on an error answer or a timeout. */
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  notify(method: string, params?: Record<string, unknown>): void;
  close(): Promise<void>;
}

/** The server answers after about 6 seconds; 60 s leaves room without stalling the night. */
export const MCP_REQUEST_TIMEOUT_MS = 60_000;
/** One line of server output above this is refused; real answers are far smaller. */
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const CLOSE_GRACE_MS = 3_000;
/** A reason keeps this many characters of the server's text. */
const MAX_REASON_CHARS = 300;

/** Variables passed to the container with `-e NAME`, so no value is on the command line. */
export const SONAR_MCP_VARIABLES = ["SONARQUBE_TOKEN", "SONARQUBE_ORG", "SONARQUBE_URL"] as const;

export function sonarDockerArgs(variables: readonly string[] = SONAR_MCP_VARIABLES): string[] {
  return [
    "run",
    "-i",
    "--rm",
    "--init",
    ...variables.flatMap((name) => ["-e", name]),
    "mcp/sonarqube",
  ];
}

export interface StdioOptions {
  command: string;
  args: readonly string[];
  /** Child environment; the secrets named by `-e` come from here. */
  env: Readonly<Record<string, string>>;
  timeoutMs?: number;
  /** Tests inject a fake process. */
  spawnFn?: typeof spawn;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export function createStdioTransport(options: StdioOptions): McpTransport {
  const spawnFn = options.spawnFn ?? spawn;
  const child: ChildProcessWithoutNullStreams = spawnFn(options.command, [...options.args], {
    env: { ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let buffer = "";
  let closed = false;
  const failAll = (error: Error): void => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      pending.delete(id);
    }
  };
  child.stdout.setEncoding("utf8");
  // Drained so the child never blocks on a full pipe; its text may hold secrets and is dropped.
  child.stderr.resume();
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > MAX_LINE_BYTES) {
      failAll(new Error("MCP server output line is too large"));
      child.kill();
      return;
    }
    let at = buffer.indexOf("\n");
    while (at >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line !== "") handleLine(line);
      at = buffer.indexOf("\n");
    }
  });
  const handleLine = (line: string): void => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return; // not JSON-RPC; ignored
    }
    if (!isRecord(message) || typeof message.id !== "number") return;
    const entry = pending.get(message.id);
    if (entry === undefined) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (isRecord(message.error)) {
      const text = typeof message.error.message === "string" ? message.error.message : "error";
      entry.reject(new Error(`MCP error: ${text}`));
    } else entry.resolve(message.result);
  };
  child.on("error", (error) => failAll(new Error(`MCP server did not start: ${error.message}`)));
  child.on("close", () => {
    closed = true;
    failAll(new Error("MCP server closed"));
  });
  // A server that exits at once (missing image, daemon down) breaks the pipe: EPIPE arrives here, not
  // as an uncaught exception. Every waiting request is rejected and the child is stopped.
  let inputBroken = false;
  child.stdin.on("error", (error) => {
    inputBroken = true;
    failAll(new Error(`MCP server input failed: ${error.message}`));
    child.kill();
  });
  const write = (payload: Record<string, unknown>): void => {
    if (closed || inputBroken || !child.stdin.writable) throw new Error("MCP server closed");
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...payload })}\n`);
  };
  return {
    request(method, params) {
      return new Promise((resolvePromise, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP ${method} timed out`));
        }, options.timeoutMs ?? MCP_REQUEST_TIMEOUT_MS);
        pending.set(id, { resolve: resolvePromise, reject, timer });
        try {
          write({ id, method, params });
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error as Error);
        }
      });
    },
    notify(method, params) {
      write({ method, ...(params === undefined ? {} : { params }) });
    },
    close() {
      return new Promise((resolvePromise) => {
        if (closed) {
          resolvePromise();
          return;
        }
        const timer = setTimeout(() => child.kill(), CLOSE_GRACE_MS);
        child.once("close", () => {
          clearTimeout(timer);
          resolvePromise();
        });
        try {
          child.stdin.end(); // the server stops when stdin closes; a broken pipe is handled above
        } catch {
          child.kill();
        }
      });
    },
  };
}

/** Tool names this client asks for. Architecture, guidelines, call flow and references are not offered to every organization. */
export const SONAR_TOOLS = {
  issues: "search_sonar_issues_in_projects",
  qualityGate: "get_project_quality_gate_status",
  architecture: "get_current_architecture",
  guidelines: "get_guidelines",
  upstreamCallFlow: "get_upstream_call_flow",
  downstreamCallFlow: "get_downstream_call_flow",
  references: "get_references",
  coverage: "search_files_by_coverage",
} as const;

const CLIENT_INFO = { name: "sunset-shift-scout", version: "0.0.0" };

export class SonarMcpClient {
  private constructor(
    private readonly transport: McpTransport,
    /** Names the server offers, sorted. */
    readonly tools: readonly string[],
  ) {}

  /** Initializes the session and asks for the tool list. Throws when the server is not reachable. */
  static async connect(transport: McpTransport): Promise<SonarMcpClient> {
    await transport.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    transport.notify("notifications/initialized");
    const names: string[] = [];
    let cursor: string | undefined;
    // The list is paged; 20 pages is far more than any server has.
    for (let page = 0; page < 20; page++) {
      const result = await transport.request("tools/list", cursor === undefined ? {} : { cursor });
      if (!isRecord(result) || !Array.isArray(result.tools))
        throw new Error("MCP tools/list answer has no tools list");
      for (const tool of result.tools) {
        if (isRecord(tool) && typeof tool.name === "string") names.push(tool.name);
      }
      cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
      if (cursor === undefined) break;
    }
    return new SonarMcpClient(
      transport,
      [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  }

  close(): Promise<void> {
    return this.transport.close();
  }

  has(tool: string): boolean {
    return this.tools.includes(tool);
  }

  /** Calls a tool and returns its text answer. Throws when the tool reports an error. */
  private async text(tool: string, args: Record<string, unknown>): Promise<string> {
    const result = await this.transport.request("tools/call", { name: tool, arguments: args });
    if (!isRecord(result) || !Array.isArray(result.content))
      throw new Error(`${tool} answer has no content`);
    const parts: string[] = [];
    for (const item of result.content) {
      if (isRecord(item) && item.type === "text" && typeof item.text === "string")
        parts.push(item.text);
    }
    const text = parts.join("\n");
    // A refused input arrives as a result with isError and a text; the text is the reason.
    if (result.isError === true)
      throw new Error(`${tool} refused the call: ${text.slice(0, MAX_REASON_CHARS)}`);
    return text;
  }

  private async json(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const text = await this.text(tool, args);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${tool} answer is not JSON`);
    }
  }

  private async part<T>(tool: string, read: () => Promise<T>): Promise<Part<T>> {
    if (!this.has(tool))
      return unavailable(`tool ${tool} is not offered by the server for this organization`);
    try {
      return ok(await read());
    } catch (error) {
      return unavailable(`${tool}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  qualityGate(target: Target): Promise<Part<QualityGate>> {
    return this.part(SONAR_TOOLS.qualityGate, async () =>
      parseGate(
        await this.json(SONAR_TOOLS.qualityGate, {
          projectKey: target.projectKey,
          ...(target.pullRequest === undefined ? {} : { pullRequest: target.pullRequest }),
        }),
      ),
    );
  }

  issues(target: Target): Promise<Part<SonarIssue[]>> {
    return this.part(SONAR_TOOLS.issues, async () => {
      const out: SonarIssue[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const answer = parseIssuePage(
          await this.json(SONAR_TOOLS.issues, {
            projects: [target.projectKey],
            ...(target.pullRequest === undefined ? {} : { pullRequest: target.pullRequest }),
            // Open work only; the Web API call below asks for `resolved=false`.
            issueStatuses: ["OPEN", "CONFIRMED"],
            p: page,
            ps: PAGE_SIZE,
          }),
        );
        out.push(...answer.issues);
        if (answer.issues.length < PAGE_SIZE) break;
        if (answer.total !== undefined && out.length >= answer.total) break;
      }
      return out;
    });
  }

  coverage(target: Target & { maxCoverage?: number }): Promise<Part<FileCoverage[]>> {
    return this.part(SONAR_TOOLS.coverage, async () =>
      parseCoverage(
        await this.json(SONAR_TOOLS.coverage, {
          projectKey: target.projectKey,
          ...(target.pullRequest === undefined ? {} : { pullRequest: target.pullRequest }),
          ...(target.maxCoverage === undefined ? {} : { maxCoverage: target.maxCoverage }),
          // Worst files come first; one page of the most that the tool allows is enough.
          pageIndex: 1,
          pageSize: PAGE_SIZE,
        }),
      ),
    );
  }

  /*
   * The five tools below were never seen answering for this organization, so neither their
   * arguments nor their answers are given a shape here: the caller passes the arguments from the
   * tool's own `inputSchema`, and the answer is kept as untrusted text.
   */
  architecture(args: Record<string, unknown> = {}): Promise<Part<Untrusted>> {
    return this.textPart(SONAR_TOOLS.architecture, args);
  }

  guidelines(args: Record<string, unknown> = {}): Promise<Part<Untrusted>> {
    return this.textPart(SONAR_TOOLS.guidelines, args);
  }

  upstreamCallFlow(args: Record<string, unknown> = {}): Promise<Part<Untrusted>> {
    return this.textPart(SONAR_TOOLS.upstreamCallFlow, args);
  }

  downstreamCallFlow(args: Record<string, unknown> = {}): Promise<Part<Untrusted>> {
    return this.textPart(SONAR_TOOLS.downstreamCallFlow, args);
  }

  references(args: Record<string, unknown> = {}): Promise<Part<Untrusted>> {
    return this.textPart(SONAR_TOOLS.references, args);
  }

  private textPart(tool: string, args: Record<string, unknown>): Promise<Part<Untrusted>> {
    return this.part(tool, async () => untrusted(await this.text(tool, args)));
  }
}

/** Starts the Docker image with the three variables from `env`. A missing variable is named, never printed. */
export function dockerTransport(env: Readonly<Record<string, string | undefined>>): McpTransport {
  const child: Record<string, string> = {};
  for (const name of SONAR_MCP_VARIABLES) {
    const value = env[name];
    if (value === undefined || value === "") throw new Error(`${name} is not set`);
    child[name] = value;
  }
  for (const name of ["PATH", "HOME", "DOCKER_HOST"]) {
    const value = env[name];
    if (value !== undefined) child[name] = value;
  }
  return createStdioTransport({
    command: systemProgram("docker"),
    args: sonarDockerArgs(),
    env: child,
  });
}
