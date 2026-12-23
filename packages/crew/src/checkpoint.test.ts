import { writeFileSync } from "node:fs";
import { manifestHash } from "@sunset-shift/challenger";
import { scratchDir } from "@sunset-shift/core/test-support";
import { describe, expect, it } from "vitest";
import {
  checkpointFile,
  type ModuleCheckpoint,
  readCheckpoint,
  writeCheckpoint,
} from "./checkpoint.js";
import { fakeManifest } from "./test-support/characterizer.js";

function make(extra: Partial<ModuleCheckpoint> = {}): ModuleCheckpoint {
  const manifest = fakeManifest();
  return {
    version: 1,
    epoch: "2026-01-01",
    repo: "o/a",
    module: "m",
    pack: "java17",
    baseCommit: "abc",
    manifestHash: manifestHash(manifest),
    stage: "migrate",
    manifest,
    residue: {} as ModuleCheckpoint["residue"],
    patchHash: "p1",
    attempts: 1,
    environmentRetries: 0,
    flakyReruns: 0,
    restoredWorkflowFiles: [],
    evidence: [],
    refusals: [],
    unchangedTimes: 0,
    round: 0,
    loop: 0,
    ...extra,
  };
}

describe("checkpoint standing refusals", () => {
  it("saves and loads the field", async () => {
    const path = checkpointFile(scratchDir("checkpoint standing"), "k");
    const standing = [{ reason: "class_reader_too_old", evidence: "Guice 3.0" }];
    await writeCheckpoint(path, make({ standing }));
    const read = await readCheckpoint(path);
    expect(read.state === "found" && read.checkpoint.standing).toEqual(standing);
  });

  it("loads an old file without it and refuses a damaged one", async () => {
    const dir = scratchDir("checkpoint old");
    const old = checkpointFile(dir, "old");
    await writeCheckpoint(old, make());
    const read = await readCheckpoint(old);
    expect(read.state === "found" && read.checkpoint.standing).toBeUndefined();
    const bad = checkpointFile(dir, "bad");
    await writeCheckpoint(bad, make());
    writeFileSync(bad, JSON.stringify({ ...make(), standing: [1] }));
    expect(await readCheckpoint(bad)).toMatchObject({ state: "damaged" });
  });
});
