import { readFileSync } from "node:fs";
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

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "test-support", "email-child.ts");

afterAll(killAll);

describe("a kill during delivery", () => {
  it(
    "leads to one email",
    async () => {
      const root = scratchDir("email-kill");
      const state = join(root, "state");
      const run = join(root, "run");
      const mailbox = join(root, "mailbox.txt");
      const args = (kill: string) => [state, run, mailbox, kill];

      const killed = await waitExit(spawnTs(CHILD, args("yes")));
      expect(killed.signal).toBe("SIGKILL");
      expect(readFileSync(mailbox, "utf8").trim().split("\n")).toHaveLength(1);

      const restarted = await waitExit(spawnTs(CHILD, args("no")));
      expect(restarted.code).toBe(0);
      expect(JSON.parse(restarted.stdout.trim())).toMatchObject({ status: "sent" });
      expect(readFileSync(mailbox, "utf8").trim().split("\n")).toHaveLength(1);
      expect(countEffects(run).duplicates).toEqual({});
    },
    KILL_TEST_TIMEOUT_MS,
  );
});
