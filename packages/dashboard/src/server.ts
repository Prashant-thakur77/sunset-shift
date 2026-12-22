/**
 * The Night Control server. It reads a night's stored files and serves one page. The only write is
 * `POST /api/approvals/<id>`, which goes through the `packages/core` approvals and needs a bearer
 * token. It uses Node built-ins only and binds to localhost unless told otherwise.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendEvent,
  appendJsonLine,
  approvalStorePath,
  type CrewEvent,
  plainLines,
  resolveApproval,
  runDir,
  sunsetPath,
} from "@sunset-shift/core";
import {
  buildNightView,
  EPOCH_PATTERN,
  listEpochs,
  redactDeep,
  redactText,
  type ShiftWindow,
} from "./night.js";

/** Request bodies larger than this are refused. */
export const MAX_BODY_BYTES = 16 * 1024;
const REASON_MAX = 1_000;
/** One read of `events.jsonl` while tailing; 64 KiB holds many events and bounds the buffer. */
const READ_CHUNK_BYTES = 64 * 1024;

export interface DashboardOptions {
  /** The directory that holds `<epoch>/`. */
  runsDir: string;
  host?: string;
  /** 0 picks a free port. */
  port: number;
  /** Without a token the approval route answers 404. */
  approvalToken?: string;
  /** `DASHBOARD_PUBLIC_URL`: its host is accepted as `Host` and its origin as `Origin`, besides loopback. */
  publicUrl?: string;
  budgetDir?: string;
  eolFile?: string;
  capUsd?: number;
  /** The night's window from `config/nightly.json`, for the shift's hours. */
  window?: ShiftWindow;
  approvalStore?: string;
  publicDir?: string;
  /** Milliseconds between comment lines on an event stream; 15 000 unless a test says otherwise. */
  keepAliveMs?: number;
  /** Milliseconds between looks at `events.jsonl` for new lines. */
  pollMs?: number;
  /** Receives every event the dashboard records. Default: the run directory or `dashboard.jsonl`. */
  onEvent?: (event: CrewEvent) => void;
}

export interface Dashboard {
  port: number;
  host: string;
  url: string;
  close(): Promise<void>;
}

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const DEFAULT_EOL = fileURLToPath(new URL("../../../config/eol.json", import.meta.url));

/** Browser files that `tsc -p tsconfig.public.json` writes; a fresh checkout lacks them. */
const BROWSER_BUILD_FILES = new Set(["/app.js", "/logic.js"]);

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function send(
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  type: string,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(body),
    ...extra,
  });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, JSON.stringify(value), "application/json; charset=utf-8", {
    "Cache-Control": "no-store",
  });
}

