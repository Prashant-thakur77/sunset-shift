// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Tests run from the repository root. `import.meta.url` is not a file URL under happy-dom.
const PUBLIC = resolve("packages", "dashboard", "public");
const page = readFileSync(join(PUBLIC, "index.html"), "utf8");
const body = page.slice(page.indexOf("<body>") + 6, page.lastIndexOf("</body>"));

const EVIL = "<img src=x onerror=alert(1)>";

function night(overrides: Record<string, unknown> = {}) {
  return {
    epoch: "2026-12-18",
    startedAt: "2026-12-18T02:00:00.000Z",
    lastEventAt: "2026-12-18T02:10:00.000Z",
    finished: false,
    modules: [
      {
        repo: "acme/shop",
        module: "core",
        state: "merged",
        reason: null,
        dependencies: [],
        pullRequest: null,
        attempts: 1,
        links: {},
      },
      {
        repo: "acme/shop",
        module: "web",
        state: "running",
        reason: null,
        dependencies: ["acme/shop/core"],
        pullRequest: null,
        attempts: 2,
        links: {},
      },
      {
        repo: "acme/api",
        module: "db",
        state: "refused",
        reason: "build_failed",
        dependencies: [],
        pullRequest: null,
        attempts: 1,
        links: {},
      },
    ],
    inProgress: { repo: "acme/shop", module: "web", step: "codemod" },
    budget: { usedUsd: 5, capUsd: 25 },
    durability: { kills: 1, stepsResumed: 1, journalHits: 1, stepsRunAgain: 1 },
    approvals: [
      { id: "a1", action: "merge", reason: "big change", repo: "acme/shop", module: "web" },
      { id: "a2", action: "push", reason: "needs eyes", repo: null, module: null },
    ],
    eol: [{ label: "Java 8", endOfLife: "2030-12-31", days: 1000 }],
    burnDown: [
      { ts: "2026-12-18T02:00:00.000Z", left: 3 },
      { ts: "2026-12-18T02:05:00.000Z", left: 2 },
    ],
    links: { trace: "https://trace.example.test/t/1" },
    ...overrides,
  };
}

const EVENTS = [
  {
    id: 1,
    event: {
      ts: "2026-12-18T02:00:00.000Z",
      agent: "dispatcher",
      kind: "module_queued",
      repo: "acme/shop",
      module: "core",
    },
  },
  {
    id: 2,
    event: {
      ts: "2026-12-18T02:00:30.000Z",
      agent: "challenger",
      kind: "module_refused",
      repo: "acme/api",
      module: "db",
      data: { reason: "<b>bad</b>", evidence: EVIL },
    },
  },
];

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((message: MessageEvent<string>) => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  emit(id: number, event: unknown): void {
    this.onmessage?.({
      lastEventId: String(id),
      data: JSON.stringify(event),
    } as MessageEvent<string>);
  }
}

let current = night();
let calls: { path: string; init?: RequestInit }[] = [];
let postOk = true;

function fakeFetch(path: string, init?: RequestInit): Promise<Response> {
  calls.push(init === undefined ? { path } : { path, init });
  const json = (value: unknown, ok = true, status = 200) =>
    Promise.resolve({ ok, status, json: () => Promise.resolve(value) } as Response);
  if (init?.method === "POST") return json({}, postOk, postOk ? 200 : 401);
  if (path === "/api/nights") return json({ epochs: ["2026-12-18", "2026-12-17"] });
  if (path.endsWith("/log")) return json({ events: EVENTS });
  if (path.startsWith("/api/night/")) return json(current);
  return json({}, false, 404);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0));
}

async function load(search = ""): Promise<void> {
  vi.resetModules();
  document.body.innerHTML = body;
  history.replaceState({}, "", `/${search}`);
  await import("../public/app.ts");
  await settle();
}

function enableToken(): void {
  const input = document.getElementById("token") as HTMLInputElement;
  input.value = "tok";
  input.dispatchEvent(new Event("input"));
}

