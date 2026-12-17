import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyEvent,
  budgetFraction,
  burnPolyline,
  contrastRatio,
  describeEvent,
  evidenceOf,
  formatDuration,
  groupByRepo,
  isRefusal,
  type LogEvent,
  type ModuleView,
  parseEpoch,
  parseHex,
  parseSpeed,
  relatedKeys,
  replayDelayMs,
  replayState,
  showEvidence,
  windowRange,
} from "../public/logic.ts";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const css = readFileSync(join(PUBLIC, "style.css"), "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1] ?? "", m[2] ?? ""]),
  );
}

const THEMES: Record<string, Record<string, string>> = {
  dark: block(":root"),
  "light (toggle)": block(':root[data-theme="light"]'),
  "light (system)": block(':root:not([data-theme="dark"])'),
};

/** Every text colour with the background it is drawn on. */
const PAIRS: [string, string][] = [
  ["text", "bg"],
  ["text", "surface"],
  ["text", "surface-2"],
  ["muted", "bg"],
  ["muted", "surface"],
  ["muted", "surface-2"],
  ["accent", "bg"],
  ["accent", "surface"],
  ["ok", "surface"],
  ["ok", "bg"],
  ["bad", "surface"],
  ["bad", "bg"],
  ["warn", "surface"],
  ["info", "surface"],
  ["idle", "surface"],
  ["on-accent", "accent-bg"],
];

