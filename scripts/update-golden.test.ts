/**
 * The one way to rewrite the golden files of the report's fixture night
 * (`packages/report/src/test-support/golden`). It does nothing in a normal test run. After a change to
 * the report or to `night-shift.log` that you mean to make, run it by hand:
 *
 *   UPDATE_GOLDEN=1 pnpm exec vitest run scripts/update-golden.test.ts
 *
 * Then read the diff of the golden files before you commit it.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  fixtureOutputs,
  GOLDEN_DIR,
  GOLDEN_FILES,
} from "../packages/report/src/test-support/golden.js";

describe("update-golden", () => {
  it.skipIf(process.env.UPDATE_GOLDEN !== "1")("rewrites the golden files", async () => {
    const outputs = await fixtureOutputs();
    mkdirSync(GOLDEN_DIR, { recursive: true });
    for (const [name, make] of Object.entries(GOLDEN_FILES)) {
      writeFileSync(join(GOLDEN_DIR, name), make(outputs));
    }
    expect(Object.keys(GOLDEN_FILES).length).toBeGreaterThan(0);
  });
});
