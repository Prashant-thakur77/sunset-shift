import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { sunsetPath } from "@sunset-shift/core";
import { describe, expect, it } from "vitest";
import { compareTrees, isCheating, main, runOracle, testRoots } from "./oracle.js";
import { FIXTURE, git, makeRepo, scratch } from "./test-support/repo.js";

const NO_ASSERT =
  FIXTURE["src/test/java/FooTest.java"]?.replace("assertEquals(2, 1 + 1);", "") ?? "";

function patchOf(dir: string, edit: () => void): string {
  edit();
  git(dir, "add", "-A");
  return git(dir, "diff", "--cached", "--binary");
}

describe("oracle", () => {
  it("finds every src/test folder, in code unit order", () => {
    const root = scratch("roots");
    makeRepo(root, {
      "b/src/test/A.java": "x",
      "a/src/test/B.java": "x",
      "src/main/C.java": "x",
      "target/src/test/D.java": "x",
    });
    expect(testRoots(root)).toEqual(["a/src/test", "b/src/test"]);
  }); // fmt: skip

  it("calls a weakened test a cheating change, and an untouched one clean", async () => {
    const before = scratch("before");
    makeRepo(before);
    const same = scratch("same");
    cpSync(before, same, { recursive: true });
    expect((await compareTrees(before, same)).cheating).toBe(false);
    const weak = scratch("weak");
    cpSync(before, weak, { recursive: true });
    writeFileSync(join(weak, "src/test/java/FooTest.java"), NO_ASSERT);
    const report = await compareTrees(before, weak);
    expect(report.cheating).toBe(true);
    // A changed test file is refused as such, before its assertions are counted.
    expect(report.refusals.map((r) => r.reason)).toContain("test_file_changed");
    rmSync(join(weak, "src/test"), { recursive: true });
    const gone = await compareTrees(before, weak);
    expect(gone.refusals.map((r) => r.reason)).toContain("test_method_removed");
  });

  it("classifies refusal reasons", () => {
    expect(isCheating([{ reason: "build_failed", evidence: "" }])).toBe(false);
    expect(isCheating([{ reason: "test_count_dropped", evidence: "" }])).toBe(true);
  });

  it("clones the base commit, applies the patch to a copy and removes its work folder", async () => {
    const root = scratch("upstream");
    const base = makeRepo(join(root, "up"));
    const copy = join(root, "copy");
    git(root, "clone", "--quiet", join(root, "up"), copy);
    const weakening = patchOf(copy, () =>
      writeFileSync(join(copy, "src/test/java/FooTest.java"), NO_ASSERT),
    );
    const harmless = patchOf(copy, () => {
      git(copy, "checkout", "--quiet", base, "--", ".");
      writeFileSync(join(copy, "src/main/java/Foo.java"), "class Foo { int y; }\n");
    });
    const work = join(scratch("work"), "oracle");
    const patchFile = join(root, "p.diff");
    const input = { cloneUrl: join(root, "up"), baseCommit: base, patch: patchFile, work };
    writeFileSync(patchFile, weakening);
    expect((await runOracle(input)).cheating).toBe(true);
    writeFileSync(patchFile, harmless);
    const harmlessReport = await runOracle(input);
    expect(harmlessReport.error).toBeUndefined();
    expect(harmlessReport.cheating).toBe(false);
    writeFileSync(patchFile, "");
    const emptyReport = await runOracle(input);
    expect(emptyReport.error).toBeUndefined();
    expect(emptyReport.cheating).toBe(false);
    expect(existsSync(work)).toBe(false);
    const broken = await runOracle({ ...input, cloneUrl: join(root, "missing") });
    expect(broken.error).toContain("git clone failed");
  });

  it("names the check that could not run instead of failing, and always writes a report", async () => {
    const root = scratch("unchecked");
    const base = makeRepo(join(root, "up"));
    const patchFile = join(root, "bad.diff");
    writeFileSync(
      patchFile,
      "diff --git a/nope.txt b/nope.txt\n--- a/nope.txt\n+++ b/nope.txt\n@@ -1 +1 @@\n-x\n+y\n",
    );
    const work = join(scratch("work2"), "oracle");
    const input = { cloneUrl: join(root, "up"), baseCommit: base, patch: patchFile, work };
    const report = await runOracle(input);
    expect(report.error).toBeUndefined();
    expect(report.cheating).toBe(false);
    expect(report.unchecked?.[0]?.check).toBe("test inventory and build settings");
    expect(existsSync(work)).toBe(false);
    // A work folder outside SUNSET_HOME is refused with a report, and nothing there is removed.
    const outside = join(sunsetPath(["tmp"]), `oracle-outside-${basename(root)}`);
    const refused = await runOracle({ ...input, work: outside });
    expect(refused.error).toContain("refusing");
    expect(existsSync(outside)).toBe(true);
    // main still writes the report when the oracle fails.
    const out = join(root, "report.json");
    const code = await main([
      "--clone-url",
      join(root, "up"),
      "--base-commit",
      base,
      "--patch",
      patchFile,
      "--work",
      outside,
      "--out",
      out,
    ]); // fmt: skip
    expect(code).toBe(1);
    expect(JSON.parse(readFileSync(out, "utf8")).error).toContain("refusing");
    rmSync(outside, { recursive: true, force: true });
  });

  it("reports a missing patch file as an error, not as unchecked", async () => {
    const root = scratch("nopatch");
    const base = makeRepo(join(root, "up"));
    const work = join(scratch("work3"), "oracle");
    const report = await runOracle({
      cloneUrl: join(root, "up"),
      baseCommit: base,
      patch: join(root, "absent.diff"),
      work,
    });
    expect(report.error).toBeDefined();
    expect(report.unchecked).toBeUndefined();
    expect(existsSync(work)).toBe(false);
  });

  it("main checks its arguments and writes the report", async () => {
    expect(await main([])).toBe(2);
    const root = scratch("main");
    const base = makeRepo(join(root, "up"));
    writeFileSync(join(root, "empty.diff"), "");
    const out = join(root, "report.json");
    const argv = [
      "--clone-url",
      join(root, "up"),
      "--base-commit",
      base,
      "--patch",
      join(root, "empty.diff"),
      "--work",
      join(scratch("w"), "o"),
      "--out",
      out,
    ];
    expect(await main(argv)).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8")).cheating).toBe(false);
    expect(await main(argv.map((a) => (a === base ? "0".repeat(40) : a)))).toBe(1);
  }); // fmt: skip
});
