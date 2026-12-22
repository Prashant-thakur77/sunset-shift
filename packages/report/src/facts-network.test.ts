import type { CrewEvent } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { networkOutagesOf } from "./facts-machine.js";
import { networkLine } from "./render.js";

const ev = (kind: string, ts: string, data?: CrewEvent["data"]): CrewEvent => ({
  ts,
  epoch: "2026-12-18",
  agent: "controller",
  kind,
  ...(data === undefined ? {} : { data }),
});

describe("network outages of the night", () => {
  it("is null when the network was never gone", () => {
    expect(networkOutagesOf([ev("controller.heartbeat", "2026-12-18T22:00:00Z")])).toBeNull();
  });

  it("counts the outages and how long they were, an open one up to the last event", () => {
    const outages = networkOutagesOf([
      ev("controller.network_lost", "2026-12-18T22:00:00Z"),
      ev("controller.network_back", "2026-12-18T22:06:00Z", { goneMs: 360_000 }),
      ev("controller.network_lost", "2026-12-18T23:00:00Z"),
      ev("controller.night_ended", "2026-12-18T23:08:00Z"),
    ]);
    expect(outages).toEqual({ count: 2, goneMs: 360_000 + 480_000 });
    if (outages === null) throw new Error("no outages");
    expect(networkLine(outages)).toBe(
      "The network was gone 2 times for 14 minutes in all; the crew waited for it and went on.",
    );
    expect(networkLine({ count: 1, goneMs: 300_000 })).toBe(
      "The network was gone once for 5 minutes; the crew waited for it and went on.",
    );
  });
});
