import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { SCRATCH_DIR } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { scanClasses } from "./class-version.js";
import { scratchTracked } from "./scratch.js";
import { classBytes, scratch } from "./test-support/fixture.js";

const run = promisify(execFile);
/** Local git only: a few seconds and little output. */
const git = (cwd: string, args: string[]) =>
  run("git", args, { cwd, timeout: 30_000, maxBuffer: 1024 * 1024 });

/** A module with one class of the patch and library classes Tirion unpacked in the scratch folder. */
async function withLibrary(name: string): Promise<string> {
  const dir = await scratch(name);
  await mkdir(join(dir, "target/classes"), { recursive: true });
  await writeFile(join(dir, "target/classes/A.class"), classBytes(61));
  const lib = join(dir, SCRATCH_DIR, "agent", "x", "target", "classes", "org", "lib");
  await mkdir(lib, { recursive: true });
  for (let i = 0; i < 3; i++) await writeFile(join(lib, `L${i}.class`), classBytes(52));
  await writeFile(join(dir, SCRATCH_DIR, "agent", "Loose.class"), classBytes(50));
  return dir;
}

describe("the scratch folder in the class scan", () => {
  it("never reads class files below the scratch folder", async () => {
    const dir = await withLibrary("scratch-scan");
    const scan = await scanClasses(dir);
    expect(scan.classes).toEqual([{ file: "target/classes/A.class", major: 61 }]);
    expect(scan.sourceClasses).toEqual([]);
  });

  it("reads them when asked, for a folder the repository tracks", async () => {
    const dir = await withLibrary("scratch-scan-tracked");
    const scan = await scanClasses(dir, { scanScratch: true });
    expect(scan.classes.map((c) => c.file)).toEqual([
      `${SCRATCH_DIR}/agent/x/target/classes/org/lib/L0.class`,
      `${SCRATCH_DIR}/agent/x/target/classes/org/lib/L1.class`,
      `${SCRATCH_DIR}/agent/x/target/classes/org/lib/L2.class`,
      "target/classes/A.class",
    ]);
  });

  it("knows a tracked scratch folder from the crew's own", async () => {
    const dir = await withLibrary("scratch-tracked");
    await git(dir, ["init", "-q"]);
    expect(await scratchTracked(dir)).toBe(false);
    await git(dir, ["add", "--", join(SCRATCH_DIR, "agent", "Loose.class")]);
    expect(await scratchTracked(dir)).toBe(true);
  });

  it("answers untracked and reports why when git cannot be asked", async () => {
    const errors: string[] = [];
    const missing = join(await scratch("scratch-missing"), "nope");
    expect(await scratchTracked(missing, (m) => errors.push(m))).toBe(false);
    expect(errors).toHaveLength(1);
  });
});
