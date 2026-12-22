import { cpSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, request } from "node:http";
import { join } from "node:path";
import { listApprovals, requestApproval } from "@sunset-shift/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type Dashboard,
  MAX_BODY_BYTES,
  startDashboard,
  tailEvents,
  tokenMatches,
} from "./server.js";
import {
  EOL_FILE,
  EPOCH,
  ev,
  makeScratch,
  type Scratch,
  smallNight,
  writeEffects,
  writeEvents,
} from "./test-support/fixtures.js";

const TOKEN = "test-token-value";
const open: Dashboard[] = [];

beforeAll(() => {
  process.env.OMEGA_STORE_KEY = "ab".repeat(32);
});
afterEach(async () => {
  for (const d of open.splice(0)) await d.close();
});

async function serve(
  scratch: Scratch,
  extra: Partial<Parameters<typeof startDashboard>[0]> = {},
): Promise<Dashboard> {
  const dashboard = await startDashboard({
    runsDir: scratch.runsDir,
    port: 0,
    budgetDir: scratch.budgetDir,
    eolFile: EOL_FILE,
    approvalStore: scratch.approvalStore,
    capUsd: 25,
    onEvent: () => {},
    ...extra,
  });
  open.push(dashboard);
  return dashboard;
}

function raw(
  dashboard: Dashboard,
  path: string,
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  return new Promise((done, fail) => {
    request({ host: dashboard.host, port: dashboard.port, path }, (res) => {
      let body = "";
      res.on("data", (c: Buffer) => {
        body += c.toString("utf8");
      });
      res.on("end", () => done({ status: res.statusCode ?? 0, body, headers: res.headers }));
    })
      .on("error", fail)
      .end();
  });
}

/** Reads an event stream until `count` data events arrived, then disconnects. */
function readSse(
  dashboard: Dashboard,
  path: string,
  count: number,
  headers: Record<string, string> = {},
): Promise<{ ids: string[]; text: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: dashboard.host, port: dashboard.port, path, headers }, (res) => {
      let text = "";
      res.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        const ids = [...text.matchAll(/^id: (\d+)$/gm)].map((m) => m[1] ?? "");
        if (ids.length >= count) {
          req.destroy();
          done({ ids, text });
        }
      });
    });
    req.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") fail(error);
    });
    req.end();
  });
}

