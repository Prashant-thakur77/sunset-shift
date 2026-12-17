import { mkdirSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { listApprovals, readEvents, resolveApproval } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { testSagaContext } from "../test-support/saga-context.js";
import {
  type ChatConfig,
  type ChatOptions,
  chatConfigFromEnv,
  deliverReport,
  syncDiscordDecisions,
} from "./deliver.js";
import { slackSignature, verifySlackSignature } from "./slack.js";
import { checkApproval } from "./use.js";
import { createWebhookServer, type WebhookServer } from "./webhook.js";

interface Hit {
  method: string;
  url: string;
  body: string;
}

interface Fake {
  url: string;
  hits: Hit[];
  close(): Promise<void>;
}

function fakeChat(responseDelayMs = 0): Promise<Fake> {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = req.url ?? "";
      hits.push({ method: req.method ?? "", url, body: Buffer.concat(chunks).toString("utf8") });
      if (req.method === "POST" && url.includes("wait=true")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "msg-1" }));
      } else {
        const answer = () => {
          res.writeHead(200);
          res.end("ok");
        };
        if (url === "/response" && responseDelayMs > 0) setTimeout(answer, responseDelayMs);
        else answer();
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        hits,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

const SECRET = "test-signing-secret";
const NOW = 1_800_000_000_000;
const TS = String(NOW / 1000);
const QUERY = { repo: "acme/app", module: "billing", pr: 7, head: "a".repeat(40) };

beforeAll(() => {
  process.env.OMEGA_STORE_KEY = Buffer.alloc(32, 7).toString("base64");
});

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
afterAll(() => {
  delete process.env.OMEGA_STORE_KEY;
});

interface Rig {
  dir: string;
  ctx: ReturnType<typeof testSagaContext>;
  storePath: string;
  fake: Fake;
  chat: (config: ChatConfig, extra?: Partial<ChatOptions>) => ChatOptions;
}

async function rig(): Promise<Rig> {
  const dir = scratchDir("chat");
  mkdirSync(join(dir, "run"), { recursive: true });
  const ctx = testSagaContext(dir);
  const fake = await fakeChat();
  cleanups.push(() => fake.close());
  cleanups.push(() => {
    try {
      ctx.close();
    } catch {
      // a test that closed the context to simulate a restart
    }
  });
  return {
    dir,
    ctx,
    fake,
    storePath: join(dir, "permissions.json"),
    chat: (config, extra = {}) => ({ config, traceDir: join(dir, "chat"), ...extra }),
  };
}

const slackConfig = (fake: Fake): ChatConfig => ({
  slackWebhookUrl: `${fake.url}/slack`,
  slackSigningSecret: SECRET,
});

function pressBody(requestId: string, user = "U1", action = "sunset_approve", fake?: Fake): string {
  const payload = {
    type: "block_actions",
    user: { id: user },
    actions: [{ action_id: action, value: requestId }],
    response_url: `${fake?.url ?? "http://127.0.0.1:1"}/response`,
    message: { ts: "1.2" },
    container: { channel_id: "C1" },
  };
  return `payload=${encodeURIComponent(JSON.stringify(payload))}`;
}

async function startServer(
  r: Rig,
  extra: { approvers?: string[]; seenFile?: string; allow?: boolean } = {},
): Promise<{ server: WebhookServer; url: string }> {
  const server = createWebhookServer({
    ctx: r.ctx,
    signingSecret: SECRET,
    approvers: extra.approvers ?? ["U1"],
    storePath: r.storePath,
    chat: r.chat(slackConfig(r.fake)),
    seenFile: extra.seenFile ?? join(r.dir, "seen.jsonl"),
    now: () => NOW,
    ...(extra.allow === false ? {} : { allowResponseUrl: () => true }),
  });
  const { host, port } = await server.listen();
  cleanups.push(() => server.close());
  return { server, url: `http://${host}:${port}/slack/actions` };
}

function post(
  url: string,
  body: string,
  headers: { ts?: string; signature?: string } = {},
): Promise<{ status: number; text: string }> {
  const ts = headers.ts ?? TS;
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-slack-request-timestamp": ts,
      "x-slack-signature": headers.signature ?? slackSignature(SECRET, ts, body),
    },
    body,
  }).then(async (res) => ({ status: res.status, text: await res.text() }));
}

const refusals = (r: Rig) =>
  readEvents(r.ctx.runDir)
    .filter((e) => e.kind === "chat.refused")
    .map((e) => e.data?.status);

