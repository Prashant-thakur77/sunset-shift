import { join } from "node:path";
import {
  KILL_TEST_TIMEOUT_MS,
  killAll,
  scratchDir,
  spawnTs,
  waitExit,
} from "@sunset-shift/core/test-support";
import { afterAll, describe, expect, it } from "vitest";
import { countEffects } from "../../../scripts/count-effects.js";
import { FilePrRemote } from "./test-support/pr-remote.js";

const CHILD = join(import.meta.dirname, "test-support", "saga-child.ts");
const root = scratchDir("saga-kill");

afterAll(() => killAll());

const POINTS = [
  "step:intent",
  "getPullRequest:before",
  "step:reconcile",
  "merge:before",
  "merge:after",
  "step:merge",
  "isOnBase:before",
  "isOnBase:after",
  "step:verify",
  "step:receipt",
];

describe.concurrent("the merge saga killed with SIGKILL", () => {
  for (const point of POINTS) {
    it(
      `resumes after a kill at ${point} with one merge and no revert`,
      async () => {
        const dir = join(root, `case ${point.replace(":", "-")}`);
        FilePrRemote.seed(join(dir, "remote.json"), { number: 7, headSha: "h1" });
        const killed = await waitExit(spawnTs(CHILD, [dir, point]));
        expect(killed.signal, killed.stderr).toBe("SIGKILL");
        const resumed = await waitExit(spawnTs(CHILD, [dir]));
        expect(resumed.code, resumed.stderr).toBe(0);
        const outcome = JSON.parse(resumed.stdout.trim().split("\n").at(-1) ?? "{}") as {
          state: string;
        };
        expect(outcome.state).toBe("merged");
        const state = FilePrRemote.read(join(dir, "remote.json"));
        expect(state.merges).toBe(1);
        expect(state.reverts).toEqual([]);
        expect(countEffects(join(dir, "run")).duplicates).toEqual({});
      },
      KILL_TEST_TIMEOUT_MS,
    );
  }

  it(
    "reports a merge that landed before the kill as reconciled",
    async () => {
      const dir = join(root, "case reconciled");
      FilePrRemote.seed(join(dir, "remote.json"), { number: 7, headSha: "h1" });
      await waitExit(spawnTs(CHILD, [dir, "merge:after"]));
      const resumed = await waitExit(spawnTs(CHILD, [dir]));
      expect(JSON.parse(resumed.stdout.trim().split("\n").at(-1) ?? "{}")).toMatchObject({
        state: "merged",
        source: "reconciled",
      });
    },
    KILL_TEST_TIMEOUT_MS,
  );
});
