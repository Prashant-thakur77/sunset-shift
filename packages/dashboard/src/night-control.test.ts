import type { CrewEvent } from "@sunset-shift/core";
import { listApprovals, requestApproval } from "@sunset-shift/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { causeSentence, redactDeep, redactText } from "./night.js";
import { type Dashboard, presentEvent, startDashboard } from "./server.js";
import {
  EOL_FILE,
  EPOCH,
  makeScratch,
  type Scratch,
  writeEvents,
} from "./test-support/fixtures.js";

const open: Dashboard[] = [];
const HOME = "/home/alice";

beforeAll(() => {
  process.env.OMEGA_STORE_KEY = "ab".repeat(32);
});
afterEach(async () => {
  for (const d of open.splice(0)) await d.close();
});

async function serve(scratch: Scratch, capUsd?: number): Promise<Dashboard> {
  const dashboard = await startDashboard({
    runsDir: scratch.runsDir,
    port: 0,
    budgetDir: scratch.budgetDir,
    eolFile: EOL_FILE,
    approvalStore: scratch.approvalStore,
    ...(capUsd === undefined ? {} : { capUsd }),
    window: { start: "22:00", end: "05:00", timeZone: "UTC" },
    onEvent: () => {},
  });
  open.push(dashboard);
  return dashboard;
}

async function get(d: Dashboard, path: string): Promise<string> {
  const res = await fetch(`${d.url}${path.slice(1)}`);
  return res.text();
}

function at(ts: string, kind: string, extra: Partial<CrewEvent> = {}): CrewEvent {
  return { ts, epoch: EPOCH, agent: "controller", kind, ...extra };
}

const REPO = "fleet/shop";

function night(): CrewEvent[] {
  return [
    at("2026-12-17T18:00:00.000Z", "scout_started", {
      agent: "scout",
      repo: REPO,
      module: "g:core",
    }),
    at("2026-12-17T22:01:00.000Z", "controller.planned", { data: { capUsd: 40 } }),
    at("2026-12-17T22:02:00.000Z", "budget_checked", { agent: "pipeline", data: { capUsd: 30 } }),
    at("2026-12-17T22:03:00.000Z", "module_started", { repo: REPO, module: "g:core", attempt: 1 }),
    at("2026-12-17T22:30:00.000Z", "module_refused", {
      agent: "gatekeeper",
      repo: REPO,
      module: "g:core",
      data: {
        reason: `capture_failed: ${HOME}/work/shop/pom.xml does not build`,
        evidence: `see ${HOME}/logs/build.txt for the output`,
      },
    }),
    at("2026-12-17T22:31:00.000Z", "module_started", { repo: REPO, module: "g:web", attempt: 1 }),
    at("2026-12-17T22:40:00.000Z", "module_parked", {
      repo: REPO,
      module: "g:web",
      data: { reason: "needs approval" },
    }),
    at("2026-12-17T22:41:00.000Z", "module_parked", {
      repo: REPO,
      module: "g:api",
      data: { reason: "not started: the night's cap was reached" },
    }),
    at("2026-12-17T22:42:00.000Z", "scout_done", {
      agent: "scout",
      repo: "fleet/idle",
      module: "g:x",
    }),
    at("2026-12-17T22:43:00.000Z", "module_started", { repo: REPO, module: "g:ui", attempt: 1 }),
    at("2026-12-17T22:44:00.000Z", "module_merged", {
      agent: "gatekeeper",
      repo: REPO,
      module: "g:ui",
      data: { pullRequest: "https://example.test/pr/2" },
    }),
    at("2026-12-17T22:45:00.000Z", "controller.heartbeat", { data: { inProgress: [] } }),
    at("2026-12-18T04:46:00.000Z", "controller.night_ended", {
      data: { reason: "done", capUsd: 40 },
    }),
    at("2026-12-18T08:00:00.000Z", "budget_checked", { agent: "pipeline", data: { capUsd: 99 } }),
  ];
}

describe("no local path leaves the server", () => {
  it("hides a home folder in a reason, an evidence text and a log line", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, night());
    const d = await serve(s, 25);
    const view = await get(d, `/api/night/${EPOCH}`);
    const log = await get(d, `/api/night/${EPOCH}/log`);
    expect(view).not.toContain(HOME);
    expect(log).not.toContain(HOME);
    const parsed = JSON.parse(view) as {
      modules: { module: string; reason: string | null; cause: string | null }[];
    };
    const core = parsed.modules.find((m) => m.module === "g:core");
    expect(core?.reason).toBe("capture_failed: <local path> does not build");
    expect(core?.cause).toBe("Old code does not build or test on the old JDK");
    const rows = (JSON.parse(log) as { events: { event: CrewEvent; plain: string | null }[] })
      .events;
    const refused = rows.find((r) => r.event.kind === "module_refused");
    expect(refused?.event.data?.evidence).toBe("see <local path> for the output");
    expect(refused?.plain).toContain("<local path>");
  });

  it("redacts every string, line and tab", () => {
    expect(redactText(`a ${HOME}/x\n\t${HOME}/y b`)).toBe("a <local path>\n\t<local path> b");
    expect(redactDeep({ a: [`${HOME}/x`, 1, null], b: { c: "plain" } })).toEqual({
      a: ["<local path>", 1, null],
      b: { c: "plain" },
    });
  });
});