async function requestOne(r: Rig, config = slackConfig(r.fake)) {
  const state = await checkApproval(r.ctx, r.storePath, QUERY, r.chat(config));
  if (state.status !== "requested") throw new Error(`unexpected ${state.status}`);
  return state.requestId;
}

describe("Slack signature", () => {
  it("accepts the right signature and refuses another of the same length", () => {
    const good = slackSignature(SECRET, TS, "x=1");
    expect(verifySlackSignature(SECRET, TS, "x=1", good)).toBe(true);
    expect(verifySlackSignature(SECRET, TS, "x=1", `${good.slice(0, -1)}0`)).toBe(
      good.endsWith("0"),
    );
    expect(verifySlackSignature(SECRET, TS, "x=1", "v0=short")).toBe(false);
  });
});

describe("webhook refusals", () => {
  it("refuses a wrong signature with 401", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const res = await post(url, "payload=%7B%7D", { signature: `v0=${"0".repeat(64)}` });
    expect(res.status).toBe(401);
    expect(refusals(r)).toEqual([401]);
  });

  it("refuses an old and a future timestamp with 408", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const old = String(NOW / 1000 - 301);
    const future = String(NOW / 1000 + 61);
    expect((await post(url, "a=1", { ts: old })).status).toBe(408);
    expect((await post(url, "a=1", { ts: future })).status).toBe(408);
    expect((await post(url, "a=1", { ts: String(NOW / 1000 - 299) })).status).not.toBe(408);
  });

  it("refuses a missing header with 400", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const res = await fetch(url, { method: "POST", body: "a=1" });
    expect(res.status).toBe(400);
  });

  it("refuses a repeated delivery with 409, also after a restart", async () => {
    const r = await rig();
    const seenFile = join(r.dir, "seen.jsonl");
    const first = await startServer(r, { seenFile });
    const id = await requestOne(r);
    const body = pressBody(id, "U1", "sunset_approve", r.fake);
    expect((await post(first.url, body)).status).toBe(200);
    expect((await post(first.url, body)).status).toBe(409);
    await first.server.close();
    const second = await startServer(r, { seenFile });
    expect((await post(second.url, body)).status).toBe(409);
    expect(refusals(r)).toEqual([409, 409]);
  });

  it("refuses an unknown user with 403 and decides nothing", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const id = await requestOne(r);
    const res = await post(url, pressBody(id, "U9", "sunset_approve", r.fake));
    expect(res.status).toBe(403);
    expect((await listApprovals(r.storePath))[0]?.status).toBe("pending");
  });

  it("refuses an empty approver list: nobody may decide", async () => {
    const r = await rig();
    const { url } = await startServer(r, { approvers: [] });
    expect((await post(url, pressBody("x", "U1"))).status).toBe(403);
  });

  it("refuses a body over 64 KiB with 413", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const big = `payload=${"a".repeat(70 * 1024)}`;
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        url,
        { method: "POST", headers: { "content-length": String(big.length) } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end(big);
    });
    expect(status).toBe(413);
    expect(refusals(r)).toContain(413);
  });

  it("refuses a body that outgrows the limit while streaming, without a length", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(url, { method: "POST" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.write("a".repeat(40 * 1024));
      req.write("a".repeat(40 * 1024));
      req.end();
    });
    expect(status).toBe(413);
  });

  it("accepts only POST (405) to the one path (404)", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    expect((await fetch(url)).status).toBe(405);
    expect((await fetch(url.replace("/slack/actions", "/other"), { method: "POST" })).status).toBe(
      404,
    );
    expect(refusals(r)).toEqual([405, 404]);
  });

  it("refuses a payload that is not a button press, and a response_url it does not allow", async () => {
    const r = await rig();
    const { url } = await startServer(r, { allow: false });
    expect((await post(url, "payload=nope")).status).toBe(400);
    expect((await post(url, "other=1", { ts: String(NOW / 1000 - 1) })).status).toBe(400);
    const id = await requestOne(r);
    const res = await post(url, pressBody(id, "U1", "sunset_approve", r.fake), {
      ts: String(NOW / 1000 - 2),
    });
    expect(res.status).toBe(400);
    expect((await listApprovals(r.storePath))[0]?.status).toBe("pending");
  });

  it("answers 404 for an unknown request and 400 for an unknown action", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    expect((await post(url, pressBody("nope", "U1", "sunset_approve", r.fake))).status).toBe(404);
    const id = await requestOne(r);
    const res = await post(url, pressBody(id, "U1", "other", r.fake), {
      ts: String(NOW / 1000 - 1),
    });
    expect(res.status).toBe(400);
  });
});

