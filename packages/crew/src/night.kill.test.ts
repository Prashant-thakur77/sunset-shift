import { join } from "node:path";
import {
  killAll,
  scratchDir,
  spawnTs,
  waitExit,
  waitForLine,
} from "@sunset-shift/core/test-support";
import { afterAll, describe, expect, it } from "vitest";
import { countEffects } from "../../../scripts/count-effects.js";
import { EPOCH, remoteKeys } from "./test-support/night.js";

const CHILD = join(import.meta.dirname, "test-support/night-child.ts");
const root = scratchDir("night kill");
afterAll(killAll);

interface Finished {
  status: string;
  reason: string;
  counts: Record<string, number>;
  outcomes: { repo: string; state: string }[];
}

const states = (result: Finished) =>
  Object.fromEntries(result.outcomes.map((o) => [o.repo, o.state]));
const lastLine = (text: string): Finished =>
  JSON.parse(text.trim().split("\n").at(-1) ?? "{}") as Finished;

const EXPECTED = { "o/merged": "merged", "o/parked": "parked", "o/refused": "refused" };

describe("a second process for the same epoch", () => {
  it("gets held while the first one runs", async () => {
    const home = join(root, "held");
    const first = spawnTs(CHILD, [home], { NIGHT_DELAY_MS: "4000" });
    const done = waitExit(first);
    await waitForLine(first, "module-started");
    const second = await waitExit(spawnTs(CHILD, [home]));
    expect(second.code, second.stderr).toBe(0);
    expect(lastLine(second.stdout)).toMatchObject({ status: "held", epoch: EPOCH });
    const ended = await done;
    expect(ended.code, ended.stderr).toBe(0);
    expect(states(lastLine(ended.stdout))).toEqual(EXPECTED);
  }, 120_000);
});

describe("the night killed with SIGKILL and started again with the same epoch", () => {
  it("ends the same without a kill", async () => {
    const home = join(root, "plain");
    const run = await waitExit(spawnTs(CHILD, [home]));
    expect(run.code, run.stderr).toBe(0);
    const result = lastLine(run.stdout);
    expect(states(result)).toEqual(EXPECTED);
    expect(result.reason).toBe("no_work");
  }, 120_000);

  it.each([
    "o/merged:start",
    "o/merged:before",
    "o/merged:accepted",
    "o/merged:recorded",
    "o/refused:before",
    "o/refused:accepted",
    "o/refused:recorded",
  ])(
    "gives the same end states and one effect per key after a kill at %s",
    async (killAt) => {
      const home = join(root, `kill ${killAt.replace(/[^a-z]/g, "-")}`);
      const killed = await waitExit(spawnTs(CHILD, [home, killAt]));
      expect(killed.signal, killed.stderr).toBe("SIGKILL");
      const resumed = await waitExit(spawnTs(CHILD, [home]));
      expect(resumed.code, resumed.stderr).toBe(0);
      const result = lastLine(resumed.stdout);
      expect(states(result)).toEqual(EXPECTED);
      const runDir = join(home, "runs", EPOCH);
      expect(countEffects(runDir).duplicates).toEqual({});
      // A kill after the remote accepted the write and before the effect line is caught by
      // `reconcile`: the write is on the remote once, and no line is written for it.
      const performed = killAt.endsWith(":accepted") ? 1 : 2;
      expect(countEffects(runDir).total).toBe(performed);
      const keys = remoteKeys(home);
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys).toHaveLength(2);
      // A third start finds every module ended and changes nothing.
      const again = await waitExit(spawnTs(CHILD, [home]));
      expect(again.code, again.stderr).toBe(0);
      expect(states(lastLine(again.stdout))).toEqual(EXPECTED);
      expect(countEffects(runDir).total).toBe(performed);
    },
    180_000,
  );
});