describe("the night's own numbers", () => {
  it("takes the night's cap, its hours and its counts", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, night());
    await requestApproval(s.approvalStore, {
      key: "k1",
      epoch: EPOCH,
      agent: "gatekeeper",
      repo: REPO,
      module: "g:web",
      action: "merge",
      reason: "first merge",
      arguments: {},
    });
    expect(await listApprovals(s.approvalStore, { status: "pending" })).toHaveLength(1);
    const d = await serve(s, 25);
    const view = JSON.parse(await get(d, `/api/night/${EPOCH}`));
    expect(view.budget).toMatchObject({ capUsd: 40, capFrom: "night", estimatedUsd: 0 });
    expect(view.shift).toEqual({
      openedAt: "2026-12-17T22:01:00.000Z",
      endedAt: "2026-12-18T04:46:00.000Z",
      scoutingSince: "2026-12-17T18:00:00.000Z",
      window: { start: "22:00", end: "05:00", timeZone: "UTC" },
    });
    expect(view.counts).toEqual({
      merged: 1,
      refused: 1,
      waiting: 1,
      parked: 0,
      skipped: 0,
      running: 0,
      notStarted: 2,
    });
    const web = view.modules.find((m: { module: string }) => m.module === "g:web");
    expect(web).toMatchObject({ lane: "waiting", cause: "Waiting for your approval" });
  });

  it("uses the last budget check before the end, then the configured cap", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, night().slice(0, 4));
    const d = await serve(s, 25);
    const view = JSON.parse(await get(d, `/api/night/${EPOCH}`));
    expect(view.budget).toMatchObject({ capUsd: 30, capFrom: "night" });
    expect(view.shift.endedAt).toBe("2026-12-17T22:03:00.000Z");

    const t = makeScratch();
    writeEvents(t.runDir, night().slice(0, 2));
    const e = await serve(t, 25);
    expect(JSON.parse(await get(e, `/api/night/${EPOCH}`)).budget).toMatchObject({
      capUsd: 40,
      capFrom: "night",
    });

    const w = makeScratch();
    writeEvents(w.runDir, night().slice(0, 1));
    const g = await serve(w, 25);
    expect(JSON.parse(await get(g, `/api/night/${EPOCH}`)).budget).toMatchObject({
      capUsd: 25,
      capFrom: "config",
    });

    const u = makeScratch();
    writeEvents(u.runDir, night().slice(0, 1));
    const f = await serve(u);
    const bare = JSON.parse(await get(f, `/api/night/${EPOCH}`));
    expect(bare.budget).toMatchObject({ capUsd: null, capFrom: null });
    expect(bare.shift).toMatchObject({ openedAt: null, scoutingSince: null });
  });
});

describe("plain lines", () => {
  it("adds the line of night-shift.log, or null for a quiet kind", () => {
    const merged = presentEvent({
      ts: "2026-12-17T22:44:00.000Z",
      epoch: EPOCH,
      agent: "gatekeeper",
      kind: "module_merged",
      repo: REPO,
      module: "g:ui",
    });
    expect(merged.plain).toMatch(/^22:44 {2}/);
    expect(
      presentEvent({
        ts: "2026-12-17T22:45:00.000Z",
        epoch: EPOCH,
        agent: "controller",
        kind: "controller.heartbeat",
      }).plain,
    ).toBeNull();
    expect(presentEvent({ kind: 3 }).plain).toBeNull();
  });

  it("sends plain lines on the event stream", async () => {
    const s = makeScratch();
    writeEvents(s.runDir, night());
    const d = await serve(s);
    const controller = new AbortController();
    const res = await fetch(`${d.url}api/night/${EPOCH}/events`, { signal: controller.signal });
    const reader = res.body?.getReader();
    let text = "";
    while (reader !== undefined && !text.includes("night_ended")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    controller.abort();
    expect(text).toContain('"plain":');
    expect(text).not.toContain(HOME);
  });

  it("names a cause in one sentence", () => {
    expect(causeSentence("dependency g:a parked", "parked")).toBe(
      "Waiting for a module it depends on",
    );
    expect(
      causeSentence("Some problems were encountered while processing the POMs", "skipped"),
    ).toBe("POM problems");
    expect(causeSentence("no code", "skipped")).toBe("no code");
    expect(causeSentence("x", "waiting")).toBe("Waiting for your approval");
    expect(causeSentence("not started: cap", "notStarted")).toBe("Not started tonight");
  });
});
