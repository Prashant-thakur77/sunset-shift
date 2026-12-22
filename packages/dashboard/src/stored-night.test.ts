import { join } from "node:path";
import { REPO_ROOT, scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { boardLines, countLanes, type ModuleView, shiftSentence } from "../public/logic.ts";
import { buildNightView } from "./night.js";
import { EOL_FILE } from "./test-support/fixtures.js";

/** The stored night of 20 December, read as Night Control reads it. */
describe("runs/2026-12-20", () => {
  it("gives the night's own cap, hours and counts, with no local path", async () => {
    const scratch = scratchDir("dashboard-stored");
    const view = await buildNightView("2026-12-20", {
      runsDir: join(REPO_ROOT, "runs"),
      budgetDir: join(scratch, "budget"),
      eolFile: EOL_FILE,
      approvalStore: join(scratch, "approvals", "permissions.json"),
      capUsd: 20,
      window: { start: "22:00", end: "05:00", timeZone: "UTC" },
    });
    const text = JSON.stringify(view);
    expect(text).not.toMatch(/\/home\/|\/Users\//);
    expect(view.budget).toMatchObject({ capUsd: 12, capFrom: "night" });
    expect(view.finished).toBe(true);
    expect(view.shift.openedAt).toBe("2026-12-20T22:01:26.257Z");
    expect(view.shift.endedAt).toBe("2026-12-21T00:14:03.524Z");
    expect(view.shift.scoutingSince).not.toBeNull();
    const total = Object.values(view.counts).reduce((a, b) => a + b, 0);
    expect(total).toBe(view.modules.length);
    expect(countLanes(view.modules as ModuleView[])).toEqual(view.counts);
    expect(
      shiftSentence(
        view.shift,
        view.startedAt,
        view.finished,
        Date.parse(view.shift.endedAt ?? ""),
      ),
    ).toBe("Off shift: worked 22:01 to 00:14 UTC, 2 h 12 min.");
    const { lines, notStarted } = boardLines(view.modules as ModuleView[], null, new Set());
    expect(lines.length + notStarted.length).toBe(new Set(view.modules.map((m) => m.repo)).size);
    for (const line of lines) expect(line.note).not.toBe("");
    for (const m of view.modules) if (m.reason !== null) expect(m.cause).not.toBeNull();
  });
});
