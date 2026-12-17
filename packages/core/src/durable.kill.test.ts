import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JOURNAL_WARNING } from "../../../scripts/check-run-logs.js";
import { countEffects } from "../../../scripts/count-effects.js";
import { effectKey } from "./effect.js";
import { readEvents } from "./events.js";
import {
  type Exit,
  KILL_TEST_TIMEOUT_MS,
  killAll,
  type Remote,
  scratchDir,
  spawnTs,
  startRemote,
  waitExit,
} from "./test-support/harness.js";

const STEPS = ["1", "2", "3", "4"];
const POINTS = ["before", "accepted", "recorded"] as const;
const keyOf = (id: string, step: string) =>
  effectKey({
    repo: "fixture/repo",
    module: `case-${id}`,
    patchHash: "p0",
    action: `write_${step}`,
  });

let root: string;
let remote: Remote;

beforeAll(async () => {
  root = scratchDir("kill");
  remote = await startRemote(root, 300);
});

afterAll(async () => {
  await remote.stop();
  killAll();
});

function runWorkflow(id: string, killAt: string, env: Record<string, string> = {}): Promise<Exit> {
  const caseDir = join(root, `case ${id}`);
  return waitExit(
    spawnTs(
      "workflow-child.ts",
      [join(caseDir, "state"), join(caseDir, "run"), String(remote.port), id, killAt],
      env,
    ),
  );
}

function expectClean(exit: Exit): void {
  expect(`${exit.stdout}${exit.stderr}`).not.toContain(JOURNAL_WARNING);
}

async function killAndResume(
  id: string,
  step: string,
  point: string,
  env: Record<string, string> = {},
): Promise<void> {
  const killed = await runWorkflow(id, `${step}:${point}`, env);
  expect(killed.signal, killed.stderr).toBe("SIGKILL");
  expectClean(killed);
  const resumed = await runWorkflow(id, "", env);
  expect(resumed.code, resumed.stderr).toBe(0);
  expect(resumed.stdout).toContain('"status":"succeeded"');
  expectClean(resumed);
  const finished = STEPS.filter((s) => s < step || (point === "recorded" && s === step));
  const reused = readEvents(join(root, `case ${id}`, "run"))
    .filter((event) => event.kind === "effect.reused")
    .map((event) => event.data?.key);
  for (const s of finished) expect(reused, `step ${s} reused`).toContain(keyOf(id, s));
}

describe.concurrent("a four-step workflow killed with SIGKILL", () => {
  for (const step of STEPS) {
    for (const point of POINTS) {
      const id = `s${step}-${point}`;
      it(
        `resumes after a kill in step ${step} ${point} the write, one effect per key`,
        async () => {
          await killAndResume(id, step, point);
          for (const s of STEPS) expect(remote.posts(keyOf(id, s)), `step ${s}`).toBe(1);
          expect(countEffects(join(root, `case ${id}`, "run")).duplicates).toEqual({});
        },
        KILL_TEST_TIMEOUT_MS,
      );
    }
  }

  it(
    "repeats a write when reconcile is stubbed to return undefined",
    async () => {
      const id = "stubbed";
      await killAndResume(id, "2", "accepted", { STUB_RECONCILE: "1" });
      expect(remote.posts(keyOf(id, "2"))).toBe(2);
    },
    KILL_TEST_TIMEOUT_MS,
  );
});
