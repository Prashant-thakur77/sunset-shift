import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compareCodeUnits } from "./compare.js";
import { effectKey } from "./effect.js";
import {
  CHILD_PROCESS_TEST_TIMEOUT_MS,
  type Exit,
  killAll,
  type Remote,
  scratchDir,
  spawnTs,
  startRemote,
  waitExit,
  waitForLine,
} from "./test-support/harness.js";

let root: string;
let remote: Remote;

beforeAll(async () => {
  root = scratchDir("concurrency");
  remote = await startRemote(root, 300);
});

afterAll(async () => {
  await remote.stop();
  killAll();
});

const keyOf = (name: string) =>
  effectKey({ repo: "fixture/repo", module: name, patchHash: "p0", action: "write" });
const args = (name: string, startAt: number, mode: string) => [
  join(root, name, "state"),
  join(root, name, "run"),
  String(remote.port),
  keyOf(name),
  String(startAt),
  mode,
];
const sourceOf = (exit: Exit) =>
  (JSON.parse(exit.stdout.trim().split("\n").at(-1) ?? "{}") as { source?: string }).source;

describe.concurrent("two processes calling effect() with one key", () => {
  it(
    "at the same moment produce one write",
    async () => {
      const startAt = Date.now() + 1_500;
      const [a, b] = await Promise.all([
        waitExit(spawnTs("effect-child.ts", args("same-moment", startAt, "normal"))),
        waitExit(spawnTs("effect-child.ts", args("same-moment", startAt, "normal"))),
      ]);
      expect([a.code, b.code], `${a.stderr}${b.stderr}`).toEqual([0, 0]);
      expect([sourceOf(a) ?? "", sourceOf(b) ?? ""].sort(compareCodeUnits)).toEqual([
        "ledger",
        "performed",
      ]);
      expect(remote.posts(keyOf("same-moment"))).toBe(1);
    },
    CHILD_PROCESS_TEST_TIMEOUT_MS,
  );

  for (const [mode, expected] of [
    ["die-before", "performed"],
    ["die-after", "reconciled"],
  ] as const) {
    it(
      `take over from a holder killed ${mode === "die-before" ? "before" : "after"} its write, reconciling first`,
      async () => {
        const name = `takeover-${mode}`;
        const holder = spawnTs("effect-child.ts", args(name, 0, mode));
        const holderExit = waitExit(holder);
        await waitForLine(holder, "acting");
        const waiter = await waitExit(spawnTs("effect-child.ts", args(name, 0, "normal")));
        expect((await holderExit).signal).toBe("SIGKILL");
        expect(waiter.code, waiter.stderr).toBe(0);
        expect(sourceOf(waiter)).toBe(expected);
        expect(remote.posts(keyOf(name))).toBe(1);
      },
      CHILD_PROCESS_TEST_TIMEOUT_MS,
    );
  }
});