beforeEach(() => {
  current = night();
  calls = [];
  postOk = true;
  FakeEventSource.instances = [];
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  vi.stubGlobal("EventSource", FakeEventSource);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the live page", () => {
  it("renders tiles, the header, the log, the inbox and the burn-down", async () => {
    await load();
    expect(calls[0]?.path).toBe("/api/nights");
    expect(calls.map((c) => c.path)).toContain("/api/night/2026-12-18");
    expect(FakeEventSource.instances[0]?.url).toBe("/api/night/2026-12-18/events");

    const tiles = Array.from(document.querySelectorAll(".tile"));
    expect(tiles).toHaveLength(3);
    expect(tiles.map((t) => t.className)).toEqual(
      expect.arrayContaining(["tile merged", "tile running", "tile refused"]),
    );
    expect(document.querySelector(".repo h3")?.textContent).toBe("acme/api");
    expect(document.getElementById("epoch")?.textContent).toBe("2026-12-18");
    expect(document.getElementById("budget")?.textContent).toBe("$5.00 of $25.00");
    expect(document.getElementById("in-progress")?.textContent).toContain("acme/shop/web, codemod");
    expect(document.querySelectorAll("#counters dt")).toHaveLength(4);
    expect(document.querySelector("#links a")?.getAttribute("href")).toBe(
      "https://trace.example.test/t/1",
    );
    expect(document.querySelector("#burn svg")).not.toBeNull();
    expect(document.getElementById("replay-label")).toBeNull();
    expect(document.querySelectorAll("#approvals li")).toHaveLength(2);

    const source = FakeEventSource.instances[0];
    source?.emit(1, EVENTS[0]?.event);
    source?.emit(2, EVENTS[1]?.event);
    expect(document.querySelectorAll("#spacer .row")).toHaveLength(2);
    expect(document.querySelector("#spacer .refusal")?.textContent).toContain("REFUSED");
    document.getElementById("log")?.dispatchEvent(new Event("scroll"));
    expect(document.querySelectorAll("#spacer .row")).toHaveLength(2);
  });

  it("shows evidence containing <img onerror> as text", async () => {
    await load();
    const source = FakeEventSource.instances[0];
    source?.emit(2, EVENTS[1]?.event);
    const button = document.querySelector<HTMLButtonElement>("#spacer .refusal button");
    button?.click();
    const evidence = document.getElementById("evidence");
    expect(evidence?.hidden).toBe(false);
    expect(evidence?.textContent).toContain(EVIL);
    expect(evidence?.textContent).toContain("<b>bad</b>");
    expect(document.querySelector("img")).toBeNull();
    expect(evidence?.querySelector("*")).toBeNull();
  });

  it("says when there is no night yet", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ epochs: [] }) }),
      ),
    );
    await load();
    expect(document.getElementById("epoch")?.textContent).toBe("no nights yet");
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it("ignores a listed night that is not a date", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ epochs: ["../x"] }),
        }),
      ),
    );
    await load();
    expect(document.getElementById("epoch")?.textContent).toBe("no nights yet");
  });

  it("switches the theme", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    await load();
    const button = document.getElementById("theme") as HTMLButtonElement;
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("light");
    button.click();
    expect(document.documentElement.dataset.theme).toBe("dark");
    button.click();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("shows a cap-less budget and a night without events", async () => {
    current = night({
      budget: { usedUsd: 1, capUsd: null },
      burnDown: [],
      approvals: [],
      eol: [],
      startedAt: null,
      finished: true,
    });
    await load();
    expect(document.getElementById("budget")?.textContent).toBe("$1.00 of no cap set");
    expect(document.querySelector("#burn")?.textContent).toBe("No events yet.");
    expect(document.querySelector("#approvals li")?.textContent).toBe(
      "Nothing waits for a person.",
    );
  });

  it("draws the burn-down without an end-of-life entry", async () => {
    current = night({ eol: [] });
    await load();
    expect(document.querySelector("#burn svg text:last-child")?.textContent).toBe("modules left");
  });

  it("sends a decision with the bearer token and reports the answer", async () => {
    await load();
    enableToken();
    const approve = document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]');
    expect(approve?.disabled).toBe(false);
    approve?.click();
    await settle();
    const post = calls.find((c) => c.init?.method === "POST");
    expect(post?.path).toBe("/api/approvals/a1");
    const headers = (post?.init?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok");
    expect(document.getElementById("approval-status")?.textContent).toBe("Sent: approve");

    postOk = false;
    document.querySelector<HTMLButtonElement>('[data-focus="reject:a2"]')?.click();
    await settle();
    expect(document.getElementById("approval-status")?.textContent).toBe("Refused (401)");
  });

  it("keeps the buttons disabled without a token", async () => {
    await load();
    expect(document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]')?.disabled).toBe(
      true,
    );
  });
});

