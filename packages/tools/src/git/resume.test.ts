import { chmodSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { moduleSlug, openBudget, sunsetPath } from "@sunset-shift/core";
import { KILL_TEST_TIMEOUT_MS, killAll, spawnTs, waitExit } from "@sunset-shift/core/test-support";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { journalState, RESUME_PROMPT, resumableSession, runTirion } from "../tirion/worker.js";
import { createGitRunner } from "./run.js";
import { ensureClone, prepareWorktree, resolveCommit } from "./worktree.js";

const TIRION_DIR = fileURLToPath(new URL("../tirion/test-support/", import.meta.url));
const FAKE = join(TIRION_DIR, "fake-tirion.mjs");
const CHILD = join(TIRION_DIR, "tirion-child.ts");
const EPOCH = "2026-09-22";
const KEY = "acme/app:core:1";
const MODULE_ID = "org.acme:core";

beforeAll(() => chmodSync(FAKE, 0o755));
afterAll(() => killAll());

const real = createGitRunner({ allowLocal: true });
const IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];

async function makeOrigin(root: string): Promise<{ origin: string; commit: string }> {
  const origin = join(root, "origin repo");
  await mkdir(origin, { recursive: true });
  await real({ args: ["init", "--quiet", "-b", "main"], cwd: origin });
  await writeFile(join(origin, "a.txt"), "hello\n");
  await real({ args: ["add", "a.txt"], cwd: origin });
  await real({ args: [...IDENTITY, "commit", "--quiet", "-m", "first"], cwd: origin });
  return { origin, commit: await resolveCommit(origin, "HEAD", real) };
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("a Tirion session killed in a worktree", { timeout: KILL_TEST_TIMEOUT_MS }, () => {
  it("keeps its edits through prepareWorktree and runTirion resumes there", async () => {
    const base = sunsetPath(["tests", "resume test"]);
    await mkdir(base, { recursive: true });
    const root = await mkdtemp(join(base, "case "));
    const env = { SUNSET_HOME: join(root, "home") };
    const options = { run: real, env, emit: () => undefined };
    const { origin, commit } = await makeOrigin(root);
    const clone = await ensureClone({ name: "app", url: origin }, options);
    const request = {
      repo: "app",
      module: MODULE_ID,
      attempt: 1,
      baseCommit: commit,
      onDirty: "keep",
    } as const;
    const first = await prepareWorktree(clone, request, options);
    expect(first.path).toBe(
      join(sunsetPath(["worktrees", "app"], env), `${moduleSlug(MODULE_ID)}-1`),
    );

    const runDir = join(root, "runs", EPOCH);
    const budgetDir = join(root, "budget");
    const child = spawnTs(CHILD, [runDir, budgetDir, first.path, "hang-after-header", FAKE]);
    await waitFor(() => journalState(runDir, KEY).sessionId !== null, "the session id");
    child.kill("SIGKILL");
    await waitExit(child);
    const callsFile = join(dirname(dirname(first.path)), "fake-calls.jsonl");
    for (const line of readFileSync(callsFile, "utf8").split("\n")) {
      if (line === "") continue;
      try {
        process.kill((JSON.parse(line) as { pid: number }).pid, "SIGKILL");
      } catch {
        // already gone
      }
    }

    const sessionId = resumableSession(runDir, KEY);
    expect(sessionId).toMatch(/^sess_fake/);
    expect(await readFile(join(first.path, "a.txt"), "utf8")).toBe("hello\nworld 0\n");

    const again = await prepareWorktree(clone, request, options);
    expect(again).toMatchObject({ path: first.path, recreated: false, dirty: true });
    expect(await readFile(join(again.path, "a.txt"), "utf8")).toBe("hello\nworld 0\n");

    const budget = openBudget(budgetDir, EPOCH, { nightUsd: 10, repoUsd: 5 });
    try {
      const outcome = await runTirion(
        {
          epoch: EPOCH,
          runDir,
          budget,
          command: FAKE,
          vortex: { check: async () => ({ name: "tirion", status: "pass", message: "ready" }) },
          retryBaseMs: 1,
          sleep: async () => undefined,
        },
        {
          repo: "acme/app",
          module: "core",
          attempt: 1,
          key: KEY,
          prompt: "patched",
          worktree: again.path,
          timeoutS: 60,
          maxUsd: 1,
        },
      );
      expect(outcome).toMatchObject({ kind: "patched", resumed: true, sessionId });
    } finally {
      budget.close();
    }
    const calls = readFileSync(callsFile, "utf8")
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l) as { argv: string[]; aTxt: string | null });
    const last = calls.at(-1);
    expect(last?.argv.slice(0, 4)).toEqual(["--resume", sessionId, "--prompt", RESUME_PROMPT]);
    // The resumed run started on the edit made before the kill.
    expect(last?.aTxt).toBe("hello\nworld 0\n");
  });
});
