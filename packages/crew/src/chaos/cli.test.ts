import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import {
  appendCsv,
  CSV_HEADER,
  csvLine,
  formatBlock,
  type Io,
  judgeMain,
  median,
  missingKeys,
  soakMain,
  summaryTable,
} from "./cli.js";
import type { KillOptions, KillResult } from "./kill.js";

const result = (over: Partial<KillResult> = {}): KillResult => ({
  seed: 1,
  target: "crew",
  step: "o/merged:gatekeeper",
  point: "o/merged:accepted",
  moment: "during",
  killedAt: "2026-01-01T00:00:00.000Z",
  stepsFinished: 2,
  stepsFromJournal: 2,
  finishedAgain: 0,
  stepResumed: "o/merged:before",
  recoverSeconds: 3.14,
  repeated: 0,
  lost: 0,
  home: "h",
  ...over,
});

function io(over: Partial<Io & { kill: (o: KillOptions) => Promise<KillResult> }> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (t: string) => out.push(t),
      err: (t: string) => err.push(t),
      now: () => 4242,
      ...over,
    },
  };
}

describe("formatting", () => {
  it("prints the block of the task and the stand-in line", () => {
    const lines = formatBlock(result()).split("\n");
    expect(lines).toEqual([
      "killed at        o/merged:gatekeeper (2026-01-01T00:00:00.000Z, during the write)",
      "steps finished before the kill   2",
      "steps read from the journal      2",
      "finished steps run again        0",
      "step resumed                     o/merged:before",
      "repeated side effects            0",
      "The remote and Tirion are local stand-ins; no key and no network was used.",
    ]);
  });

  it("appends csv lines under one header", () => {
    const file = join(scratchDir("chaos csv"), "results", "c.csv");
    appendCsv(file, csvLine(1, result()));
    appendCsv(file, csvLine(2, result({ repeated: 1 })));
    expect(readFileSync(file, "utf8").split("\n")).toEqual([
      CSV_HEADER,
      "1,1,crew,o/merged:gatekeeper,during,3.1,0,0",
      "2,1,crew,o/merged:gatekeeper,during,3.1,1,0",
      "",
    ]);
  });
});

describe("judgeMain", () => {
  it("prints the seed and the block, exit 0", async () => {
    const t = io({ kill: async () => result() });
    expect(await judgeMain([], t.io)).toBe(0);
    expect(t.out[0]).toContain("seed 4242");
    expect(t.out[1]).toContain("killed at");
  });

  it("exits 1 on a repeat or a lost module, 2 on a bad seed", async () => {
    expect(
      await judgeMain(["--seed", "9"], io({ kill: async () => result({ repeated: 1 }) }).io),
    ).toBe(1);
    const lost = io({ kill: async () => result({ lost: 1 }) });
    expect(await judgeMain([], lost.io)).toBe(1);
    expect(lost.err.join()).toContain("no end state");
    expect(await judgeMain(["--seed", "x"], io().io)).toBe(2);
  });

  it("exits 1 when a finished step ran again, and says so", async () => {
    const t = io({ kill: async () => result({ stepsFromJournal: 1, finishedAgain: 1 }) });
    expect(await judgeMain([], t.io)).toBe(1);
    expect(t.err.join()).toContain("1 finished step(s) ran again");
  });

  it("exits 1 when the kill cannot run", async () => {
    const t = io({
      kill: async () => {
        throw new Error("boom");
      },
    });
    expect(await judgeMain([], t.io)).toBe(1);
    expect(t.err.join()).toContain("boom");
  });
});

const KEYS = {
  MODEL_PROVIDER: "p",
  MODEL_API_KEY: "k-live-secret-value",
  SONAR_TOKEN: "s",
  SONAR_ORG: "o",
  GITHUB_TOKEN: "g",
  TARGET_ORG: "t",
};

