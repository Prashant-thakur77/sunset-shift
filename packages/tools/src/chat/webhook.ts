/**
 * The server for Slack's button presses. It listens on `127.0.0.1` unless given a host. A request
 * is refused, each kind with its own status and a `CrewEvent` `chat.refused`:
 *
 * | status | refusal |
 * | ------ | ------- |
 * | 405 | not `POST` |
 * | 404 | not the one path |
 * | 413 | body over 64 KiB, refused before more is read |
 * | 400 | headers, form or payload malformed; unknown action; `response_url` not allowed |
 * | 408 | timestamp older than 5 minutes or more than 1 minute ahead |
 * | 401 | wrong signature |
 * | 409 | this signature was delivered before (kept in a file, so a restart remembers) |
 * | 403 | user id not in `config/approvers.json` |
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import {
  appendEvent,
  appendJsonLine,
  type CrewContext,
  readJsonLines,
  sunsetPath,
} from "@sunset-shift/core";
import { type ChatOptions, replaceSlackMessage, subjectOf } from "./deliver.js";
import {
  APPROVE_ACTION,
  type ButtonPress,
  parseButtonPress,
  REJECT_ACTION,
  verifySlackSignature,
} from "./slack.js";
import { decideRequest } from "./use.js";

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_TIMESTAMP_AGE_MS = 5 * 60 * 1000;
export const MAX_TIMESTAMP_AHEAD_MS = 60 * 1000;
/** A delivery older than the timestamp window is refused anyway, so its signature need not be kept. */
const REPLAY_KEEP_MS = MAX_TIMESTAMP_AGE_MS + MAX_TIMESTAMP_AHEAD_MS;
/** A client that stops sending is dropped after this long; Slack sends a press in one packet. */
const REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_PATH = "/slack/actions";

export interface WebhookOptions {
  ctx: CrewContext;
  signingSecret: string;
  /** `approvers.json` `slack`. */
  approvers: readonly string[];
  storePath: string;
  chat: ChatOptions;
  path?: string;
  host?: string;
  /** Default 0, a free port. */
  port?: number;
  /** Default `SUNSET_HOME/chat/seen-signatures.jsonl`. */
  seenFile?: string;
  now?: () => number;
  /** Which `response_url` to post to; default `https://hooks.slack.com/...` only. */
  allowResponseUrl?: (url: URL) => boolean;
}

export interface WebhookServer {
  listen(): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
  /** Resolves when every message update started so far has finished; never rejects. */
  settled(): Promise<void>;
}

const slackHost = (url: URL) => url.protocol === "https:" && url.hostname === "hooks.slack.com";

type BodyResult = { body: string } | { tooLarge: true };

function readBody(req: http.IncomingMessage): Promise<BodyResult> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      resolve({ tooLarge: true });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        req.removeAllListeners("data");
        resolve({ tooLarge: true });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve({ body: Buffer.concat(chunks).toString("utf8") }));
    req.on("error", reject);
  });
}

class SeenSignatures {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly file: string,
    now: number,
  ) {
    if (!existsSync(file)) return;
    for (const row of readJsonLines(file)) {
      if (
        typeof row.id === "string" &&
        typeof row.at === "number" &&
        now - row.at < REPLAY_KEEP_MS
      ) {
        this.seen.set(row.id, row.at);
      }
    }
  }

  /** Returns false when the signature was delivered before; otherwise remembers it on disk first. */
  firstSight(signature: string, now: number): boolean {
    for (const [id, at] of this.seen) if (now - at >= REPLAY_KEEP_MS) this.seen.delete(id);
    const id = createHash("sha256").update(signature).digest("hex");
    if (this.seen.has(id)) return false;
    appendJsonLine(this.file, { id, at: now });
    this.seen.set(id, now);
    return true;
  }
}

