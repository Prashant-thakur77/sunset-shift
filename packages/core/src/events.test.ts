import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appendEvent,
  appendJsonLine,
  formatEvent,
  readEvents,
  readJsonLines,
  runDir,
} from "./events.js";
import { PLAIN_FORMATTERS, type PlainFormatter } from "./plain-log.js";
import { scratchDir } from "./test-support/harness.js";
import type { CrewEvent } from "./types.js";

const event = (kind: string, extra: Partial<CrewEvent> = {}): CrewEvent => ({
  ts: "2026-12-18T01:00:00.000Z",
  epoch: "e1",
  agent: "scout",
  kind,
  ...extra,
});

describe("events", () => {
  it("places a run under runs/<epoch>", () => {
    expect(runDir("runs", "e1")).toBe(join("runs", "e1"));
  });

  it("appends events and readable night.log lines", () => {
    const dir = scratchDir("events");
    appendEvent(
      dir,
      event("module.started", { repo: "acme/app", module: "core", attempt: 2, data: { n: 1 } }),
    );
    appendEvent(dir, event("module.done"));
    expect(readEvents(dir).map((e) => e.kind)).toEqual(["module.started", "module.done"]);
    expect(readFileSync(join(dir, "night.log"), "utf8").split("\n")).toEqual([
      '2026-12-18T01:00:00.000Z scout module.started acme/app/core attempt 2 {"n":1}',
      "2026-12-18T01:00:00.000Z scout module.done",
      "",
    ]);
  });

  it("ignores a torn last line and keeps the next append whole", () => {
    const dir = scratchDir("events");
    appendEvent(dir, event("one"));
    appendFileSync(join(dir, "events.jsonl"), '{"ts":"2026');
    appendFileSync(join(dir, "night.log"), "2026-12-18 torn");
    expect(readEvents(dir).map((e) => e.kind)).toEqual(["one"]);
    appendEvent(dir, event("two"));
    expect(readEvents(dir).map((e) => e.kind)).toEqual(["one", "two"]);
    expect(readFileSync(join(dir, "night.log"), "utf8").endsWith("scout two\n")).toBe(true);
  });

  it("reads nothing from a missing file and skips non-object lines", () => {
    const dir = scratchDir("events");
    expect(readJsonLines(join(dir, "none.jsonl"))).toEqual([]);
    const file = join(dir, "x.jsonl");
    appendFileSync(file, "[1]\n\n3\n");
    appendJsonLine(file, { a: 1 });
    expect(readJsonLines(file)).toEqual([{ a: 1 }]);
  });

  it("keeps the append whole when the plain log fails, and records the failure", () => {
    const dir = scratchDir("events");
    const table = PLAIN_FORMATTERS as Record<string, PlainFormatter>;
    table.boom_kind = () => {
      throw new Error("formatter broke");
    };
    try {
      expect(() => appendEvent(dir, event("boom_kind"))).not.toThrow();
    } finally {
      delete table.boom_kind;
    }
    expect(readEvents(dir).map((e) => e.kind)).toEqual(["boom_kind", "plain_log_failed"]);
    expect(readFileSync(join(dir, "night.log"), "utf8").split("\n")).toHaveLength(2);
  });

  it("formats an event without optional parts", () => {
    expect(formatEvent(event("k", { module: "m" }))).toBe("2026-12-18T01:00:00.000Z scout k m");
  });
});