describe("GET /api/night/<epoch>", () => {
  it("answers with modules, counters, budget, links, end-of-life and burn-down", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, smallNight());
    writeEffects(s.runDir, ["a", "b", "a"]);
    const d = await serve(s);
    const res = await raw(d, `/api/night/${EPOCH}`);
    expect(res.status).toBe(200);
    const view = JSON.parse(res.body);
    const states = Object.fromEntries(
      view.modules.map((m: { module: string; state: string }) => [m.module, m.state]),
    );
    expect(states).toEqual({
      core: "merged",
      web: "running",
      db: "refused",
      auth: "parked",
      docs: "skipped",
    });
    const web = view.modules.find((m: { module: string }) => m.module === "web");
    expect(web.dependencies).toEqual(["acme/shop/core"]);
    expect(web.attempts).toBe(2);
    const core = view.modules.find((m: { module: string }) => m.module === "core");
    expect(core.pullRequest).toBe("https://example.test/pr/1");
    expect(core.links).toEqual({ trace: "https://trace.example.test/t/1" });
    expect(view.links).toEqual({ trace: "https://trace.example.test/t/1" });
    expect(view.inProgress).toMatchObject({ repo: "acme/shop", module: "web", step: "codemod" });
    expect(view.durability).toEqual({
      kills: 1,
      stepsResumed: 1,
      journalHits: 1,
      stepsRunAgain: 1,
    });
    expect(view.budget).toEqual({
      usedUsd: 0,
      reportedUsd: 0,
      estimatedUsd: 0,
      capUsd: 25,
      capFrom: "config",
    });
    expect(view.eol.length).toBeGreaterThan(0);
    expect(view.burnDown.at(0)).toMatchObject({ left: 5 });
    expect(view.burnDown.at(-1)).toMatchObject({ left: 1 });
    expect(view.finished).toBe(false);
  });

  it("shows no links when the events hold none, and clears progress when the night ended", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, [
      ev("module_queued", 0, "r", "m"),
      ev("controller.heartbeat", 5, undefined, undefined, {
        inProgress: [{ module: "r/m", step: "s" }],
      }),
      ev("controller.night_ended", 9, undefined, undefined, { reason: "done" }),
    ]);
    const d = await serve(s);
    const view = JSON.parse((await raw(d, `/api/night/${EPOCH}`)).body);
    expect(view.links).toEqual({});
    expect(view.inProgress).toBeNull();
    expect(view.finished).toBe(true);
  });

  it("lists pending approvals of the epoch", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, smallNight());
    await requestApproval(s.approvalStore, {
      key: "k1",
      epoch: EPOCH,
      agent: "dispatcher",
      repo: "acme/shop",
      module: "web",
      action: "merge",
      reason: "big change",
      arguments: {},
    });
    const d = await serve(s);
    const view = JSON.parse((await raw(d, `/api/night/${EPOCH}`)).body);
    expect(view.approvals).toHaveLength(1);
    expect(view.approvals[0]).toMatchObject({
      action: "merge",
      repo: "acme/shop",
      reason: "big change",
    });
  });

  it("lists epochs and refuses bad or unknown ones", async () => {
    const s = makeScratch();
    mkdirSync(join(s.runsDir, "2026-12-01"));
    mkdirSync(join(s.runsDir, "not-a-date"));
    const d = await serve(s);
    expect(JSON.parse((await raw(d, "/api/nights")).body)).toEqual({
      epochs: [EPOCH, "2026-12-01"],
    });
    expect((await raw(d, "/api/night/2020-01-01")).status).toBe(404);
    expect((await raw(d, "/api/night/..")).status).toBe(404);
    expect((await raw(d, "/api/other")).status).toBe(404);
  });

  it("returns the numbered log for replay", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, smallNight());
    const d = await serve(s);
    const log = JSON.parse((await raw(d, `/api/night/${EPOCH}/log`)).body);
    expect(log.events[0].id).toBe(1);
    expect(log.events).toHaveLength(smallNight().length);
  });

  it("sends security headers on every answer", async () => {
    const s = makeScratch();
    const d = await serve(s);
    for (const path of ["/", "/api/nights", "/missing", "/style.css"]) {
      const res = await raw(d, path);
      expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(res.headers["content-security-policy"]).not.toContain("unsafe-inline");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
    }
  });

  it("binds to localhost by default", async () => {
    const d = await startDashboard({ runsDir: makeScratch().runsDir, port: 0 });
    open.push(d);
    expect(d.host).toBe("127.0.0.1");
  });

  it("gives the same answer from a copied run directory, as after a crew restart", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, smallNight());
    writeEffects(s.runDir, ["a", "a"]);
    const first = await serve(s);
    const before = (await raw(first, `/api/night/${EPOCH}`)).body;
    const copy = makeScratch();
    cpSync(s.runsDir, copy.runsDir, { recursive: true });
    const second = await serve(copy);
    expect((await raw(second, `/api/night/${EPOCH}`)).body).toBe(before);
    expect((await raw(first, `/api/night/${EPOCH}`)).body).toBe(before);
  });
});

describe("event stream", () => {
  it("sends every line with its line number as id", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, smallNight());
    const d = await serve(s, { pollMs: 20 });
    const { ids, text } = await readSse(d, `/api/night/${EPOCH}/events`, 4);
    expect(ids.slice(0, 4)).toEqual(["1", "2", "3", "4"]);
    expect(text).toContain("data: {");
  });

  it("resumes after Last-Event-ID and then follows new lines", async () => {
    const s = makeScratch();
    const events = smallNight();
    writeEvents(s.runDir, events);
    const d = await serve(s, { pollMs: 20 });
    const total = events.length;
    const pending = readSse(d, `/api/night/${EPOCH}/events`, 2, {
      "Last-Event-ID": String(total - 1),
    });
    // The second event only exists after the client connected.
    setTimeout(() => {
      writeFileSync(
        join(s.runDir, "events.jsonl"),
        [...events, ev("module_started", 200, "acme/shop", "web")]
          .map((e) => `${JSON.stringify(e)}\n`)
          .join(""),
      );
    }, 100);
    expect((await pending).ids).toEqual([String(total), String(total + 1)]);
  });

  it("holds a torn last line back until it is complete, and counts it once", () => {
    const s = makeScratch();
    const file = join(s.runDir, "events.jsonl");
    writeFileSync(file, `${JSON.stringify(ev("a", 0))}\n{"ts":`);
    const out: string[] = [];
    const stop = tailEvents(file, 0, (c) => out.push(c), 10_000, 10_000);
    stop();
    expect(out.join("")).toMatch(/^id: 1\n/);
    expect(out).toHaveLength(1);
  });

  it("sends a comment line as keep-alive and stops on disconnect", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, []);
    const d = await serve(s, { keepAliveMs: 30, pollMs: 20 });
    const text = await new Promise<string>((done) => {
      const req = request(
        { host: d.host, port: d.port, path: `/api/night/${EPOCH}/events` },
        (res) => {
          let got = "";
          res.on("data", (c: Buffer) => {
            got += c.toString("utf8");
            if (got.includes(": keep-alive")) {
              req.destroy();
              done(got);
            }
          });
        },
      );
      req.on("error", () => {});
      req.end();
    });
    expect(text).toContain(": keep-alive");
  });
});

