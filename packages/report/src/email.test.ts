import net from "node:net";
import { openCrew } from "@sunset-shift/core/test-support";
import { afterEach, describe, expect, it } from "vitest";
import {
  createSmtpTransport,
  formatMessage,
  type Mail,
  type MailTransport,
  sendReport,
  smtpFromEnv,
} from "./email.js";
import { EPOCH, makeNight } from "./test-support/fixtures.js";
import { type FakeSmtp, startFakeSmtp } from "./test-support/smtp-server.js";

const mail: Mail = {
  from: "crew@example.org",
  to: "me@example.org",
  subject: "Merged 2 on 2026-12-18",
  text: "plain body\n.\nwith a dot line",
  html: "<p>html body</p>",
  messageId: "<abc@sunset-shift.local>",
};

/** A test value, not a credential. */
const PASSWORD = ["pass", "word", "7"].join("-");

const env = {
  SMTP_HOST: "127.0.0.1",
  SMTP_PORT: "2525",
  SMTP_FROM: "crew@example.org",
  SMTP_TO: "me@example.org",
};

describe("smtpFromEnv", () => {
  it("reads a complete setup", () => {
    const { config, missing } = smtpFromEnv({ ...env, SMTP_USER: "u", SMTP_PASS: "p" });
    expect(missing).toEqual([]);
    expect(config).toEqual({
      host: "127.0.0.1",
      port: 2525,
      from: "crew@example.org",
      to: "me@example.org",
      auth: { user: "u", password: "p" },
    });
    expect(smtpFromEnv(env).config?.auth).toBeUndefined();
    expect(smtpFromEnv({ ...env, SMTP_USER: "u", SMTP_PASSWORD: "q" }).config?.auth?.password).toBe(
      "q",
    );
  });

  it("names what is missing and never a value", () => {
    expect(smtpFromEnv({}).missing).toEqual(["SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "SMTP_TO"]);
    expect(smtpFromEnv({ ...env, SMTP_PORT: "x" }).missing).toEqual([
      "SMTP_PORT (not a port number)",
    ]);
    expect(smtpFromEnv({ ...env, SMTP_USER: "u" }).missing).toEqual(["SMTP_PASS"]);
    expect(smtpFromEnv({ ...env, SMTP_PASS: "p" }).missing).toEqual(["SMTP_USER"]);
  });
});

describe("formatMessage", () => {
  it("is multipart with base64 parts, CRLF and no injected header", () => {
    const text = formatMessage(
      { ...mail, subject: "Hi\r\nBcc: x@example.org", to: "a@example.org\nBcc: y" },
      new Date("2026-12-18T05:00:00Z"),
    );
    expect(text).toContain("Content-Type: multipart/alternative");
    expect(text.split("\r\n").some((line) => line.startsWith("Bcc:"))).toBe(false);
    expect(text).toContain(Buffer.from(mail.html).toString("base64"));
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text).not.toMatch(/(^|[^\r])\n/);
  });

  it("encodes a subject with non-ASCII text", () => {
    const text = formatMessage({ ...mail, subject: "Nacht ✓" }, new Date());
    expect(text).toContain("Subject: =?UTF-8?B?");
  });
});

describe("the SMTP transport", () => {
  let server: FakeSmtp | undefined;
  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });
  const deps = (timeoutMs = 2_000) => ({
    connect: (host: string, port: number) => net.connect({ host, port }),
    startTls: async (socket: net.Socket) => socket,
    timeoutMs,
  });
  const config = (port: number) => ({
    host: "127.0.0.1",
    port,
    from: mail.from,
    to: mail.to,
    auth: { user: "u", password: PASSWORD },
  });

  it("speaks STARTTLS, authenticates and sends the message", async () => {
    server = await startFakeSmtp();
    await createSmtpTransport(config(server.port), deps()).send(mail);
    const lines = server.received;
    expect(lines.filter((l) => l.startsWith("EHLO"))).toHaveLength(2);
    expect(lines).toContain("STARTTLS");
    expect(lines.indexOf("STARTTLS")).toBeLessThan(lines.findIndex((l) => l.startsWith("AUTH")));
    expect(lines).toContain(`AUTH PLAIN ${Buffer.from(`\0u\0${PASSWORD}`).toString("base64")}`);
    expect(lines).toContain("MAIL FROM:<crew@example.org>");
    expect(lines).toContain("RCPT TO:<me@example.org>");
    expect(lines.some((l) => l.includes("Message-ID: <abc@sunset-shift.local>"))).toBe(true);
  });

  it("refuses a server that does not offer STARTTLS, before any credential", async () => {
    server = await startFakeSmtp({ offerStartTls: false });
    await expect(createSmtpTransport(config(server.port), deps()).send(mail)).rejects.toThrow(
      /STARTTLS/,
    );
    expect(server.received.some((l) => l.startsWith("AUTH"))).toBe(false);
  });

  it("names the stage and code of a refusal, and never the password", async () => {
    server = await startFakeSmtp({ rejectAt: "MAIL FROM" });
    const failure = createSmtpTransport(config(server.port), deps()).send(mail);
    await expect(failure).rejects.toThrow("SMTP MAIL FROM: the server replied 550");
    await failure.catch((error: Error) => expect(error.message).not.toContain(PASSWORD));
  });

  it("gives up when the server says nothing", async () => {
    server = await startFakeSmtp({ silent: true });
    await expect(createSmtpTransport(config(server.port), deps(50)).send(mail)).rejects.toThrow(
      /no reply within 50 ms/,
    );
  });

  it("fails when the connection closes", async () => {
    const closing = net.createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => closing.listen(0, "127.0.0.1", resolve));
    const address = closing.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    try {
      await expect(createSmtpTransport(config(port), deps()).send(mail)).rejects.toThrow();
    } finally {
      closing.close();
    }
  });
});

