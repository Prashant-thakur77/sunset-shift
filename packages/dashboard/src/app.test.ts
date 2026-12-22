// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Tests run from the repository root. `import.meta.url` is not a file URL under happy-dom.
const PUBLIC = resolve("packages", "dashboard", "public");
const page = readFileSync(join(PUBLIC, "index.html"), "utf8");
const body = page.slice(page.indexOf("<body>") + 6, page.lastIndexOf("</body>"));

const EVIL = "<img src=x onerror=alert(1)>";

function module(repo: string, name: string, state: string, extra: Record<string, unknown> = {}) {
  return {
    repo,
    module: name,
    state,
    lane: state === "queued" ? "notStarted" : state,
    reason: null,
    cause: null,
    dependencies: [],
    pullRequest: null,
    attempts: 1,
    links: {},
    ...extra,
  };
}

function night(overrides: Record<string, unknown> = {}) {
  return {
    epoch: "2026-12-18",
    startedAt: "2026-12-18T02:00:00.000Z",
    lastEventAt: "2026-12-18T02:10:00.000Z",
    finished: false,
    modules: [
      module("acme/shop", "core", "merged", { pullRequest: "https://example.test/pr/1" }),
      module("acme/shop", "web", "running", { dependencies: ["acme/shop/core"], attempts: 2 }),
      module("acme/api", "db", "refused", {
        reason: "attempt_limit: /home/x gone",
        cause: "Ran out of attempts",
        links: { sonar: "https://sonar.example.test/p", gitar: "javascript:alert(1)" },
      }),
      module("acme/idle", "one", "queued"),
    ],
    inProgress: { repo: "acme/shop", module: "web", step: "codemod" },
    budget: { usedUsd: 5, reportedUsd: 4.5, estimatedUsd: 0.5, capUsd: 25, capFrom: "night" },
    shift: {
      openedAt: "2026-12-18T02:00:00.000Z",
      endedAt: "2026-12-18T02:10:00.000Z",
      scoutingSince: null,
      window: { start: "22:00", end: "05:00", timeZone: "UTC" },
    },
    durability: { kills: 1, stepsResumed: 1, journalHits: 4, stepsRunAgain: 0 },
    approvals: [
      { id: "a1", action: "merge", reason: "big change", repo: "acme/shop", module: "core" },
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
      kind: "module_started",
      repo: "acme/shop",
      module: "core",
    },
    plain: "02:00  dispatcher  acme/shop core started",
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
    plain: "02:00  challenger  acme/api db refused",
  },
  {
    id: 3,
    event: { ts: "2026-12-18T02:01:00.000Z", agent: "controller", kind: "controller.heartbeat" },
    plain: null,
  },
];

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((message: MessageEvent<string>) => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  emit(row: (typeof EVENTS)[number] | undefined): void {
    if (row === undefined) return;
    this.onmessage?.({
      lastEventId: String(row.id),
      data: JSON.stringify({ event: row.event, plain: row.plain }),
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

const text = (id: string) => document.getElementById(id)?.textContent ?? "";
const lamp = (key: string) =>
  document.querySelector<HTMLButtonElement>(`[data-focus="lamp:${key}"]`);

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
  // The page goes away: a replay still playing stops before the document is emptied.
  dispatchEvent(new Event("pagehide"));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-theme");
});

describe("the live page", () => {
  it("draws the header, the counts, the board, the inbox, durability and the burn-down", async () => {
    await load();
    expect(calls[0]?.path).toBe("/api/nights");
    expect(FakeEventSource.instances[0]?.url).toBe("/api/night/2026-12-18/events");
    expect(
      Array.from(document.querySelectorAll("#night option")).map((o) => o.textContent),
    ).toEqual(["2026-12-18", "2026-12-17"]);
    expect(text("shift")).toMatch(
      /^On shift since 02:00 UTC, \d+ h \d+ min so far\.$|^On shift since 02:00 UTC, \d+ min so far\.$/,
    );
    expect(text("budget")).toBe("$5.00 of $25.00");
    expect(text("estimate")).toBe("$0.50 of it estimated");
    expect(text("effects")).toBe("0 repeated side effects");
    expect(document.querySelector("#links a")?.getAttribute("href")).toBe(
      "https://trace.example.test/t/1",
    );

    const counts = Array.from(document.querySelectorAll<HTMLButtonElement>("#counts button"));
    expect(counts.map((c) => c.querySelector(".word")?.textContent)).toEqual([
      "Merged",
      "Refused",
      "Waiting for you",
      "Stopped",
      "Skipped",
      "Running",
      "Not started",
    ]);
    expect(counts.map((c) => c.querySelector(".number")?.textContent)).toEqual([
      "1",
      "1",
      "0",
      "0",
      "0",
      "1",
      "1",
    ]);
    expect(counts[2]?.classList.contains("zero")).toBe(true);

    const lines = Array.from(document.querySelectorAll("#lines .line"));
    expect(lines.map((l) => l.querySelector(".name")?.textContent)).toEqual(["shop", "api"]);
    expect(text("total")).toBe("4 modules");
    expect(lines[0]?.querySelector(".note-text")?.textContent).toBe("web: codemod");
    expect(lines[1]?.querySelector(".note-text")?.textContent).toBe("Ran out of attempts");
    expect(document.querySelectorAll("#stations .station-name")).toHaveLength(9);
    expect(lines[0]?.querySelectorAll(".tick")).toHaveLength(9);
    expect(
      Array.from(lines[0]?.querySelectorAll(".lamp") ?? []).map((l) =>
        l.getAttribute("aria-label"),
      ),
    ).toEqual(["web, running at Yard", "core, merged at Main"]);
    expect(text("not-started-summary")).toBe("1 repository not started tonight");
    expect(text("not-started-list")).toBe("idle");

    expect(document.getElementById("earlier")?.hidden).toBe(true);
    expect(document.getElementById("token-field")?.hidden).toBe(false);
    expect(document.querySelectorAll("#approvals li")).toHaveLength(2);
    expect(document.querySelector("#approvals .pr a")?.getAttribute("href")).toBe(
      "https://example.test/pr/1",
    );
    expect(text("durability")).toBe("1 kill, 4 steps read from the journal, 0 run again.");
    const labels = Array.from(document.querySelectorAll("#burn svg text")).map(
      (t) => t.textContent,
    );
    expect(labels).toEqual(expect.arrayContaining(["02:00", "02:05 UTC", "2 left"]));
    expect(document.getElementById("replay-label")).toBeNull();
  });

  it("filters the board with a count", async () => {
    await load();
    const refused = document.querySelector<HTMLButtonElement>('[data-focus="count:refused"]');
    refused?.click();
    expect(refused?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelectorAll("#lines .line")).toHaveLength(1);
    expect(document.getElementById("not-started")?.hidden).toBe(true);
    refused?.click();
    expect(document.querySelectorAll("#lines .line")).toHaveLength(2);
  });

  it("shows the plain log, every event on request, and evidence as text", async () => {
    await load();
    const source = FakeEventSource.instances[0];
    for (const row of EVENTS) source?.emit(row);
    expect(document.querySelectorAll("#spacer .row")).toHaveLength(2);
    const first = document.querySelector("#spacer .row");
    expect(first?.querySelector(".time")?.textContent).toBe("02:00");
    expect(first?.querySelector(".agent")?.textContent).toBe("dispatcher");
    // The owner is dropped from the repository name.
    expect(first?.querySelector(".text")?.textContent).toBe("shop core started");
    const every = document.getElementById("every-event") as HTMLInputElement;
    every.checked = true;
    every.dispatchEvent(new Event("change"));
    expect(document.querySelectorAll("#spacer .row")).toHaveLength(3);
    expect(document.querySelector("#spacer .row:last-child")?.textContent).toContain(
      "controller.heartbeat",
    );

    document.querySelector<HTMLButtonElement>("#spacer .refusal button")?.click();
    const evidence = document.getElementById("evidence");
    expect(evidence?.hidden).toBe(false);
    expect(evidence?.textContent).toContain(EVIL);
    expect(document.querySelector("img")).toBeNull();
    expect(evidence?.querySelector("*")).toBeNull();
  });

  it("offers a way back to live after the reader scrolls up", async () => {
    await load();
    const box = document.getElementById("log") as HTMLElement;
    Object.defineProperty(box, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(box, "clientHeight", { value: 300, configurable: true });
    box.scrollTop = 0;
    box.dispatchEvent(new Event("scroll"));
    const back = document.getElementById("back-to-live") as HTMLButtonElement;
    expect(back.hidden).toBe(false);
    back.click();
    expect(back.hidden).toBe(true);
  });

  it("says when there is no night yet", async () => {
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
    expect(text("shift")).toBe("No nights yet.");
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it("is dark by default and switches to light", async () => {
    await load();
    const button = document.getElementById("theme") as HTMLButtonElement;
    button.click();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.dataset.theme).toBe("light");
    button.click();
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("shows the token field only with an approval, and a quiet line without", async () => {
    current = night({
      budget: { usedUsd: 1, estimatedUsd: 0, capUsd: null },
      burnDown: [],
      approvals: [],
      eol: [],
      finished: true,
      durability: { kills: 0, stepsResumed: 0, journalHits: 0, stepsRunAgain: 2 },
    });
    await load();
    expect(document.getElementById("token-field")?.hidden).toBe(true);
    expect(text("approvals")).toBe("Nothing waits for a person.");
    expect(text("budget")).toBe("$1.00, no cap set");
    expect(text("estimate")).toBe("");
    expect(text("effects")).toBe("2 repeated side effects");
    expect(text("shift")).toBe("Off shift: worked 02:00 to 02:10 UTC, 10 min.");
    expect(text("durability")).toBe(
      "No crash this night. 0 steps read from the journal, 2 run again.",
    );
    expect(text("burn")).toBe("No events yet.");
  });

  it("sends a decision with the bearer token and reports the answer", async () => {
    await load();
    expect(document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]')?.disabled).toBe(
      true,
    );
    enableToken();
    document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]')?.click();
    await settle();
    const post = calls.find((c) => c.init?.method === "POST");
    expect(post?.path).toBe("/api/approvals/a1");
    const headers = (post?.init?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok");
    expect(text("approval-status")).toBe("Sent: approve");
    postOk = false;
    document.querySelector<HTMLButtonElement>('[data-focus="reject:a2"]')?.click();
    await settle();
    expect(text("approval-status")).toBe("Refused (401)");
  });
});

describe("the detail panel", () => {
  it("opens on a lamp, keeps focus, writes the address, and Escape gives focus back", async () => {
    await load("?epoch=2026-12-18");
    const db = lamp("acme/api/db");
    db?.focus();
    db?.click();
    expect(document.getElementById("detail")?.hidden).toBe(false);
    expect(document.activeElement).toBe(db);
    expect(new URLSearchParams(location.search).get("module")).toBe("acme/api/db");
    expect(new URLSearchParams(location.search).get("epoch")).toBe("2026-12-18");
    expect(text("detail-coordinate")).toBe("acme/api/db");
    expect(text("detail-cause")).toBe("Ran out of attempts");
    expect(text("detail-reason")).toBe("attempt_limit: /home/x gone");
    expect((document.getElementById("detail-reason-box") as HTMLDetailsElement).open).toBe(false);
    expect(
      Array.from(document.querySelectorAll("#detail-links a")).map((a) => a.textContent),
    ).toEqual(["SonarQube"]);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.getElementById("detail")?.hidden).toBe(true);
    expect(document.activeElement).toBe(db);
    expect(new URLSearchParams(location.search).get("module")).toBeNull();
  });

  it("outlines the dependencies and moves with the arrow keys", async () => {
    await load("?module=acme%2Fshop%2Fweb");
    expect(document.getElementById("detail")?.hidden).toBe(false);
    expect(lamp("acme/shop/core")?.classList.contains("related")).toBe(true);
    expect(text("detail-facts")).toContain("acme/shop/core");
    const web = lamp("acme/shop/web");
    web?.focus();
    // Lamps stand at their stations: web (Yard) comes before core (Main) along the track.
    web?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement).toBe(lamp("acme/shop/core"));
    expect(text("detail-coordinate")).toBe("acme/shop/core");
    lamp("acme/shop/core")?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(text("detail-coordinate")).toBe("acme/api/db");
    document.getElementById("detail-close")?.click();
    expect(document.getElementById("detail")?.hidden).toBe(true);
    expect(document.activeElement).toBe(lamp("acme/api/db"));
  });

  it("ignores a module in the address that the night does not have", async () => {
    await load("?module=nope");
    expect(document.getElementById("detail")?.hidden).toBe(true);
    expect(location.search).toBe("");
  });
});

describe("a fleet of 500 modules", () => {
  it("draws one line per started repository and one collapsed row", async () => {
    const modules = [];
    for (let r = 0; r < 100; r += 1)
      for (let m = 0; m < 5; m += 1)
        modules.push(
          module(
            `fleet/repo-${String(r).padStart(3, "0")}`,
            `m${m}`,
            r < 36 ? (m === 0 ? "merged" : "parked") : "queued",
          ),
        );
    current = night({ modules, approvals: [], inProgress: null });
    await load();
    expect(document.querySelectorAll("#lines .line")).toHaveLength(36);
    // Four parked modules at the Yard do not fit beside it: one counted lamp, and the merged one.
    expect(document.querySelectorAll("#lines .lamp")).toHaveLength(72);
    expect(document.querySelector("#lines .lamp.count")?.textContent).toBe("4");
    expect(text("not-started-summary")).toBe("64 repositories not started tonight");
    expect(document.querySelectorAll("#not-started-list li")).toHaveLength(64);
    expect((document.getElementById("not-started") as HTMLDetailsElement).open).toBe(false);
    // One tab stop on the board: the arrow keys move along it.
    expect(document.querySelectorAll('#lines .lamp[tabindex="0"]')).toHaveLength(1);
  });
});

describe("focus survives a refresh", () => {
  it("keeps focus on an Approve button and on a lamp across the 5 s refresh", async () => {
    await load();
    enableToken();
    const approve = document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]');
    approve?.focus();
    current = night({
      budget: { usedUsd: 6, capUsd: 25 },
      approvals: [
        { id: "a0", action: "new", reason: "first now", repo: null, module: null },
        ...night().approvals,
      ],
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(text("budget")).toBe("$6.00 of $25.00");
    expect(document.querySelectorAll("#approvals li")).toHaveLength(3);
    expect(document.querySelector('[data-focus="approve:a1"]')).toBe(approve);
    expect(document.activeElement).toBe(approve);

    const core = lamp("acme/shop/core");
    core?.focus();
    current = night({
      modules: night().modules.map((m) =>
        m.module === "web" ? { ...m, state: "merged", lane: "merged" } : m,
      ),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(document.activeElement).toBe(core);
    expect(lamp("acme/shop/web")?.classList.contains("changed")).toBe(true);
  });

  it("puts focus back on the replacement when a focused node is replaced", async () => {
    await load();
    enableToken();
    const old = document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]');
    old?.focus();
    const item = old?.closest<HTMLElement>("li");
    if (item !== null && item !== undefined) item.dataset.key = "unmatched";
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    const fresh = document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]');
    expect(fresh).not.toBe(old);
    expect(document.activeElement).toBe(fresh);
  });
});

describe("counted lamps and earlier nights", () => {
  it("shows a counted lamp's number in its text and says how many finished earlier", async () => {
    current = night({
      modules: ["a", "b", "c"].map((name) => module("acme/many", name, "merged", { station: 8 })),
      finishedEarlier: 9,
    });
    await load();
    const counted = document.querySelector<HTMLButtonElement>("#lines .lamp.count");
    expect(counted?.textContent).toBe("3");
    expect(counted?.classList.contains("lane-merged")).toBe(true);
    expect(text("earlier")).toBe("9 modules were finished on an earlier night");
    expect(document.getElementById("earlier")?.hidden).toBe(false);
  });
});

describe("a replay", () => {
  it("writes nothing more once it is stopped", async () => {
    await load("?epoch=2026-12-18&speed=600");
    await vi.waitFor(() => expect(document.querySelectorAll("#spacer .row")).toHaveLength(1));
    dispatchEvent(new Event("pagehide"));
    await new Promise((done) => setTimeout(done, 200));
    expect(document.querySelectorAll("#spacer .row")).toHaveLength(1);
    // The refusal of the second row never reached the board: acme/api is still not started.
    expect(lamp("acme/api/db")).toBeNull();
  });

  it("shows the label and plays the log without sending decisions", async () => {
    await load("?epoch=2026-12-18&speed=600");
    await vi.waitFor(() => expect(document.querySelectorAll("#spacer .row")).toHaveLength(2));
    expect(text("replay-label")).toBe("REPLAY \u00D7600");
    expect(calls.map((c) => c.path)).toContain("/api/night/2026-12-18/log");
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(lamp("acme/api/db")?.getAttribute("aria-label")).toBe("db, refused at Yard");
    enableToken();
    expect(document.querySelector<HTMLButtonElement>('[data-focus="approve:a1"]')?.disabled).toBe(
      true,
    );
  });
});

describe("the address", () => {
  it("refuses an epoch that is not a date, says so, and never puts it in a URL", async () => {
    await load("?epoch=..%2F..%2Fetc");
    expect(text("notice")).toMatch(/not a date/);
    for (const call of calls) expect(call.path).not.toContain("..");
    expect(FakeEventSource.instances[0]?.url).toBe("/api/night/2026-12-18/events");
  });

  it("uses a valid epoch from the address and switches nights with the select", async () => {
    const assign = vi.fn();
    const address = new URL("/?epoch=2026-12-17", location.href);
    vi.stubGlobal("location", Object.assign(address, { assign }));
    await load("?epoch=2026-12-17");
    expect(calls.map((c) => c.path)).toContain("/api/night/2026-12-17");
    expect(FakeEventSource.instances[0]?.url).toBe("/api/night/2026-12-17/events");
    const select = document.getElementById("night") as HTMLSelectElement;
    select.value = "2026-12-18";
    select.dispatchEvent(new Event("change"));
    expect(assign).toHaveBeenCalledWith(expect.stringContaining("epoch=2026-12-18"));
  });
});
