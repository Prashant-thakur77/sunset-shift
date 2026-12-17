/**
 * The sunrise email. Sent over SMTP with STARTTLS required, through `effect()` so a restart never
 * sends a second mail: the key is the epoch alone; the report hash is kept as data in the record. SMTP cannot be asked whether a mail
 * was accepted, so the trace `reconcile` reads is `email-sent.jsonl` in the run directory, written
 * the moment the server accepts the mail. A kill between that acceptance and that line is the one
 * window left, and it is recorded in `docs/deviations.md`.
 */
import { createHash } from "node:crypto";
import net from "node:net";
import { join } from "node:path";
import tls from "node:tls";
import {
  appendJsonLine,
  type CrewContext,
  type EnvSource,
  effect,
  effectKey,
  readJsonLines,
} from "@sunset-shift/core";

export interface SmtpConfig {
  host: string;
  port: number;
  from: string;
  to: string;
  auth?: { user: string; password: string };
}

export interface Mail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
}

export interface MailTransport {
  send(mail: Mail): Promise<void>;
}

/** Limits for one SMTP conversation: each reply, in ms. A mail server answers in seconds. */
export const SMTP_REPLY_TIMEOUT_MS = 30_000;

export interface SmtpEnvResult {
  config?: SmtpConfig;
  /** The variables that are not set, by name. */
  missing: string[];
}

/** Reads `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_TO`. User and password are optional together. */
export function smtpFromEnv(env: EnvSource = process.env): SmtpEnvResult {
  const get = (name: string) => (env[name] ?? "").trim();
  const missing = ["SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "SMTP_TO"].filter((n) => get(n) === "");
  const port = Number(get("SMTP_PORT"));
  if (get("SMTP_PORT") !== "" && !(Number.isInteger(port) && port > 0 && port < 65536))
    missing.push("SMTP_PORT (not a port number)");
  const password = get("SMTP_PASS") || get("SMTP_PASSWORD");
  const user = get("SMTP_USER");
  if ((user === "") !== (password === "")) missing.push(user === "" ? "SMTP_USER" : "SMTP_PASS");
  if (missing.length > 0) return { missing };
  return {
    missing,
    config: {
      host: get("SMTP_HOST"),
      port,
      from: get("SMTP_FROM"),
      to: get("SMTP_TO"),
      ...(user === "" ? {} : { auth: { user, password } }),
    },
  };
}

const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

function wrap64(data: Buffer): string {
  const text = data.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += 76) lines.push(text.slice(i, i + 76));
  return lines.join("\r\n");
}

function headerText(value: string): string {
  const line = oneLine(value);
  return /^[\x20-\x7e]*$/.test(line)
    ? line
    : `=?UTF-8?B?${Buffer.from(line, "utf8").toString("base64")}?=`;
}

/** The message as sent: multipart/alternative, both parts base64, CRLF line ends. */
export function formatMessage(mail: Mail, date: Date): string {
  const boundary = `sunset-${createHash("sha256").update(mail.messageId).digest("hex").slice(0, 24)}`;
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap64(Buffer.from(body, "utf8"))}\r\n`;
  return [
    `From: ${oneLine(mail.from)}`,
    `To: ${oneLine(mail.to)}`,
    `Subject: ${headerText(mail.subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${oneLine(mail.messageId)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    [part("text/plain", mail.text), part("text/html", mail.html), `--${boundary}--`].join(""),
    "",
  ].join("\r\n");
}

const REPLY_END = /^\d{3}(?: .*)?$/;

/** Collects SMTP replies from one socket. A reply ends at the first line of `NNN text` or `NNN`. */
class Replies {
  private buffer = "";
  private failure: Error | undefined;
  private wake: (() => void) | undefined;
  private readonly onData = (chunk: Buffer) => {
    this.buffer += chunk.toString("utf8");
    this.wake?.();
  };
  private readonly onEnd = (error?: Error) => {
    this.failure = error ?? new Error("the connection closed");
    this.wake?.();
  };

  constructor(private readonly socket: net.Socket) {
    socket.on("data", this.onData);
    socket.once("error", this.onEnd);
    socket.once("close", () => this.onEnd());
  }

  detach(): void {
    this.socket.off("data", this.onData);
  }

  private take(): { code: number; lines: string[] } | undefined {
    const all = this.buffer.split("\r\n");
    // A continuation line is `NNN-text`; the reply ends at the first line without the dash. The
    // last element is a line still being received, so it never ends a reply.
    const end = all.findIndex((line, i) => i < all.length - 1 && REPLY_END.test(line));
    if (end < 0) return undefined;
    const lines = all.slice(0, end + 1);
    this.buffer = all.slice(end + 1).join("\r\n");
    return { code: Number(lines[end]?.slice(0, 3)), lines };
  }

  next(timeoutMs: number): Promise<{ code: number; lines: string[] }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.wake = undefined;
        reject(new Error(`no reply within ${timeoutMs} ms`));
      }, timeoutMs);
      const check = () => {
        const reply = this.take();
        if (reply !== undefined) {
          clearTimeout(timer);
          this.wake = undefined;
          resolve(reply);
        } else if (this.failure !== undefined) {
          clearTimeout(timer);
          this.wake = undefined;
          reject(this.failure);
        }
      };
      this.wake = check;
      check();
    });
  }
}