describe("POST /api/approvals/<id>", () => {
  async function post(d: Dashboard, id: string, body: string, token?: string) {
    return fetch(`${d.url}api/approvals/${id}`, {
      method: "POST",
      headers: { ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) },
      body,
    });
  }
  async function queue(s: Scratch): Promise<string> {
    const record = await requestApproval(s.approvalStore, {
      key: "k",
      epoch: EPOCH,
      agent: "dispatcher",
      repo: "r",
      module: "m",
      action: "merge",
      reason: "why",
      arguments: {},
    });
    return record.id;
  }

  it("answers 404 when no token is configured", async () => {
    const s = makeScratch();
    const d = await serve(s);
    expect((await post(d, "x", "{}", TOKEN)).status).toBe(404);
  });

  it("answers 401 for a missing or wrong token", async () => {
    const s = makeScratch();
    const events: string[] = [];
    const d = await serve(s, { approvalToken: TOKEN, onEvent: (e) => events.push(e.kind) });
    expect((await post(d, "x", "{}")).status).toBe(401);
    expect((await post(d, "x", "{}", "wrong")).status).toBe(401);
    expect(events).toContain("dashboard_approval_unauthorized");
  });

  it("compares tokens in constant time, whatever the length", () => {
    expect(tokenMatches("a", "a")).toBe(true);
    expect(tokenMatches("a", "ab")).toBe(false);
    expect(tokenMatches("", "ab")).toBe(false);
  });

  it("approves and rejects through the core approvals", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, smallNight());
    const id = await queue(s);
    const events: string[] = [];
    const d = await serve(s, { approvalToken: TOKEN, onEvent: (e) => events.push(e.kind) });
    const res = await post(d, id, JSON.stringify({ decision: "approve", reason: "ok" }), TOKEN);
    expect(res.status).toBe(200);
    expect((await listApprovals(s.approvalStore, { status: "approved" })).map((r) => r.id)).toEqual(
      [id],
    );
    expect(events).toContain("approval_decided");
    expect((await post(d, id, JSON.stringify({ decision: "reject" }), TOKEN)).status).toBe(404);
    expect(events).toContain("dashboard_approval_failed");
  });

  it("rejects a request", async () => {
    const s = makeScratch();
    const id = await queue(s);
    const d = await serve(s, { approvalToken: TOKEN });
    expect((await post(d, id, JSON.stringify({ decision: "reject" }), TOKEN)).status).toBe(200);
    expect(await listApprovals(s.approvalStore, { status: "rejected" })).toHaveLength(1);
  });

  it("refuses a bad body with 400", async () => {
    const s = makeScratch();
    const d = await serve(s, { approvalToken: TOKEN });
    expect((await post(d, "x", "not json", TOKEN)).status).toBe(400);
    expect((await post(d, "x", JSON.stringify({ decision: "maybe" }), TOKEN)).status).toBe(400);
    expect(
      (await post(d, "x", JSON.stringify({ decision: "approve", reason: 5 }), TOKEN)).status,
    ).toBe(400);
  });

  it("refuses a body over 16 KiB with 413", async () => {
    const s = makeScratch();
    const d = await serve(s, { approvalToken: TOKEN });
    const big = JSON.stringify({ decision: "approve", reason: "x".repeat(MAX_BODY_BYTES) });
    expect((await post(d, "x", big, TOKEN)).status).toBe(413);
  });

  it("allows only POST on the route and GET elsewhere", async () => {
    const s = makeScratch();
    const d = await serve(s, { approvalToken: TOKEN });
    expect((await fetch(`${d.url}api/approvals/x`)).status).toBe(405);
    expect((await fetch(`${d.url}api/nights`, { method: "DELETE" })).status).toBe(405);
  });
});