export function createWebhookServer(options: WebhookOptions): WebhookServer {
  const { ctx } = options;
  const path = options.path ?? DEFAULT_PATH;
  const now = options.now ?? Date.now;
  const allowUrl = options.allowResponseUrl ?? slackHost;
  const seen = new SeenSignatures(
    options.seenFile ?? join(sunsetPath(["chat"], options.chat.env), "seen-signatures.jsonl"),
    now(),
  );
  // Decisions are made one at a time in this process, so two presses never race each other.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <R>(work: () => Promise<R>): Promise<R> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  const emit = (kind: string, data: Record<string, string | number | boolean>) =>
    appendEvent(ctx.runDir, {
      ts: new Date(now()).toISOString(),
      epoch: ctx.epoch,
      agent: ctx.agent,
      kind,
      data,
    });

  const reply = (res: http.ServerResponse, status: number, text: string, close = false) => {
    res.writeHead(status, {
      "content-type": "application/json",
      ...(close ? { connection: "close" } : {}),
    });
    res.end(JSON.stringify({ response_type: "ephemeral", text }), () => {
      if (close) res.req.destroy();
    });
  };

  const refuse = (res: http.ServerResponse, status: number, reason: string, close = false) => {
    emit("chat.refused", { status, reason });
    reply(res, status, `refused: ${reason}`, close);
  };

  const pendingUpdates = new Set<Promise<void>>();

  async function decide(res: http.ServerResponse, press: ButtonPress): Promise<void> {
    const approved = press.actionId === APPROVE_ACTION;
    const outcome = await decideRequest(ctx, options.storePath, {
      requestId: press.value,
      approved,
      reviewerId: press.userId,
      ...(approved ? {} : { reason: `rejected in Slack by ${press.userId}` }),
    });
    if (outcome.status === "unknown") {
      refuse(res, 404, "no such approval request");
      return;
    }
    if (outcome.status === "already_decided") {
      reply(res, 200, `already decided (${outcome.request.status}); nothing changed`);
      return;
    }
    // Slack wants the acknowledgement within about 3 s, so answer now and update the message after.
    reply(res, 200, approved ? "approved" : "rejected");
    const subject = subjectOf(outcome.request);
    if (subject !== undefined) {
      const task = replaceSlackMessage(
        ctx,
        {
          subject,
          decision: approved ? "approved" : "rejected",
          by: press.userId,
          at: outcome.request.decidedAt ?? new Date(now()).toISOString(),
        },
        press.responseUrl,
        options.chat,
      )
        .then((update) => {
          // The decision stands even if the message could not be updated; `chat.failed` says so.
          if (update.status === "failed") emit("chat.update_failed", { requestId: press.value });
        })
        .catch((error: unknown) => {
          try {
            emit("chat.update_failed", {
              requestId: press.value,
              error: error instanceof Error ? error.message : "unknown error",
            });
          } catch {
            // nothing more can be reported; the promise must still settle
          }
        })
        .finally(() => pendingUpdates.delete(task));
      pendingUpdates.add(task);
    }
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      refuse(res, 405, "only POST is accepted");
      return;
    }
    if (new URL(req.url ?? "/", "http://localhost").pathname !== path) {
      refuse(res, 404, "unknown path");
      return;
    }
    const read = await readBody(req);
    if ("tooLarge" in read) {
      refuse(res, 413, `body is larger than ${MAX_BODY_BYTES} bytes`, true);
      return;
    }
    const timestamp = req.headers["x-slack-request-timestamp"];
    const signature = req.headers["x-slack-signature"];
    if (
      typeof timestamp !== "string" ||
      typeof signature !== "string" ||
      !/^\d{1,12}$/.test(timestamp)
    ) {
      refuse(res, 400, "signature or timestamp header is missing or malformed");
      return;
    }
    const age = now() - Number(timestamp) * 1000;
    if (age > MAX_TIMESTAMP_AGE_MS || -age > MAX_TIMESTAMP_AHEAD_MS) {
      refuse(res, 408, "timestamp is outside the allowed window");
      return;
    }
    if (!verifySlackSignature(options.signingSecret, timestamp, read.body, signature)) {
      refuse(res, 401, "signature does not match");
      return;
    }
    if (!seen.firstSight(signature, now())) {
      refuse(res, 409, "this delivery was seen before");
      return;
    }
    const press = parseButtonPress(read.body);
    if ("error" in press) {
      refuse(res, 400, press.error);
      return;
    }
    if (!options.approvers.includes(press.userId)) {
      refuse(res, 403, `user ${press.userId} is not an approver`);
      return;
    }
    if (press.actionId !== APPROVE_ACTION && press.actionId !== REJECT_ACTION) {
      refuse(res, 400, "unknown action");
      return;
    }
    const target = URL.canParse(press.responseUrl) ? new URL(press.responseUrl) : undefined;
    if (target === undefined || !allowUrl(target)) {
      refuse(res, 400, "response_url is not allowed");
      return;
    }
    await serial(() => decide(res, press));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      emit("chat.error", { message: error instanceof Error ? error.message : "unknown error" });
      if (!res.headersSent) reply(res, 500, "internal error");
    });
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = REQUEST_TIMEOUT_MS;

  return {
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        const host = options.host ?? "127.0.0.1";
        server.listen(options.port ?? 0, host, () => {
          const address = server.address();
          if (address === null || typeof address === "string") {
            reject(new Error("the webhook server has no address"));
            return;
          }
          resolve({ host, port: address.port });
        });
      }),
    settled: async () => {
      while (pendingUpdates.size > 0) await Promise.all([...pendingUpdates]);
    },
    close: () =>
      new Promise((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.closeAllConnections();
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      }),
  };
}
