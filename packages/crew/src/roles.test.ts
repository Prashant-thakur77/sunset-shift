import { join } from "node:path";
import type { CrewEvent } from "@sunset-shift/core";
import { plainLines } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { runModule } from "./pipeline.js";
import {
  createRoleRunner,
  fileHandoffJournal,
  type HandoffRecord,
  memoryHandoffJournal,
  ROLE_NAMES,
  roleAgent,
  roleModelId,
  roleToolName,
} from "./roles.js";
import {
  fakeDeps,
  mergedReport,
  migrated,
  moduleInput,
  needsMigrator,
  refusedReport,
} from "./test-support/pipeline.js";

const handoffs = (events: CrewEvent[]): string[] =>
  events
    .filter((e) => e.kind === "handoff")
    .map((e) => `${String(e.data?.from)}>${String(e.data?.to)}`);

const recordOf = (
  from: HandoffRecord["from"],
  to: HandoffRecord["to"],
  attempt: number,
  patchHash: string,
  pass = 0,
): HandoffRecord => ({
  from,
  to,
  repo: "o/a",
  module: "core/util",
  attempt,
  patchHash,
  pass,
  summary: "s",
});

const reprompt = async () => ({
  action: "reprompt" as const,
  source: "rule" as const,
  rule: "test_count_dropped",
  reason: "send back",
});

