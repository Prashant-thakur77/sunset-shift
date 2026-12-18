import { join } from "node:path";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import { runWorker } from "./worker.js";

const root = scratchDir("chaos worker");

function run(name: string, hang: boolean, extra: { command?: string; prompt?: string }) {
  const said: string[] = [];
  const died: string[] = [];
  const done = runWorker({ home: join(root, name) }, hang, {
    say: (l) => said.push(l),
    onDied: (r) => died.push(r),
    ...extra,
  });
  return { done, said, died };
}

describe("runWorker", () => {
  it("accepts a stand-in that exits 0 on the restart run", async () => {
    const r = run("ok", false, {});
    await r.done;
    expect(r.died).toEqual([]);
  });

  it("treats a non-zero exit as a dead worker when not hanging", async () => {
    const r = run("fail", false, { prompt: "fail" });
    await r.done;
    expect(r.died).toEqual(["exit 1"]);
  });

  it("treats a spawn error as a dead worker", async () => {
    const r = run("spawn", false, { command: join(root, "no-such-program") });
    await r.done;
    expect(r.died).toHaveLength(1);
    expect(r.died[0]).toMatch(/^spawn error/);
  });
});