describe("focus survives a refresh", () => {
  it("keeps focus on an Approve button, and on a tile, across the 5 s refresh", async () => {
    await load();
    enableToken();
    const approve = document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]');
    const tile = document.querySelector<HTMLButtonElement>(".tile");
    expect(approve).not.toBeNull();
    approve?.focus();
    expect(document.activeElement).toBe(approve);

    current = night({
      budget: { usedUsd: 6, capUsd: 25 },
      modules: night().modules.map((m) => ({ ...m, attempts: m.attempts + 1 })),
      approvals: [
        { id: "a0", action: "new", reason: "first now", repo: null, module: null },
        ...night().approvals,
      ],
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();

    expect(document.getElementById("budget")?.textContent).toBe("$6.00 of $25.00");
    expect(document.querySelectorAll("#approvals li")).toHaveLength(3);
    expect(document.querySelector('[data-focus="approve:a1"]')).toBe(approve);
    expect(document.activeElement).toBe(approve);

    tile?.focus();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(document.activeElement).toBe(tile);
  });

  it("puts focus back on the replacement when the app has to replace a focused node", async () => {
    await load();
    enableToken();
    const old = document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]');
    old?.focus();
    expect(document.activeElement).toBe(old);
    // A node that lost its key cannot be matched, so the next refresh builds a new one.
    const item = old?.closest<HTMLElement>("li");
    if (item !== null && item !== undefined) item.dataset.key = "unmatched";
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    const fresh = document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]');
    expect(fresh).not.toBeNull();
    expect(fresh).not.toBe(old);
    expect(old?.isConnected).toBe(false);
    expect(document.activeElement).toBe(fresh);
  });

  it("keeps an Evidence button and its row while more lines arrive", async () => {
    await load();
    const source = FakeEventSource.instances[0];
    source?.emit(2, EVENTS[1]?.event);
    const button = document.querySelector<HTMLButtonElement>('[data-focus="evidence:2"]');
    button?.focus();
    source?.emit(3, { ...EVENTS[0]?.event, kind: "controller.heartbeat" });
    source?.emit(4, { ...EVENTS[0]?.event, kind: "controller.heartbeat" });
    expect(document.activeElement).toBe(button);
    expect(document.querySelectorAll("#spacer .row")).toHaveLength(3);
  });

  it("drops a decided approval and keeps the others", async () => {
    await load();
    const keep = document.querySelector('[data-focus="approve:a2"]');
    current = night({ approvals: [night().approvals[1]] });
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(document.querySelector('[data-focus="approve:a1"]')).toBeNull();
    expect(document.querySelector('[data-focus="approve:a2"]')).toBe(keep);
  });
});

describe("a replay", () => {
  it("shows the label and plays the log without sending decisions", async () => {
    await load("?epoch=2026-12-18&speed=600");
    await vi.waitFor(() => expect(document.querySelectorAll("#spacer .row")).toHaveLength(2));
    const label = document.getElementById("replay-label");
    expect(label?.textContent).toBe("REPLAY \u00D7600");
    expect(calls.map((c) => c.path)).toContain("/api/night/2026-12-18/log");
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(document.querySelectorAll("#spacer .row")).toHaveLength(2);
    expect(document.querySelectorAll(".tile")).toHaveLength(3);
    enableToken();
    expect(document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]')?.disabled).toBe(
      true,
    );
  });

  it("keeps the label for an unusable speed and uses speed 1", async () => {
    await load("?replay=1&speed=99999");
    await vi.waitFor(() => expect(document.querySelectorAll("#spacer .row")).toHaveLength(2), {
      timeout: 4_000,
    });
    expect(document.getElementById("replay-label")?.textContent).toBe("REPLAY \u00D71");
  }, 8_000);
});

describe("the address", () => {
  it("refuses an epoch that is not a date, says so, and never puts it in a URL", async () => {
    await load("?epoch=..%2F..%2Fetc");
    expect(document.getElementById("notice")?.textContent).toMatch(/not a date/);
    expect(calls[0]?.path).toBe("/api/nights");
    for (const call of calls) expect(call.path).not.toContain("..");
    expect(FakeEventSource.instances[0]?.url).toBe("/api/night/2026-12-18/events");
  });

  it("uses a valid epoch from the address", async () => {
    await load("?epoch=2026-12-17");
    expect(calls[0]?.path).toBe("/api/night/2026-12-17");
    expect(document.getElementById("notice")?.textContent).toBe("");
    expect(FakeEventSource.instances[0]?.url).toBe("/api/night/2026-12-17/events");
  });
});