describe("roles as Omega agents", () => {
  it("gives each role its own agent id, model and tool", () => {
    for (const role of ROLE_NAMES) {
      const agent = roleAgent(role);
      expect(agent.id).toBe(role);
      expect(agent.model).toBe(roleModelId(role));
      expect(agent.tools).toEqual([roleToolName(role)]);
    }
  });

  it("runs every role of a module as its own agent, in order", async () => {
    const { deps, events, calls } = fakeDeps({ codemod: async () => needsMigrator() });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("merged");
    expect(calls).toEqual(["characterize", "migrate", "gatekeep"]);
    const roles = events.filter((e) => e.kind === "role_agent_started").map((e) => e.data?.role);
    expect(roles).toEqual(["characterizer", "codemod", "migrator", "gatekeeper"]);
    expect(handoffs(events)).toEqual([
      "characterizer>codemod",
      "codemod>migrator",
      "migrator>gatekeeper",
    ]);
  });

  it("hands a refused attempt from the gatekeeper to triage and back to the migrator", async () => {
    let gate = 0;
    const { deps, events } = fakeDeps({
      codemod: async () => needsMigrator(),
      gatekeep: async () => {
        gate++;
        return gate === 1
          ? refusedReport([{ reason: "test_count_dropped", evidence: "3 fewer" }])
          : mergedReport();
      },
      triage: reprompt,
      migrate: async () => migrated(),
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome.state).toBe("merged");
    expect(handoffs(events).slice(2)).toEqual([
      "migrator>gatekeeper",
      "gatekeeper>triage",
      "triage>migrator",
      "migrator>gatekeeper",
    ]);
    const hand = events.find((e) => e.kind === "handoff" && e.data?.to === "triage");
    expect(hand?.data).toMatchObject({ module: "m", attempt: 1 });
  });

  it("emits no second handoff for a finished role after a restart", async () => {
    const journal = memoryHandoffJournal();
    let boom = true;
    const first = fakeDeps({
      codemod: async () => needsMigrator(),
      handoffs: journal,
      gatekeep: async () => {
        if (boom) throw new Error("killed");
        return mergedReport();
      },
    });
    const parked = await runModule(moduleInput("o/a", "m"), first.deps);
    expect(parked.state).toBe("parked");
    expect(handoffs(first.events)).toHaveLength(3);
    expect(first.events.some((e) => e.kind === "role_agent_failed")).toBe(true);

    boom = false;
    const second = fakeDeps({ codemod: async () => needsMigrator(), handoffs: journal });
    const outcome = await runModule(moduleInput("o/a", "m"), second.deps);
    expect(outcome.state).toBe("merged");
    expect(handoffs(second.events)).toEqual([]);
  });

  it("a restart that skips the first roles emits only the handoffs it has not journaled", () => {
    const journal = memoryHandoffJournal();
    const first: CrewEvent[] = [];
    const r1 = createRoleRunner({
      epoch: "2026-09-22",
      repo: "o/a",
      module: "core/util",
      emit: (e) => first.push(e),
      journal,
    });
    r1.handoff(recordOf("characterizer", "codemod", 1, ""));
    r1.handoff(recordOf("codemod", "migrator", 1, "p1"));
    r1.handoff(recordOf("migrator", "gatekeeper", 1, "p1"));
    expect(handoffs(first)).toHaveLength(3);

    // A carried approval: the restart begins at the migrator's handoff and reaches triage.
    const second: CrewEvent[] = [];
    const r2 = createRoleRunner({
      epoch: "2026-09-22",
      repo: "o/a",
      module: "core/util",
      emit: (e) => second.push(e),
      journal,
    });
    r2.handoff(recordOf("codemod", "migrator", 1, "p1"));
    r2.handoff(recordOf("migrator", "gatekeeper", 1, "p1"));
    r2.handoff(recordOf("gatekeeper", "triage", 1, "p1"));
    expect(handoffs(second)).toEqual(["gatekeeper>triage"]);
  });

  it("a restart with a different retry count neither replays nor suppresses a handoff", () => {
    const journal = memoryHandoffJournal();
    const first: CrewEvent[] = [];
    const r1 = createRoleRunner({
      epoch: "2026-09-22",
      repo: "o/a",
      module: "core/util",
      emit: (e) => first.push(e),
      journal,
    });
    // Refused in two gate passes of one attempt: the same pair twice, and both must be emitted.
    r1.handoff(recordOf("gatekeeper", "triage", 1, "p1", 0));
    r1.handoff(recordOf("gatekeeper", "triage", 1, "p1", 1));
    expect(handoffs(first)).toEqual(["gatekeeper>triage", "gatekeeper>triage"]);

    // The restart is refused a third time: only that third handoff is new.
    const second: CrewEvent[] = [];
    const r2 = createRoleRunner({
      epoch: "2026-09-22",
      repo: "o/a",
      module: "core/util",
      emit: (e) => second.push(e),
      journal,
    });
    r2.handoff(recordOf("gatekeeper", "triage", 1, "p1", 0));
    r2.handoff(recordOf("gatekeeper", "triage", 1, "p1", 1));
    r2.handoff(recordOf("gatekeeper", "triage", 1, "p1", 2));
    expect(handoffs(second)).toEqual(["gatekeeper>triage"]);
  });

  it("keeps the handoff journal in a file", () => {
    const file = join(scratchDir("handoffs"), "h", "k.json");
    const a = fileHandoffJournal(file);
    expect(a.has("1:x")).toBe(false);
    a.add("1:x");
    a.add("1:x");
    expect(fileHandoffJournal(file).has("1:x")).toBe(true);
    expect(fileHandoffJournal(join(scratchDir("handoffs-none"), "none.json")).has("1:x")).toBe(
      false,
    );
  });

  it("raises the role's own error and says it in plain words", async () => {
    const events: CrewEvent[] = [];
    const runner = createRoleRunner({
      epoch: "2026-09-22",
      repo: "o/a",
      module: "core/util",
      emit: (e) => events.push(e),
      now: () => new Date("2026-09-22T02:14:00Z"),
    });
    const record = {
      from: "migrator" as const,
      to: "gatekeeper" as const,
      repo: "o/a",
      module: "core/util",
      attempt: 2,
      patchHash: "p1",
      summary: "patch ready",
    };
    runner.handoff(record);
    await expect(
      runner.run("gatekeeper", record, async () => {
        throw new Error("no network");
      }),
    ).rejects.toThrow("no network");
    const handoff = events.find((e) => e.kind === "handoff");
    expect(handoff).toBeDefined();
    const [line] = plainLines(handoff as CrewEvent, "UTC");
    expect(line).toContain("migrator");
    expect(line).toContain("handed the patch for core/util to the gatekeeper (attempt 2)");
  });
});
