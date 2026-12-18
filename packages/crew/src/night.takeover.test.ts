import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appendEvent, appendJsonLine, type CrewEvent, readEvents } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { recordTakeover } from "./night.js";

const EPOCH = "2026-12-18";

function event(kind: string, ts: string, over: Partial<CrewEvent> = {}): CrewEvent {
  return { ts, epoch: EPOCH, agent: "controller", kind, ...over };
}

describe("recordTakeover", () => {
  it("writes the kill and the resume line from the last heartbeat and the effect journal", () => {
    const dir = scratchDir("takeover");
    const own = { repo: "acme/shop", module: "web" };
    appendEvent(
      dir,
      event("controller.heartbeat", "2026-12-19T03:10:00.000Z", {
        data: { inProgress: [{ module: "acme/shop/web", step: "gatekeeper.round" }] },
      }),
      {},
    );
    appendEvent(
      dir,
      event("build_done", "2026-12-19T03:11:00.000Z", { ...own, agent: "codemod" }),
      {},
    );
    appendEvent(
      dir,
      event("tests_passed", "2026-12-19T03:12:00.000Z", { ...own, agent: "gatekeeper" }),
      {},
    );
    for (const key of ["a", "b", "b"])
      appendJsonLine(join(dir, "effects.jsonl"), { key, action: "push", pid: 1 });
    const written: CrewEvent[] = [];
    recordTakeover(
      dir,
      EPOCH,
      { pid: 7, host: "h" },
      (e) => {
        written.push(e);
        appendEvent(dir, e, {});
      },
      new Date("2026-12-19T03:13:00.000Z"),
    );
    expect(written.map((e) => [e.kind, e.ts])).toEqual([
      ["process_killed", "2026-12-19T03:12:00.000Z"],
      ["night_restarted", "2026-12-19T03:13:00.000Z"],
    ]);
    expect(written[1]).toMatchObject({
      repo: "acme/shop",
      module: "web",
      data: { finishedSteps: 2, repeated: 1, step: 3, agent: "gatekeeper" },
    });
    const plain = readFileSync(join(dir, "night-shift.log"), "utf8");
    expect(plain).toContain("process stopped");
    expect(plain).toContain(
      "picked up again at gatekeeper, acme/shop web (step 3); 2 finished steps read from the journal, 1 repeated",
    );
    expect(readEvents(dir).filter((e) => e.kind === "process_killed")).toHaveLength(1);
  });

  it("still records a restart when nothing was in progress", () => {
    const dir = scratchDir("takeover");
    const written: CrewEvent[] = [];
    recordTakeover(
      dir,
      EPOCH,
      { pid: 7, host: "h" },
      (e) => written.push(e),
      new Date("2026-12-19T03:13:00.000Z"),
    );
    expect(written.map((e) => e.kind)).toEqual(["process_killed", "night_restarted"]);
    expect(written[0]?.ts).toBe("2026-12-19T03:13:00.000Z");
    expect(written[1]?.repo).toBeUndefined();
  });
});
