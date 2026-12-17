import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { killAll, scratchDir, spawnTs, waitExit } from "@sunset-shift/core/test-support";
import { afterAll, describe, expect, it } from "vitest";
import { FilePrRemote } from "../../../saga/src/test-support/pr-remote.js";
import { FakeGithub } from "../../../tools/src/test-support/github-fake.js";

const CHILD = join(import.meta.dirname, "../test-support/gatekeeper-child.ts");
const root = scratchDir("gatekeeper kill");
afterAll(killAll);

describe("Gatekeeper after SIGKILL", () => {
  it.each(["open_pull_request", "merge", "comment"])(
    "leaves one pull request, one comment and one merge after a kill right after %s",
    async (op) => {
      const dir = join(root, `case ${op}`);
      FilePrRemote.seed(join(dir, "remote.json"), { number: 1, headSha: "h1" });
      const seed = new FakeGithub(join(dir, "github.json"));
      seed.branches.mig = "h1";
      seed.save();
      const killed = await waitExit(spawnTs(CHILD, [dir, op]));
      expect(killed.signal, killed.stderr).toBe("SIGKILL");
      const resumed = await waitExit(spawnTs(CHILD, [dir]));
      expect(resumed.code, resumed.stderr).toBe(0);
      expect(JSON.parse(resumed.stdout.trim().split("\n").at(-1) ?? "{}")).toMatchObject({
        state: "merged",
      });
      const again = await waitExit(spawnTs(CHILD, [dir]));
      expect(again.code, again.stderr).toBe(0);
      const github = JSON.parse(readFileSync(join(dir, "github.json"), "utf8")) as {
        pulls: unknown[];
        comments: Record<string, unknown[]>;
      };
      expect(github.pulls).toHaveLength(1);
      expect(github.comments["1"]).toHaveLength(1);
      expect(FilePrRemote.read(join(dir, "remote.json")).merges).toBe(1);
    },
    60_000,
  );

  it("refuses to start on a broken promotion ledger", async () => {
    const dir = join(root, "case ledger");
    FilePrRemote.seed(join(dir, "remote.json"), { number: 1, headSha: "h1" });
    mkdirSync(join(dir, "run"), { recursive: true });
    writeFileSync(join(dir, "run", "promotion-ledger.jsonl"), '{"v":2,"seq":5}\n');
    const run = await waitExit(spawnTs(CHILD, [dir]));
    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain("promotion ledger chain is broken");
  }, 60_000);
});
