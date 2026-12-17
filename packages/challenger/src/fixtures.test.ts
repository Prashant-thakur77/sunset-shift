/**
 * The fuzz fixture changes `isEven` for one value only. The inputs are seeded, so this checks that
 * the golden inputs never reach that value and the fuzz inputs do: the patch is then refused by
 * fuzzing and by nothing else.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_SEED } from "./behaviour.js";
import { FUZZ_RANDOM_INPUTS } from "./fuzz.js";
import { GOLDEN_RANDOM_INPUTS } from "./golden.js";
import { patchCases } from "./test-support/fixture.js";
import { generateInputs, methodSeed } from "./values.js";

const IS_EVEN = "com.example.calc.Calculator#isEven(int)";
const FUZZ_ONLY_VALUE = "46";

describe("fuzz fixture", () => {
  it("reaches the changed value only with the fuzz inputs", async () => {
    const golden = generateInputs(
      ["int"],
      methodSeed(DEFAULT_SEED, IS_EVEN),
      GOLDEN_RANDOM_INPUTS,
    ).map((i) => i[0]);
    const fuzz = generateInputs(
      ["int"],
      methodSeed((DEFAULT_SEED + 1) >>> 0, IS_EVEN),
      FUZZ_RANDOM_INPUTS,
    ).map((i) => i[0]);
    const candidates = fuzz.filter(
      (v) =>
        !golden.includes(v) && Number(v) % 2 === 0 && Math.abs(Number(v)) < 64 && Number(v) > 6,
    );
    expect(golden, `candidates: ${[...new Set(candidates)].join(" ")}`).not.toContain(
      FUZZ_ONLY_VALUE,
    );
    expect(fuzz, `candidates: ${[...new Set(candidates)].join(" ")}`).toContain(FUZZ_ONLY_VALUE);
    const patch = (await patchCases())["fuzz-counterexample"];
    expect(JSON.stringify(patch)).toContain(`n != ${FUZZ_ONLY_VALUE}`);
  });
});