describe("approvals through Slack", () => {
  it("posts buttons, approves once, and a second press changes nothing", async () => {
    const r = await rig();
    const { server, url } = await startServer(r);
    const id = await requestOne(r);
    const posted = JSON.parse(r.fake.hits[0]?.body ?? "{}") as { blocks: Array<{ type: string }> };
    expect(posted.blocks.map((b) => b.type)).toEqual(["section", "actions"]);

    const body = pressBody(id, "U1", "sunset_approve", r.fake);
    const first = await post(url, body);
    expect(first.status).toBe(200);
    const second = await post(url, body, { ts: String(NOW / 1000 + 1) });
    expect(second.status).toBe(200);
    expect(second.text).toContain("already decided");
    await server.settled();

    const all = await listApprovals(r.storePath);
    expect(all).toHaveLength(1);
    expect(all[0]?.status).toBe("approved");
    expect(all[0]?.reviewerId).toBe("U1");
    const updates = r.fake.hits.filter((h) => h.url === "/response");
    expect(updates).toHaveLength(1);
    const update = JSON.parse(updates[0]?.body ?? "{}") as {
      replace_original: boolean;
      text: string;
    };
    expect(update.replace_original).toBe(true);
    expect(update.text).toContain("Approved by <@U1>");
    expect(
      await checkApproval(r.ctx, r.storePath, QUERY, r.chat(slackConfig(r.fake))),
    ).toMatchObject({ status: "valid", requestId: id });
  });

  it("rejects with the reason `rejected in Slack by <user>`", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const id = await requestOne(r);
    const res = await post(url, pressBody(id, "U1", "sunset_reject", r.fake));
    expect(res.status).toBe(200);
    const [record] = await listApprovals(r.storePath);
    expect(record?.status).toBe("rejected");
    expect(record?.decisionReason).toBe("rejected in Slack by U1");
    expect(
      await checkApproval(r.ctx, r.storePath, QUERY, r.chat(slackConfig(r.fake))),
    ).toMatchObject({ status: "rejected", reason: "rejected in Slack by U1" });
  });

  it("keeps the decision when the message update fails", async () => {
    const r = await rig();
    const { server, url } = await startServer(r);
    const id = await requestOne(r);
    const payload = JSON.parse(decodeURIComponent(pressBody(id).slice(8))) as Record<
      string,
      unknown
    >;
    payload.response_url = "http://127.0.0.1:1/gone";
    const body = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
    expect((await post(url, body)).status).toBe(200);
    await server.settled();
    expect((await listApprovals(r.storePath))[0]?.status).toBe("approved");
    expect(readEvents(r.ctx.runDir).some((e) => e.kind === "chat.update_failed")).toBe(true);
  });

  it("answers 200 within 500 ms while a slow response_url is still pending", async () => {
    const r = await rig();
    const slow = await fakeChat(2000);
    cleanups.push(() => slow.close());
    const { server, url } = await startServer(r);
    const id = await requestOne(r);
    const started = Date.now();
    const res = await post(url, pressBody(id, "U1", "sunset_approve", slow));
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(500);
    expect((await listApprovals(r.storePath))[0]?.status).toBe("approved");
    await server.settled();
    expect(slow.hits.filter((h) => h.url === "/response")).toHaveLength(1);
    expect(readEvents(r.ctx.runDir).some((e) => e.kind === "chat.update_failed")).toBe(false);
  });
});

describe("a changed head", () => {
  it("voids the approval and files one new request, keyed by the new head", async () => {
    const r = await rig();
    const { url } = await startServer(r);
    const id = await requestOne(r);
    await post(url, pressBody(id, "U1", "sunset_approve", r.fake));
    const options = r.chat(slackConfig(r.fake));

    const moved = { ...QUERY, head: "b".repeat(40) };
    const state = await checkApproval(r.ctx, r.storePath, moved, options);
    expect(state).toMatchObject({ status: "requested", stale: true });
    expect(state).not.toMatchObject({ requestId: id });
    const again = await checkApproval(r.ctx, r.storePath, moved, options);
    expect(again).toMatchObject({ status: "pending" });

    const all = await listApprovals(r.storePath);
    expect(all.filter((x) => x.status === "pending")).toHaveLength(1);
    expect(all.filter((x) => x.status === "approved")).toHaveLength(1);
    const posts = r.fake.hits.filter((h) => h.url === "/slack");
    expect(posts).toHaveLength(2);
    expect(readEvents(r.ctx.runDir).some((e) => e.kind === "approval.stale")).toBe(true);
  });
});

