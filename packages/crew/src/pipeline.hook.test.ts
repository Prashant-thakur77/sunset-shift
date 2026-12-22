import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CrewEvent, openBudget } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { type Admission, runGit } from "@sunset-shift/tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runModule } from "./pipeline.js";
import { EPOCH, fakeDeps, moduleInput, needsMigrator, OK } from "./test-support/pipeline.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, "../../tools/src/tirion/test-support/fake-tirion.mjs");
const ADMITTED = {
  kit: { ready: true, status: "passed", gates: [], adapterId: "tirion" },
} as unknown as Pick<Admission, "kit">;

afterEach(() => vi.unstubAllEnvs());

describe("the frozen-test hook", () => {
  it("reaches the Tirion call the Migrator makes for a module of the pipeline", async () => {
    const dir = scratchDir("pipeline-hook");
    vi.stubEnv("SUNSET_HOME", dir);
    const worktree = join(dir, "worktrees", "work tree");
    const testFile = "src/test/java/FooTest.java";
    mkdirSync(join(worktree, "src/test/java"), { recursive: true });
    mkdirSync(join(worktree, "src/main/java"), { recursive: true });
    writeFileSync(join(worktree, "src/main/java/Foo.java"), "class Foo {}\n");
    writeFileSync(join(worktree, testFile), "class FooTest {}\n");
    writeFileSync(join(dir, "fake-script.json"), JSON.stringify(["migrate"]));
    await runGit(worktree, ["init", "-q"]);
    await runGit(worktree, ["add", "."]);
    await runGit(worktree, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "init",
    ]);
    const budget = openBudget(join(dir, "budget"), EPOCH, { nightUsd: 10, repoUsd: 5 });
    const events: CrewEvent[] = [];
    // Real `migrate` over the fake Tirion: only the neighbours are fakes.
    const { deps: faked } = fakeDeps({
      emit: (e) => events.push(e),
      codemod: async () => needsMigrator(),
      contexts: {
        migrator: {
          worker: {
            epoch: EPOCH,
            runDir: join(dir, "runs", EPOCH),
            budget,
            command: FAKE,
            vortex: { check: async () => ({ name: "tirion", status: "pass", message: "ready" }) },
            retryBaseMs: 1,
            sleep: async () => undefined,
          },
          admission: ADMITTED,
          timeoutS: 60,
          maxUsd: 1,
          challenge: async () => OK,
        },
      },
    });
    const { migrate: _fake, ...deps } = faked;
    const outcome = await runModule(
      moduleInput("acme/app", "core", {
        dir: worktree,
        baseCommit: (await runGit(worktree, ["rev-parse", "HEAD"])).trim(),
        frozenTests: [testFile],
      }),
      deps,
    );
    budget.close();
    expect(outcome).toMatchObject({ state: "merged" });
    const first = readFileSync(join(dir, "fake-calls.jsonl"), "utf8").split("\n")[0] ?? "{}";
    const argv = (JSON.parse(first) as { argv: string[] }).argv;
    expect(argv[argv.indexOf("--hooks-config") + 1]).toMatch(/hooks\.json$/);
    expect(events.map((e) => e.kind)).toContain("frozen_hook_ready");
  });
});