describe("static files", () => {
  it("serves the page and styles from public/", async () => {
    const s = makeScratch();
    const d = await serve(s);
    const page = await raw(d, "/");
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).not.toMatch(/https?:\/\/(?!localhost)/);
    expect((await raw(d, "/style.css")).headers["content-type"]).toContain("text/css");
  });

  it("refuses paths outside public/, encoded or not, and source files", async () => {
    const s = makeScratch();
    const d = await serve(s);
    for (const path of [
      "/..%2f..%2fpackage.json",
      "/%2e%2e/package.json",
      "/%2e%2e%2f%2e%2e%2fpackage.json",
      "/..%5c..%5cpackage.json",
      "/%00",
      "/%E0%A4%A",
      "/app.ts",
      "/missing.html",
    ]) {
      const res = await raw(d, path);
      expect(res.status, path).toBe(404);
      expect(res.body).not.toContain("@sunset-shift");
    }
  });

  it("does not follow a symbolic link out of public/", async () => {
    const s = makeScratch();
    const publicDir = join(s.root, "public");
    mkdirSync(publicDir);
    writeFileSync(join(s.root, "secret.css"), "body{}");
    symlinkSync(join(s.root, "secret.css"), join(publicDir, "link.css"));
    writeFileSync(join(publicDir, "ok.css"), "body{}");
    const d = await serve(s, { publicDir });
    expect((await raw(d, "/link.css")).status).toBe(404);
    expect((await raw(d, "/ok.css")).status).toBe(200);
  });
});

describe("a large night", () => {
  it("answers for 200 modules and 50,000 events in under two seconds", async () => {
    const s = makeScratch();
    const lines: string[] = [];
    for (let i = 0; i < 200; i += 1) {
      lines.push(
        JSON.stringify(ev("module_queued", i, `repo${i % 10}`, `m${i}`, { dependsOn: [] })),
      );
    }
    for (let i = 0; i < 200; i += 1) {
      const kind = i % 4 === 0 ? "module_refused" : "module_merged";
      lines.push(
        JSON.stringify(ev("module_started", 300 + i, `repo${i % 10}`, `m${i}`, undefined, 1)),
      );
      lines.push(
        JSON.stringify(ev(kind, 400 + i, `repo${i % 10}`, `m${i}`, { reason: "r", evidence: "e" })),
      );
    }
    for (let i = 0; lines.length < 50_000; i += 1) {
      lines.push(
        JSON.stringify(
          ev("controller.heartbeat", 1000 + i, undefined, undefined, {
            inProgress: [{ module: `repo${i % 10}/m${i % 200}`, step: "s" }],
          }),
        ),
      );
    }
    writeFileSync(join(s.runDir, "events.jsonl"), `${lines.join("\n")}\n`);
    const d = await serve(s);
    const started = performance.now();
    const res = await raw(d, `/api/night/${EPOCH}`);
    const elapsed = performance.now() - started;
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).modules).toHaveLength(200);
    expect(elapsed).toBeLessThan(2_000);
  });
});

describe("epoch validation", () => {
  it("refuses `../` and `%2e%2e` as an epoch", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, smallNight());
    const d = await serve(s);
    for (const epoch of [
      "../",
      "..",
      "%2e%2e",
      "%2e%2e%2f",
      "..%2f..",
      "2026-12-18%2f..",
      "2026-12-1",
    ]) {
      for (const suffix of ["", "/log", "/events"]) {
        const res = await raw(d, `/api/night/${epoch}${suffix}`);
        expect(res.status, `${epoch}${suffix}`).toBe(404);
      }
    }
  });
});