describe("colour contrast", () => {
  for (const [theme, vars] of Object.entries(THEMES)) {
    for (const [fg, bg] of PAIRS) {
      it(`${theme}: ${fg} on ${bg} is at least 4.5:1`, () => {
        const f = vars[fg];
        const b = vars[bg];
        expect(f, `--${fg}`).toBeDefined();
        expect(b, `--${bg}`).toBeDefined();
        expect(contrastRatio(f ?? "", b ?? "")).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("computes known ratios", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#777777")).toBeCloseTo(1, 5);
    expect(parseHex("#0a0b0c")).toEqual([10, 11, 12]);
    expect(() => parseHex("red")).toThrow();
  });

  it("respects reduced motion and has a visible focus style", () => {
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain(":focus-visible");
    expect(css).toMatch(/font:\s*\n?\s*1rem/);
  });
});

describe("the replay label", () => {
  it("is on for a speed or replay parameter", () => {
    expect(replayState("?epoch=2026-12-01&speed=60")).toMatchObject({
      replay: true,
      speed: 60,
      epoch: "2026-12-01",
      label: "REPLAY \u00D760",
    });
    expect(replayState("?replay=1").label).toBe("REPLAY \u00D71");
  });

  it("is off for a live page", () => {
    expect(replayState("")).toMatchObject({ replay: false, label: "" });
    expect(replayState("?epoch=2026-12-01").replay).toBe(false);
  });

  it("cannot be hidden by a parameter, and an odd speed falls back", () => {
    for (const query of [
      "?speed=60&hide=1",
      "?speed=60&label=off",
      "?speed=abc",
      "?speed=-5",
      "?speed=0",
      "?speed=",
      "?speed=60&speed=1&nolabel",
    ]) {
      expect(replayState(query).replay, query).toBe(true);
      expect(replayState(query).label, query).toMatch(/^REPLAY \u00D7\d+/);
    }
    expect(replayState("?speed=abc").speed).toBe(1);
    expect(replayState("?speed=99999").speed).toBe(1);
  });

  it("accepts only whole speeds from 1 to 600", () => {
    expect(parseSpeed("1")).toBe(1);
    expect(parseSpeed("600")).toBe(600);
    for (const bad of ["601", "0", "1.5", "-3", "1e2", " 5", "", "abc", null])
      expect(parseSpeed(bad), String(bad)).toBe(1);
  });

  it("accepts only an epoch shaped YYYY-MM-DD", () => {
    expect(parseEpoch("2026-12-01")).toBe("2026-12-01");
    for (const bad of ["../x", "%2e%2e", "2026-12-01/", "2026-12-011", "x2026-12-01", "", null])
      expect(parseEpoch(bad), String(bad)).toBeNull();
    expect(replayState("?epoch=..%2F..").epoch).toBeNull();
    expect(replayState("?epoch=..%2F..").epochError).toMatch(/epoch/);
    expect(replayState("?epoch=2026-12-01").epochError).toBeNull();
    expect(replayState("").epochError).toBeNull();
  });

  it("is drawn by the page and its style cannot be switched off", () => {
    const app = readFileSync(join(PUBLIC, "app.ts"), "utf8");
    expect(app).toContain("replay.label");
    expect(css).toMatch(/#replay-label[^}]*display: block !important/);
  });

  it("waits the real gap divided by the speed, at most two seconds", () => {
    expect(replayDelayMs("2026-12-18T02:00:00Z", "2026-12-18T02:01:00Z", 60)).toBe(1000);
    expect(replayDelayMs("2026-12-18T02:00:00Z", "2026-12-18T05:00:00Z", 60)).toBe(2000);
    expect(replayDelayMs("2026-12-18T02:00:00Z", "2026-12-18T01:00:00Z", 60)).toBe(0);
    expect(replayDelayMs("x", "y", 60)).toBe(0);
  });
});

describe("evidence is text", () => {
  const html = "<img src=x onerror=alert(1)><script>alert(2)</script>";
  const event: LogEvent = {
    ts: "2026-12-18T02:00:00.000Z",
    agent: "dispatcher",
    kind: "module_refused",
    data: { reason: "<b>bad</b>", evidence: html },
  };

  it("sets textContent and never touches innerHTML", () => {
    const writes: string[] = [];
    const target = {
      get innerHTML(): string {
        throw new Error("innerHTML read");
      },
      set innerHTML(_value: string) {
        throw new Error("innerHTML written");
      },
      textContent: null as string | null,
    };
    showEvidence(target, event);
    writes.push(target.textContent ?? "");
    expect(writes[0]).toContain(html);
    expect(writes[0]).toContain("<b>bad</b>");
  });

  it("says so when there is no evidence", () => {
    const target = { textContent: null as string | null };
    showEvidence(target, { ...event, data: {} });
    expect(target.textContent).toBe("No evidence was recorded.");
    expect(evidenceOf({ ...event, data: { evidence: "" } })).toBeNull();
  });

  it("keeps innerHTML and friends out of the page code", () => {
    const app = readFileSync(join(PUBLIC, "app.ts"), "utf8");
    expect(app).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});

describe("page logic", () => {
  const modules: ModuleView[] = [
    mod("b", "web", ["a/core"]),
    mod("a", "core", []),
    mod("a", "util", []),
  ];
  function mod(repo: string, module: string, dependencies: string[]): ModuleView {
    return {
      repo,
      module,
      state: "queued",
      reason: null,
      dependencies,
      pullRequest: null,
      attempts: 0,
    };
  }

  it("groups by repository in code-unit order", () => {
    expect(groupByRepo(modules).map(([repo, list]) => [repo, list.map((m) => m.module)])).toEqual([
      ["a", ["core", "util"]],
      ["b", ["web"]],
    ]);
  });

  it("finds dependencies and dependents", () => {
    expect([...relatedKeys(modules, "b/web")]).toEqual(["a/core"]);
    expect([...relatedKeys(modules, "a/core")]).toEqual(["b/web"]);
  });

  it("moves tiles as events replay", () => {
    const list = structuredClone(modules);
    const at = (kind: string, repo = "a", module = "core", data?: LogEvent["data"]): LogEvent => ({
      ts: "t",
      agent: "x",
      kind,
      repo,
      module,
      ...(data === undefined ? {} : { data }),
    });
    applyEvent(list, at("module_started"));
    expect(list[1]).toMatchObject({ state: "running", attempts: 1 });
    applyEvent(list, at("module_refused", "a", "core", { reason: "no" }));
    expect(list[1]).toMatchObject({ state: "refused", reason: "no" });
    applyEvent(list, at("controller.heartbeat"));
    applyEvent(list, at("module_merged", "z", "none"));
    applyEvent(list, { ts: "t", agent: "x", kind: "module_merged" });
    expect(list[1]?.state).toBe("refused");
  });

  it("marks refusals and describes events", () => {
    expect(isRefusal({ ts: "", agent: "a", kind: "module_refused" })).toBe(true);
    expect(isRefusal({ ts: "", agent: "a", kind: "module_merged" })).toBe(false);
    expect(
      describeEvent({
        ts: "2026-12-18T02:03:04.000Z",
        agent: "dispatcher",
        kind: "k",
        repo: "r",
        module: "m",
      }),
    ).toBe("02:03:04 dispatcher k r/m");
    expect(describeEvent({ ts: "t", agent: "a", kind: "k" })).toBe("t a k");
  });

  it("keeps only visible rows plus a margin in the window", () => {
    expect(windowRange(0, 240, 24, 50_000, 10)).toEqual({ start: 0, end: 20 });
    const mid = windowRange(24 * 1000, 240, 24, 50_000, 10);
    expect(mid).toEqual({ start: 990, end: 1020 });
    expect(windowRange(0, 240, 24, 5, 10)).toEqual({ start: 0, end: 5 });
    expect(windowRange(24 * 100, 240, 24, 0, 10)).toEqual({ start: 0, end: 0 });
    expect(windowRange(-5, -5, 24, 100, 2)).toEqual({ start: 0, end: 2 });
  });

  it("formats time, budget and the burn-down line", () => {
    expect(formatDuration(3_725_000)).toBe("1h 02m");
    expect(formatDuration(65_000)).toBe("1m 05s");
    expect(formatDuration(-1)).toBe("0m 00s");
    expect(budgetFraction(5, 20)).toBe(0.25);
    expect(budgetFraction(50, 20)).toBe(1);
    expect(budgetFraction(5, null)).toBe(0);
    expect(burnPolyline([], 100, 50, 4)).toBe("");
    expect(
      burnPolyline(
        [
          { ts: "2026-12-18T00:00:00Z", left: 4 },
          { ts: "2026-12-18T01:00:00Z", left: 0 },
        ],
        100,
        50,
        4,
      ),
    ).toBe("0.0,0.0 100.0,50.0");
  });
});