describe("Discord", () => {
  it("shows the command and the dashboard link, and edits the message after a decision", async () => {
    const r = await rig();
    const config: ChatConfig = { discordWebhookUrl: `${r.fake.url}/hook`, dashboardPort: 4321 };
    const id = await requestOne(r, config);
    const sent = r.fake.hits[0];
    expect(sent?.url).toBe("/hook?wait=true");
    const content = (JSON.parse(sent?.body ?? "{}") as { content: string }).content;
    expect(content).toContain(`omega permissions approve ${id}`);
    expect(content).toContain("http://127.0.0.1:4321/");

    const options = r.chat(config);
    expect(await syncDiscordDecisions(r.ctx, r.storePath, options)).toEqual([]);
    await resolveApproval(r.storePath, id, { approved: true, reviewerId: "ops" });
    await syncDiscordDecisions(r.ctx, r.storePath, options);
    await syncDiscordDecisions(r.ctx, r.storePath, options);
    const edits = r.fake.hits.filter((h) => h.method === "PATCH");
    expect(edits).toHaveLength(1);
    expect(edits[0]?.url).toBe("/hook/messages/msg-1");
    expect((JSON.parse(edits[0]?.body ?? "{}") as { content: string }).content).toContain(
      "Approved by ops",
    );
  });

  it("shows the command on Slack when no signing secret is set", async () => {
    const r = await rig();
    await requestOne(r, { slackWebhookUrl: `${r.fake.url}/slack` });
    const body = JSON.parse(r.fake.hits[0]?.body ?? "{}") as {
      text: string;
      blocks: Array<{ type: string }>;
    };
    expect(body.text).toContain("omega permissions approve");
    expect(body.text).toContain("http://127.0.0.1:4180/");
    expect(body.blocks.map((b) => b.type)).toEqual(["section"]);
  });
});

describe("report delivery", () => {
  it("posts once per epoch and channel, and a repeat is served from the ledger", async () => {
    const r = await rig();
    const options = r.chat({
      slackWebhookUrl: `${r.fake.url}/slack`,
      discordWebhookUrl: `${r.fake.url}/hook`,
    });
    const first = await deliverReport(r.ctx, "Merged 2 on e1; 0 refused.", options);
    expect(first.map((x) => [x.channel, x.status])).toEqual([
      ["slack", "posted"],
      ["discord", "posted"],
    ]);
    const second = await deliverReport(r.ctx, "Merged 2 on e1; 0 refused.", options);
    expect(second.map((x) => x.source)).toEqual(["ledger", "ledger"]);
    expect(r.fake.hits).toHaveLength(2);
  });

  it("does not post again after a crash between the post and the ledger commit", async () => {
    const r = await rig();
    const config = { slackWebhookUrl: `${r.fake.url}/slack` };
    const crashing = r.chat(config, {
      onPosted: () => {
        throw new Error("killed");
      },
    });
    const first = await deliverReport(r.ctx, "report", crashing);
    expect(first[0]?.status).toBe("failed");
    expect(r.fake.hits).toHaveLength(1);

    r.ctx.close();
    const restarted = testSagaContext(r.dir);
    cleanups.push(() => restarted.close());
    const second = await deliverReport(restarted, "report", r.chat(config));
    expect(second[0]).toMatchObject({ status: "posted", source: "reconciled" });
    expect(r.fake.hits).toHaveLength(1);
    expect(readEvents(r.ctx.runDir).some((e) => e.kind === "chat.failed")).toBe(true);
  });

  it("reports a failing channel without stopping the other, and says so when none is set", async () => {
    const r = await rig();
    const out = await deliverReport(
      r.ctx,
      "report",
      r.chat({ slackWebhookUrl: "http://127.0.0.1:1/x", discordWebhookUrl: `${r.fake.url}/hook` }),
    );
    expect(out.map((x) => x.status)).toEqual(["failed", "posted"]);
    expect(await deliverReport(r.ctx, "report", r.chat({}))).toEqual([]);
    expect(readEvents(r.ctx.runDir).some((e) => e.kind === "chat.not_configured")).toBe(true);
  });
});

describe("chatConfigFromEnv", () => {
  it("reads the three variables and leaves out what is unset", () => {
    expect(
      chatConfigFromEnv({ SLACK_WEBHOOK_URL: " https://x/y ", SLACK_SIGNING_SECRET: "" }),
    ).toEqual({
      slackWebhookUrl: "https://x/y",
    });
    expect(chatConfigFromEnv({ DISCORD_WEBHOOK_URL: "https://d/w" }, 5000)).toEqual({
      discordWebhookUrl: "https://d/w",
      dashboardPort: 5000,
    });
  });
});