describe("Host and Origin checks", () => {
  function withHeaders(
    d: Dashboard,
    headers: Record<string, string | undefined>,
    path = "/api/nights",
    method = "GET",
  ): Promise<number> {
    const clean = Object.fromEntries(
      Object.entries(headers).filter((e): e is [string, string] => e[1] !== undefined),
    );
    return new Promise((done, fail) => {
      const req = request({ host: d.host, port: d.port, path, method, headers: clean }, (res) => {
        res.resume();
        res.on("end", () => done(res.statusCode ?? 0));
      });
      req.on("error", fail);
      req.end();
    });
  }

  it("answers the loopback names and the configured host with the bound port", async () => {
    const d = await serve(makeScratch());
    for (const name of ["127.0.0.1", "localhost", "[::1]", "LOCALHOST"])
      expect(await withHeaders(d, { Host: `${name}:${d.port}` }), name).toBe(200);
  });

  it("answers the configured host", async () => {
    const d = await serve(makeScratch(), { host: "127.0.0.1" });
    expect(await withHeaders(d, { Host: `127.0.0.1:${d.port}` })).toBe(200);
  });

  it("refuses a foreign host, a wrong port and a port-less host with 421", async () => {
    const d = await serve(makeScratch());
    expect(await withHeaders(d, { Host: "evil.example.test" })).toBe(421);
    expect(await withHeaders(d, { Host: `evil.example.test:${d.port}` })).toBe(421);
    expect(await withHeaders(d, { Host: `127.0.0.1:${d.port + 1}` })).toBe(421);
    expect(await withHeaders(d, { Host: "localhost" })).toBe(421);
  });

  it("refuses an Origin that is not the same origin with 403", async () => {
    const d = await serve(makeScratch());
    const host = `127.0.0.1:${d.port}`;
    expect(await withHeaders(d, { Host: host, Origin: "http://evil.example.test" })).toBe(403);
    expect(await withHeaders(d, { Host: host, Origin: "null" })).toBe(403);
    expect(await withHeaders(d, { Host: host, Origin: `http://localhost:${d.port}` })).toBe(403);
    expect(await withHeaders(d, { Host: host, Origin: `http://${host}` })).toBe(200);
  });

  it("accepts the public host and origin, and still refuses any other", async () => {
    const publicUrl = "https://night.example.test";
    const d = await serve(makeScratch(), { publicUrl });
    expect(await withHeaders(d, { Host: "night.example.test", Origin: publicUrl })).toBe(200);
    expect(await withHeaders(d, { Host: "night.example.test" })).toBe(200);
    expect(await withHeaders(d, { Host: "other.example.test" })).toBe(421);
    expect(
      await withHeaders(d, { Host: "night.example.test", Origin: "https://other.example.test" }),
    ).toBe(403);
    expect(await withHeaders(d, { Host: `127.0.0.1:${d.port}`, Origin: publicUrl })).toBe(403);
  });

  it("refuses a plain-http origin on the public host, which takes only its https origin", async () => {
    const publicUrl = "https://night.example.test";
    const d = await serve(makeScratch(), { publicUrl });
    expect(
      await withHeaders(d, { Host: "night.example.test", Origin: "http://night.example.test" }),
    ).toBe(403);
    expect(await withHeaders(d, { Host: "night.example.test", Origin: publicUrl })).toBe(200);
  });

  it("refuses a cross-origin approval before it reads the token", async () => {
    const d = await serve(makeScratch(), { approvalToken: TOKEN });
    const status = await withHeaders(
      d,
      {
        Host: `127.0.0.1:${d.port}`,
        Origin: "http://evil.example.test",
        Authorization: `Bearer ${TOKEN}`,
      },
      "/api/approvals/x",
      "POST",
    );
    expect(status).toBe(403);
  });
});

describe("a missing browser build", () => {
  it("names the build command instead of a bare 404", async () => {
    const s = makeScratch();
    const publicDir = join(s.root, "public-empty");
    mkdirSync(publicDir);
    const d = await serve(s, { publicDir });
    for (const path of ["/app.js", "/logic.js"]) {
      const res = await raw(d, path);
      expect(res.status).toBe(404);
      expect(res.body).toContain("tsc -p packages/dashboard/tsconfig.public.json");
    }
    expect((await raw(d, "/other.js")).body).not.toContain("tsc -p");
  });
});