export interface SmtpDeps {
  connect: (host: string, port: number) => net.Socket;
  /** Upgrades the plain socket to TLS. Tests pass a function that returns the socket as it is. */
  startTls: (socket: net.Socket, host: string) => Promise<net.Socket>;
  timeoutMs?: number;
}

const realDeps: SmtpDeps = {
  connect: (host, port) => net.connect({ host, port }),
  startTls: (socket, host) =>
    new Promise((resolve, reject) => {
      const secure = tls.connect({ socket, servername: host }, () => resolve(secure));
      secure.once("error", reject);
    }),
};

/** The real transport: Node's `net` and `tls`, STARTTLS required, no new dependency. */
export function createSmtpTransport(config: SmtpConfig, deps: SmtpDeps = realDeps): MailTransport {
  const timeoutMs = deps.timeoutMs ?? SMTP_REPLY_TIMEOUT_MS;
  return {
    async send(mail) {
      let socket = deps.connect(config.host, config.port);
      let replies = new Replies(socket);
      const expect = async (stage: string, codes: readonly number[]) => {
        const reply = await replies.next(timeoutMs);
        if (!codes.includes(reply.code))
          throw new Error(`SMTP ${stage}: the server replied ${reply.code}`);
        return reply;
      };
      const command = async (stage: string, line: string, codes: readonly number[]) => {
        socket.write(`${line}\r\n`);
        return expect(stage, codes);
      };
      try {
        await expect("greeting", [220]);
        const hello = await command("EHLO", "EHLO sunset-shift", [250]);
        if (!hello.lines.some((line) => /^250[ -]STARTTLS$/i.test(line)))
          throw new Error("SMTP: the server does not offer STARTTLS, and it is required");
        await command("STARTTLS", "STARTTLS", [220]);
        replies.detach();
        socket = await deps.startTls(socket, config.host);
        replies = new Replies(socket);
        await command("EHLO after STARTTLS", "EHLO sunset-shift", [250]);
        if (config.auth !== undefined) {
          const token = Buffer.from(`\0${config.auth.user}\0${config.auth.password}`).toString(
            "base64",
          );
          await command("AUTH", `AUTH PLAIN ${token}`, [235]);
        }
        await command("MAIL FROM", `MAIL FROM:<${oneLine(mail.from)}>`, [250]);
        await command("RCPT TO", `RCPT TO:<${oneLine(mail.to)}>`, [250, 251]);
        await command("DATA", "DATA", [354]);
        // The body is base64, so no line starts with a dot and needs stuffing.
        await command("message", `${formatMessage(mail, new Date())}.`, [250]);
        socket.write("QUIT\r\n");
      } finally {
        socket.destroy();
      }
    },
  };
}

export interface ReportMail {
  epoch: string;
  subject: string;
  text: string;
  html: string;
  /** From `renderAll`. */
  hash: string;
}

export interface EmailOptions {
  env?: EnvSource;
  /** Replaces the SMTP transport; with none, the real one is built from `env`. */
  transport?: MailTransport;
  /** Called after the send is recorded; a test kills the process here. */
  onSent?: () => void;
}

export type EmailOutcome =
  | { status: "sent"; source: "performed" | "reconciled" | "ledger"; messageId: string }
  | { status: "not_run"; detail: string };

/** Sends the report once. A restart, a second call or a kill after the send finds the earlier mail. */
export async function sendReport(
  ctx: CrewContext,
  mail: ReportMail,
  options: EmailOptions = {},
): Promise<EmailOutcome> {
  const env = options.env ?? process.env;
  let transport = options.transport;
  let from = "sunset-shift@localhost";
  let to = "";
  const parsed = smtpFromEnv(env);
  if (parsed.config !== undefined) {
    ({ from, to } = parsed.config);
    transport ??= createSmtpTransport(parsed.config);
  }
  if (transport === undefined)
    return { status: "not_run", detail: `SMTP is not set up: ${parsed.missing.join(", ")}.` };
  if (parsed.config === undefined) to = (env.SMTP_TO ?? "").trim();
  const key = effectKey({
    repo: "report",
    module: mail.epoch,
    // One sunrise mail per epoch. The report changes between runs, so its hash is data, not key.
    patchHash: "sunrise",
    action: "send_email",
  });
  const messageId = `<${key.slice(0, 40)}@sunset-shift.local>`;
  const sentFile = join(ctx.runDir, "email-sent.jsonl");
  const outcome = await effect(ctx, {
    key,
    action: "send_email",
    reconcile: async () => {
      const row = readJsonLines(sentFile).find((r) => r.key === key);
      if (row === undefined) return undefined;
      return {
        messageId,
        reportHash: typeof row.reportHash === "string" ? row.reportHash : mail.hash,
      };
    },
    act: async () => {
      await transport.send({
        from,
        to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        messageId,
      });
      appendJsonLine(sentFile, {
        ts: new Date().toISOString(),
        key,
        messageId,
        reportHash: mail.hash,
      });
      options.onSent?.();
      return { messageId, reportHash: mail.hash };
    },
  });
  return { status: "sent", source: outcome.source, messageId };
}