function digest(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

/** Compares two secrets in constant time, whatever their lengths. */
export function tokenMatches(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

/** The complete, newline-ended lines of a file, numbered from 1. A torn last line is left out. */
export function numberedLines(file: string): { id: number; line: string }[] {
  if (!existsSync(file)) return [];
  const pieces = readFileSync(file, "utf8").split("\n");
  pieces.pop();
  return pieces.map((line, i) => ({ id: i + 1, line }));
}

function parseObject(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One log entry as the page gets it: the event with local paths hidden, and `plain`, its line of
 * `night-shift.log` (lines joined by a newline), or null for a quiet kind.
 */
export function presentEvent(event: Record<string, unknown>): {
  event: Record<string, unknown>;
  plain: string | null;
} {
  let lines: string[] = [];
  if (typeof event.kind === "string" && typeof event.ts === "string") {
    try {
      lines = plainLines(event as unknown as CrewEvent, "UTC");
    } catch {
      // A malformed event has no plain line; it still shows among every event.
      lines = [];
    }
  }
  return {
    event: redactDeep(event),
    plain: lines.length === 0 ? null : redactText(lines.join("\n")),
  };
}

/**
 * Tails `file` for one client. Each look opens the file, reads what is new and closes it, so a
 * client never holds more than one file handle. The event id is the line number. Lines up to
 * `afterId` are skipped (a reconnect). Returns a function that stops the tail.
 */
export function tailEvents(
  file: string,
  afterId: number,
  write: (chunk: string) => void,
  pollMs: number,
  keepAliveMs: number,
): () => void {
  let offset = 0;
  let line = 0;
  let pending = Buffer.alloc(0);
  const look = () => {
    if (!existsSync(file)) return;
    const fd = openSync(file, "r");
    try {
      const chunk = Buffer.alloc(READ_CHUNK_BYTES);
      for (;;) {
        const read = readSync(fd, chunk, 0, chunk.length, offset);
        if (read === 0) break;
        offset += read;
        pending = Buffer.concat([pending, chunk.subarray(0, read)]);
        let newline = pending.indexOf(0x0a);
        while (newline !== -1) {
          line += 1;
          const text = pending.subarray(0, newline).toString("utf8");
          pending = pending.subarray(newline + 1);
          const event = line > afterId ? parseObject(text) : undefined;
          if (event !== undefined)
            write(`id: ${line}\ndata: ${JSON.stringify(presentEvent(event))}\n\n`);
          newline = pending.indexOf(0x0a);
        }
      }
    } finally {
      closeSync(fd);
    }
  };
  look();
  const poll = setInterval(look, pollMs);
  const keepAlive = setInterval(() => write(": keep-alive\n\n"), keepAliveMs);
  return () => {
    clearInterval(poll);
    clearInterval(keepAlive);
  };
}

function readBody(req: IncomingMessage): Promise<string | "too_large"> {
  return new Promise((done, fail) => {
    const declared = Number(req.headers["content-length"] ?? "0");
    if (declared > MAX_BODY_BYTES) {
      done("too_large");
      return;
    }
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (part: Buffer) => {
      size += part.length;
      if (size > MAX_BODY_BYTES) {
        parts.length = 0;
        done("too_large");
        return;
      }
      if (size <= MAX_BODY_BYTES) parts.push(part);
    });
    req.on("end", () => done(Buffer.concat(parts).toString("utf8")));
    req.on("error", fail);
  });
}

/** Resolves a URL path to a file inside `publicDir`, or null when it leaves it or is not served. */
export function resolvePublic(publicDir: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  if (decoded.split("/").includes("..")) return null;
  const root = resolve(publicDir);
  const target = resolve(root, `.${decoded === "/" ? "/index.html" : decoded}`);
  if (!target.startsWith(root + sep)) return null;
  if (!existsSync(target) || !statSync(target).isFile()) return null;
  // A symbolic link must not lead out of the directory either.
  const real = realpathSync(target);
  if (!real.startsWith(realpathSync(root) + sep)) return null;
  return CONTENT_TYPES[real.slice(real.lastIndexOf("."))] === undefined ? null : real;
}

export async function startDashboard(options: DashboardOptions): Promise<Dashboard> {
  const host = options.host ?? "127.0.0.1";
  const publicDir = options.publicDir ?? PUBLIC_DIR;
  const sources = {
    runsDir: options.runsDir,
    budgetDir: options.budgetDir ?? sunsetPath(["budget"]),
    eolFile: options.eolFile ?? DEFAULT_EOL,
    approvalStore: options.approvalStore ?? approvalStorePath(),
    ...(options.capUsd === undefined ? {} : { capUsd: options.capUsd }),
    ...(options.window === undefined ? {} : { window: options.window }),
  };
  const keepAliveMs = options.keepAliveMs ?? 15_000;
  const pollMs = options.pollMs ?? 500;

  const record = (epoch: string | undefined, kind: string, data: CrewEvent["data"]): void => {
    const event: CrewEvent = {
      ts: new Date().toISOString(),
      epoch: epoch ?? new Date().toISOString().slice(0, 10),
      agent: "controller",
      kind,
      ...(data === undefined ? {} : { data }),
    };
    if (options.onEvent !== undefined) options.onEvent(event);
    else if (epoch !== undefined && existsSync(runDir(options.runsDir, epoch)))
      appendEvent(runDir(options.runsDir, epoch), event);
    else appendJsonLine(join(options.runsDir, "dashboard.jsonl"), event);
  };

  async function approve(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const token = options.approvalToken;
    if (token === undefined || token === "") return sendJson(res, 404, { error: "not found" });
    const header = req.headers.authorization ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!tokenMatches(given, token)) {
      record(undefined, "dashboard_approval_unauthorized", { approval: id });
      return sendJson(res, 401, { error: "unauthorized" });
    }
    const body = await readBody(req);
    if (body === "too_large") {
      record(undefined, "dashboard_request_refused", { reason: "body_too_large", approval: id });
      res.setHeader("Connection", "close");
      return sendJson(res, 413, { error: "body too large" });
    }
    const parsed = parseObject(body);
    const decision = parsed?.decision;
    const reason = parsed?.reason;
    if (
      (decision !== "approve" && decision !== "reject") ||
      (reason !== undefined && (typeof reason !== "string" || reason.length > REASON_MAX))
    ) {
      record(undefined, "dashboard_request_refused", { reason: "bad_body", approval: id });
      return sendJson(res, 400, { error: "expected {decision: approve|reject, reason?: string}" });
    }
    try {
      const result = await resolveApproval(sources.approvalStore, id, {
        approved: decision === "approve",
        reviewerId: "dashboard",
        ...(reason === undefined ? {} : { reason }),
      });
      const meta = result.request.metadata ?? {};
      const epoch = typeof meta.epoch === "string" ? meta.epoch : result.request.runId;
      record(
        epoch !== undefined && EPOCH_PATTERN.test(epoch) ? epoch : undefined,
        "approval_decided",
        {
          approval: id,
          decision,
        },
      );
      return sendJson(res, 200, { id, status: result.request.status });
    } catch {
      // The store's message may carry request details; the answer and the event name only the id.
      record(undefined, "dashboard_approval_failed", { approval: id, decision });
      return sendJson(res, 404, { error: "approval not found or already decided" });
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(path);
    if (approvalMatch !== null) {
      if (method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
      return approve(req, res, decodeURIComponent(approvalMatch[1] ?? ""));
    }
    if (method !== "GET" && method !== "HEAD")
      return sendJson(res, 405, { error: "method not allowed" });
    if (path === "/api/nights") return sendJson(res, 200, { epochs: listEpochs(options.runsDir) });
    const nightMatch = /^\/api\/night\/([^/]+)(\/events|\/log)?$/.exec(path);
    if (nightMatch !== null) {
      const epoch = nightMatch[1] ?? "";
      if (!EPOCH_PATTERN.test(epoch) || !existsSync(runDir(options.runsDir, epoch)))
        return sendJson(res, 404, { error: "no such night" });
      const file = join(runDir(options.runsDir, epoch), "events.jsonl");
      if (nightMatch[2] === undefined)
        return sendJson(res, 200, await buildNightView(epoch, sources));
      if (nightMatch[2] === "/log") {
        const events = numberedLines(file).flatMap(({ id, line }) => {
          const event = parseObject(line);
          return event === undefined ? [] : [{ id, ...presentEvent(event) }];
        });
        return sendJson(res, 200, { events });
      }
      const last = Number(req.headers["last-event-id"] ?? "0");
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      const stop = tailEvents(
        file,
        Number.isInteger(last) && last > 0 ? last : 0,
        (chunk) => res.write(chunk),
        pollMs,
        keepAliveMs,
      );
      res.on("close", stop);
      return;
    }
    if (path.startsWith("/api/")) return sendJson(res, 404, { error: "not found" });
    const file = resolvePublic(publicDir, path);
    if (file === null) {
      if (BROWSER_BUILD_FILES.has(path)) {
        record(undefined, "dashboard_browser_files_missing", { path });
        return send(
          res,
          404,
          `${path} is not built. Run: tsc -p packages/dashboard/tsconfig.public.json (or pnpm build)\n`,
          "text/plain; charset=utf-8",
        );
      }
      return sendJson(res, 404, { error: "not found" });
    }
    const type = CONTENT_TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream";
    send(res, 200, readFileSync(file), type, { "Cache-Control": "no-cache" });
  }

  let boundPort = options.port;
  // The public address, when set, is validated by `packages/core` before it reaches here.
  const publicLocation = (): { host: string; origin: string } | undefined => {
    if (options.publicUrl === undefined) return undefined;
    const url = new URL(options.publicUrl);
    return { host: url.host.toLowerCase(), origin: url.origin.toLowerCase() };
  };
  const publicAddress = publicLocation();
  /** The `Host` values this server answers to: loopback names and the configured host, each with the bound port, and the public host. */
  const allowedHosts = (): Set<string> =>
    new Set([
      `127.0.0.1:${boundPort}`,
      `localhost:${boundPort}`,
      `[::1]:${boundPort}`,
      `${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${boundPort}`,
      ...(publicAddress === undefined ? [] : [publicAddress.host]),
    ]);

  /** Refuses a foreign `Host` (DNS rebinding) or a cross-origin `Origin`. Returns true when it answered. */
  const refuseForeign = (req: IncomingMessage, res: ServerResponse): boolean => {
    const given = req.headers.host?.toLowerCase();
    if (given === undefined || !allowedHosts().has(given)) {
      record(undefined, "dashboard_request_refused", { reason: "bad_host" });
      sendJson(res, 421, { error: "misdirected request" });
      return true;
    }
    const origin = req.headers.origin?.toLowerCase();
    // Plain http is the same origin only on a loopback name; the public host takes only its https origin.
    const loopbackHosts = [
      `127.0.0.1:${boundPort}`,
      `localhost:${boundPort}`,
      `[::1]:${boundPort}`,
    ];
    const sameOrigin = loopbackHosts.includes(given) && origin === `http://${given}`;
    const publicOrigin =
      origin !== undefined &&
      publicAddress !== undefined &&
      given === publicAddress.host &&
      origin === publicAddress.origin;
    if (origin !== undefined && !sameOrigin && !publicOrigin) {
      record(undefined, "dashboard_request_refused", { reason: "bad_origin" });
      sendJson(res, 403, { error: "cross-origin request refused" });
      return true;
    }
    return false;
  };

  const server: Server = createServer((req, res) => {
    if (refuseForeign(req, res)) return;
    route(req, res).catch(() => {
      record(undefined, "dashboard_request_failed", { method: req.method ?? "", path: "api" });
      if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      else res.end();
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port, host, done);
  });
  const port = (server.address() as AddressInfo).port;
  boundPort = port;
  return {
    port,
    host,
    url: `http://${host}:${port}/`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
