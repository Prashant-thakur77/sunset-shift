import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  KILL_TEST_TIMEOUT_MS,
  killAll,
  scratchDir,
  spawnTs,
  waitExit,
} from "@sunset-shift/core/test-support";
import { afterAll, describe, expect, it } from "vitest";
import { countEffects } from "../../../scripts/count-effects.js";
import { FakeGithub } from "./test-support/fake-github.js";

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "test-support", "issue-child.ts");

afterAll(killAll);

describe("a kill after GitHub accepted the issue", () => {
  it(
    "finds the issue on restart and opens no second one",
    async () => {
      const root = scratchDir("issue-kill");
      const state = join(root, "state");
      const run = join(root, "run");
      const github = new FakeGithub({ repo: "o/n" });
      await github.start();
      try {
        const args = (kill: string) => [state, run, github.baseUrl, kill];

        const killed = await waitExit(spawnTs(CHILD, args("yes")));
        expect(killed.signal).toBe("SIGKILL");
        expect(github.creates()).toBe(1);

        const restarted = await waitExit(spawnTs(CHILD, args("no")));
        expect(restarted.code).toBe(0);
        expect(JSON.parse(restarted.stdout.trim())).toMatchObject({
          status: "posted",
          url: "https://github.com/o/n/issues/1",
          source: "reconciled",
        });
        expect(github.creates()).toBe(1);
        expect(countEffects(run).duplicates).toEqual({});
      } finally {
        await github.stop();
      }
    },
    KILL_TEST_TIMEOUT_MS,
  );
});