describe("sendReport", () => {
  const report = { epoch: EPOCH, subject: "s", text: "t", html: "h", hash: "h1" };

  function counting(): { transport: MailTransport; sent: Mail[] } {
    const sent: Mail[] = [];
    return {
      sent,
      transport: {
        async send(m) {
          sent.push(m);
        },
      },
    };
  }

  it("is not run, and says why, when SMTP is not set up", async () => {
    const night = makeNight();
    const crew = openCrew(night.stateDir, night.runDir, EPOCH);
    try {
      const outcome = await sendReport(crew, report, { env: {} });
      expect(outcome).toEqual({
        status: "not_run",
        detail: "SMTP is not set up: SMTP_HOST, SMTP_PORT, SMTP_FROM, SMTP_TO.",
      });
    } finally {
      crew.close();
    }
  });

  it("sends once however often it is called, and not again for a changed report", async () => {
    const night = makeNight();
    const crew = openCrew(night.stateDir, night.runDir, EPOCH);
    const { transport, sent } = counting();
    try {
      const first = await sendReport(crew, report, { env, transport });
      const second = await sendReport(crew, report, { env, transport });
      expect(first).toMatchObject({ status: "sent", source: "performed" });
      expect(second).toMatchObject({ status: "sent", source: "ledger" });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ from: "crew@example.org", to: "me@example.org" });
      await sendReport(crew, { ...report, hash: "h2" }, { env, transport });
      expect(sent).toHaveLength(1);
    } finally {
      crew.close();
    }
  });

  it("reconciles from the sent record when the ledger lost the commit", async () => {
    const night = makeNight();
    const { transport, sent } = counting();
    const first = openCrew(night.stateDir, night.runDir, EPOCH);
    await sendReport(first, report, { env, transport });
    first.close();
    // A new ledger, as after a kill between the send and the ledger commit.
    const second = openCrew(`${night.stateDir}-2`, night.runDir, EPOCH);
    try {
      const outcome = await sendReport(second, report, { env, transport });
      expect(outcome).toMatchObject({ status: "sent", source: "reconciled" });
      expect(sent).toHaveLength(1);
    } finally {
      second.close();
    }
  });

  it("sends through an injected transport even without SMTP variables", async () => {
    const night = makeNight();
    const crew = openCrew(night.stateDir, night.runDir, EPOCH);
    const { transport, sent } = counting();
    try {
      await sendReport(crew, report, { env: {}, transport });
      expect(sent).toHaveLength(1);
    } finally {
      crew.close();
    }
  });
});