describe("judgeMain --live", () => {
  const live = (over: Partial<Io> = {}) =>
    io({
      roster: () => ["acme/billing"],
      cap: async () => 12.5,
      env: KEYS,
      live: async () => result({ step: "acme/billing:gatekeeper" }),
      ...over,
    });

  it("refuses without keys, naming the variables and no value", async () => {
    const t = live({ env: { ...KEYS, GITHUB_TOKEN: "", SONAR_ORG: undefined } });
    expect(await judgeMain(["--live", "--yes"], t.io)).toBe(2);
    const text = t.err.join();
    expect(text).toContain("SONAR_ORG, GITHUB_TOKEN");
    expect(text).not.toContain("k-live-secret-value");
    expect(missingKeys({})).toHaveLength(6);
  });

  it("refuses without --yes and without a terminal answer, after printing the cap", async () => {
    const t = live();
    expect(await judgeMain(["--live"], t.io)).toBe(2);
    expect(t.out.join("\n")).toContain("cap that applies is $12.50");
    expect(t.err.join()).toContain("pass --yes or answer y");
    const no = live({ confirm: async () => false });
    expect(await judgeMain(["--live"], no.io)).toBe(2);
  });

  it("runs with --yes or an answer y and prints the live line", async () => {
    const yes = live();
    expect(await judgeMain(["--live", "--yes", "--seed", "3"], yes.io)).toBe(0);
    expect(yes.out.join("\n")).toContain("live: real remote and real Tirion");
    expect(yes.out.join("\n")).not.toContain("local stand-ins");
    const asked: string[] = [];
    const y = live({
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    expect(await judgeMain(["--live", "--repo", "a/b"], y.io)).toBe(0);
    expect(asked).toHaveLength(1);
  });

  it("refuses a missing roster entry, a bad repo name, a missing cap and bad flag use", async () => {
    expect(await judgeMain(["--live", "--yes"], live({ roster: () => [] }).io)).toBe(2);
    expect(await judgeMain(["--live", "--yes", "--repo", "nope"], live().io)).toBe(2);
    const noCap = live({
      cap: async () => {
        throw new Error("budget.json: repoUsd is not set");
      },
    });
    expect(await judgeMain(["--live", "--yes"], noCap.io)).toBe(2);
    expect(await judgeMain(["--yes"], live().io)).toBe(2);
  });

  it("exits 1 on a repeat from the remote's state or a failed live run", async () => {
    const rep = live({ live: async () => result({ repeated: 1 }) });
    expect(await judgeMain(["--live", "--yes"], rep.io)).toBe(1);
    const bad = live({
      live: async () => {
        throw new Error("boom");
      },
    });
    expect(await judgeMain(["--live", "--yes"], bad.io)).toBe(1);
    expect(bad.err.join()).toContain("boom");
  });
});

describe("summaryTable", () => {
  it("counts kills per target and moment, with median and maximum recovery", () => {
    const table = summaryTable([
      result({ target: "crew", moment: "before", recoverSeconds: 1 }),
      result({ target: "crew", moment: "after", recoverSeconds: 5 }),
      result({ target: "tirion", moment: "before", recoverSeconds: 3, repeated: 1 }),
    ]).split("\n");
    expect(table[0]).toBe("target   before   during   after    kills");
    expect(table[1]).toBe("crew     1        0        1        2");
    expect(table[3]).toBe("tirion   1        0        0        1");
    expect(table[4]).toBe("all      2        0        1        3");
    expect(table[5]).toBe("repeated 1, lost 0, finished again 0, recover median 3.0 s, max 5.0 s");
  });

  it("has a median for even and empty lists", () => {
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBe(0);
  });
});

describe("soakMain", () => {
  it("rotates the targets, appends lines and summarizes", async () => {
    const root = scratchDir("chaos soak");
    const seen: string[] = [];
    const t = io({
      root,
      kill: async (o) => {
        seen.push(`${o.seed}:${o.target}`);
        return result({ seed: o.seed, target: o.target });
      },
    });
    expect(await soakMain(["--kills", "4", "--seed", "6"], t.io)).toBe(0);
    expect(seen).toEqual(["6:crew", "7:agent", "8:tirion", "9:crew"]);
    const lines = readFileSync(join(root, "results", "chaos.csv"), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(5);
    expect(t.out.find((l) => l.startsWith("summary:"))).toContain(
      "summary: 4 kills (agent 1, crew 2, tirion 1)",
    );
    expect(t.out.at(-1)).toContain(
      "repeated 0, lost 0, finished again 0, recover median 3.1 s, max 3.1 s",
    );
    await soakMain(["--kills", "1", "--seed", "6"], t.io);
    expect(
      readFileSync(join(root, "results", "chaos.csv"), "utf8")
        .trim()
        .split("\n"),
    ).toHaveLength(6);
  });

  it("exits 1 for a repeated effect in a normal run", async () => {
    const root = scratchDir("chaos soak");
    const t = io({ root, kill: async () => result({ repeated: 1 }) });
    expect(await soakMain(["--kills", "1", "--seed", "1"], t.io)).toBe(1);
  });

  it("exits 1 when a finished step ran again, and shows it in the summary", async () => {
    const root = scratchDir("chaos soak");
    const t = io({ root, kill: async () => result({ finishedAgain: 2 }) });
    expect(await soakMain(["--kills", "1", "--seed", "1"], t.io)).toBe(1);
    expect(t.err.join()).toContain("2 finished step(s) ran again");
    expect(t.out.join("\n")).toContain("finished steps run again 2");
    expect(t.out.at(-1)).toContain("finished again 2");
  });

  it("control run: exit 0 with repeats, exit 1 without, separate file", async () => {
    const root = scratchDir("chaos soak");
    const flags: (boolean | undefined)[] = [];
    const some = io({
      root,
      kill: async (o) => {
        flags.push(o.withoutReconcile);
        return result({ repeated: 2 });
      },
    });
    expect(await soakMain(["--kills", "1", "--seed", "1", "--without-reconcile"], some.io)).toBe(0);
    expect(flags).toEqual([true]);
    expect(some.out.join("\n")).toContain("control produced 2 repeated effect(s)");
    expect(readFileSync(join(root, "results", "chaos-control.csv"), "utf8")).toContain(CSV_HEADER);
    const none = io({ root, kill: async () => result() });
    expect(await soakMain(["--kills", "1", "--seed", "1", "--without-reconcile"], none.io)).toBe(1);
    expect(none.err.join()).toContain(
      "control produced no repeats: the test is not testing anything",
    );
  });

  it("rejects bad arguments and failed kills", async () => {
    mkdirSync(scratchDir("chaos soak"), { recursive: true });
    expect(await soakMain([], io().io)).toBe(2);
    expect(await soakMain(["--kills", "-1"], io().io)).toBe(2);
    const t = io({
      root: scratchDir("chaos soak"),
      kill: async () => {
        throw new Error("boom");
      },
    });
    expect(await soakMain(["--kills", "2", "--seed", "1"], t.io)).toBe(1);
    expect(t.err.join()).toContain("boom");
  });
});
