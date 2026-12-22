/**
 * The wiring with its service calls replaced by fakes (`WiringOptions.impl`, `git`, `run`): what each
 * agent gets, which events a failure leaves, and that nothing reaches the network, Maven or Tirion.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CommandRunner,
  type CrewConfig,
  type CrewEvent,
  openEffectStores,
  parseNightly,
  parseRoster,
  readEvents,
  sunsetPath,
} from "@sunset-shift/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PlannedModule } from "./agents/dispatcher.js";
import type { GatekeeperDeps } from "./agents/gatekeeper.js";
import { realNight, realReports, type WiringImpl, type WiringOptions } from "./wiring.js";

let home: string;
const opened: Array<{ close(): void }> = [];

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = mkdtempSync(join(base, "wiring-impl "));
});
afterEach(() => {
  for (const o of opened.splice(0)) o.close();
  rmSync(home, { recursive: true, force: true });
});

const CONFIG: CrewConfig = {
  budget: { nightUsd: 10, repoUsd: 5 },
  roster: parseRoster(
    "repos:\n  - repo: o/a\n    packs: [java17]\n  - repo: o/b\n    packs: [junit5]\n    branch: develop\n",
  ),
  nightly: parseNightly(
    JSON.stringify({
      timezone: "UTC",
      start: "22:00",
      end: "05:00",
      maxModulesPerNight: 5,
      maxAttemptsPerModule: 3,
      maxEnvironmentRetries: 2,
      parallelModules: 2,
      minLineCoverage: 0.5,
    }),
  ),
};

const env = (extra: Record<string, string> = {}): Record<string, string> => ({
  SUNSET_HOME: home,
  MODEL_PROVIDER: "fake",
  MODEL_API_KEY: "model-key-aaaaaaaaaaaa",
  SONAR_TOKEN: "sonar-token-bbbbbbbbbbbb",
  SONAR_ORG: "org",
  GITHUB_TOKEN: "github-token-cccccccccccc",
  TARGET_ORG: "target",
  JAVA8_HOME: "/jdk8",
  JAVA17_HOME: "/jdk17",
  JAVA21_HOME: "/jdk21",
  NIGHT_BUDGET_USD: "10",
  REPO_BUDGET_USD: "5",
  ...extra,
});

const noNetwork = (() => {
  throw new Error("no network in a test");
}) as unknown as typeof fetch;

const EPOCH = "2026-09-22";
const runDir = () => join(home, "runs", EPOCH);
const kinds = (): string[] => readEvents(runDir()).map((e: CrewEvent) => e.kind);

/** Never called: a fake that fails the test when a path reaches a real service. */
const forbidden = (name: string) => async () => {
  throw new Error(`${name} must not run in this test`);
};

const gitStub = (async () => ({ stdout: "", stderr: "" })) as never;

/** The Scout's worktree, faked: the clone's own path at the commit asked for. */
const fakeTree = (async (clone: string, spec: { baseCommit: string }) => ({
  path: clone,
  baseCommit: spec.baseCommit,
})) as never;

function options(
  impl: Partial<WiringImpl> = {},
  extra: Partial<WiringOptions> = {},
): WiringOptions {
  return {
    epoch: EPOCH,
    runsDir: join(home, "runs"),
    fetch: noNetwork,
    git: gitStub,
    impl,
    ...extra,
  };
}

describe("realReports", () => {
  it("scouts each repository of the roster after a fresh clone, and leaves out one that fails", async () => {
    const cloned: string[] = [];
    const reports = await realReports(
      env(),
      CONFIG,
      options({
        resolveCommit: (async () => "a".repeat(40)) as never,
        prepareWorktree: fakeTree,
        ensureClone: (async (
          spec: { name: string; refresh?: boolean },
          o: { emit: (e: never) => void },
        ) => {
          cloned.push(`${spec.name}:${String(spec.refresh)}`);
          o.emit({ kind: "clone_done", data: {} } as never);
          if (spec.name === "o__b") throw new Error("clone failed\nsecond line");
          return join(home, spec.name);
        }) as never,
        scout: (async (target: { name: string; path: string; sonar: { projectKey: string } }) => ({
          name: target.name,
          path: target.path,
          key: target.sonar.projectKey,
        })) as never,
      }),
    );
    expect(cloned).toEqual(["o__a:true", "o__b:true"]);
    expect(Object.keys(reports)).toEqual(["o/a"]);
    expect(reports["o/a"]).toMatchObject({ key: "org_o_a" });
    const events = readEvents(runDir());
    expect(events.map((e) => e.kind)).toEqual([
      "clone_done",
      "scout.base_resolved",
      "clone_done",
      "scout.failed",
    ]);
    expect(events[1]).toMatchObject({ repo: "o/a", data: { branch: "main", sha: "a".repeat(40) } });
    expect(events[3]).toMatchObject({ repo: "o/b", data: { message: "clone failed" } });
  });

  it("scouts only the repositories asked for", async () => {
    const reports = await realReports(
      env(),
      CONFIG,
      options({
        ensureClone: (async () => join(home, "clone")) as never,
        resolveCommit: (async () => "b".repeat(40)) as never,
        prepareWorktree: fakeTree,
        scout: (async (t: { name: string }) => ({ name: t.name })) as never,
      }),
      ["o/b"],
    );
    expect(Object.keys(reports)).toEqual(["o/b"]);
  });
});

describe("realNight with fakes", () => {
  const planned = (repo: string, module: string, extra: Partial<PlannedModule> = {}) =>
    ({ repo, module, path: ".", dependsOn: [], packs: [], ...extra }) as PlannedModule;

  function setup(impl: Partial<WiringImpl> = {}, extra: Partial<WiringOptions> = {}, e = env()) {
    const tree = join(home, "tree");
    mkdirSync(join(tree, "src", "test", "java"), { recursive: true });
    writeFileSync(join(tree, "src", "test", "java", "ATest.java"), "class ATest {}");
    const night = realNight(
      e,
      CONFIG,
      options(
        {
          ensureClone: (async () => join(home, "clone")) as never,
          resolveCommit: (async () => "base1") as never,
          prepareWorktree: (async (_clone: string, spec: { baseCommit: string }) => ({
            path: tree,
            baseCommit: spec.baseCommit,
          })) as never,
          ...impl,
        },
        extra,
      ),
    );
    opened.push({ close: () => night.budget.close() });
    return { night, tree };
  }

  it("builds the module input from the clone, the base commit and the worktree", async () => {
    const { night, tree } = setup();
    const input = await night.deps.moduleInput(planned("o/a", "core", { packs: ["java17"] }));
    expect(input).toMatchObject({
      repo: "o/a",
      module: "core",
      repoPath: join(home, "clone"),
      baseCommit: "base1",
      dir: tree,
      base: "main",
      branch: "sunset/core",
      moduleType: "jar",
      frozenTests: ["src/test/java/ATest.java"],
    });
    expect(input.pack.name).toBe("java17");
    expect(kinds()).toEqual([]);
    const carried = { repo: "o/b", module: "web" } as never;
    const second = await night.deps.moduleInput(planned("o/b", "web", { carried }));
    expect(second).toMatchObject({ base: "develop", carried });
    expect(second.pack.name).toBe("junit5");
  });

  it("tells the worktree when the module starts from the first step, and a carried approval", async () => {
    const specs: Array<Record<string, unknown>> = [];
    const { night, tree } = setup({
      prepareWorktree: (async (_clone: string, spec: { baseCommit: string }) => {
        specs.push(spec);
        return { path: tree, baseCommit: spec.baseCommit };
      }) as never,
    });
    const m = planned("o/a", "core", { packs: ["java17"] });
    await night.deps.moduleInput(m, { fromStart: true });
    await night.deps.moduleInput(m, { fromStart: false });
    const approval = { repo: "o/a", module: "core", awaiting: "approval" } as never;
    await night.deps.moduleInput(planned("o/a", "core", { packs: ["java17"], carried: approval }));
    expect(specs[0]).toMatchObject({ fromStart: true, baseCommit: "base1" });
    expect(specs[1]).not.toHaveProperty("fromStart");
    expect(specs[2]).toMatchObject({ carriedOver: "its approval was awaited or decided" });
  });

  it("wires the reset of a worktree to its base commit, which refuses a path it cannot vouch for", async () => {
    const { night } = setup();
    const input = await night.deps.moduleInput(planned("o/a", "core", { packs: ["java17"] }));
    const reset = night.deps.resetWorktree;
    expect(reset).toBeDefined();
    await expect(
      reset?.({ ...input, dir: `${input.dir}-missing` }, () => undefined),
    ).rejects.toThrow();
  });

  it("refuses a module without a pack or with a malformed repository name", async () => {
    const { night } = setup();
    await expect(night.deps.moduleInput(planned("nobody", "m"))).rejects.toThrow("owner/name");
    await expect(night.deps.moduleInput(planned("x/y", "m"))).rejects.toThrow("no pack for x/y");
  });

  it("reads the state of a test pull request through the GitHub client", async () => {
    const urls: string[] = [];
    const pulls: Record<string, unknown> = {
      "/repos/o/a/pulls/1": { merged: false, state: "open" },
      "/repos/o/a/pulls/2": { merged: true, merge_commit_sha: "m2", state: "closed" },
      "/repos/o/a/pulls/3": { merged: false, state: "closed" },
    };
    // A fake GitHub API: answers the pull requests above and nothing else, with no network.
    const fakeGithub = (async (url: string) => {
      urls.push(url);
      const body = pulls[new URL(url).pathname];
      return {
        ok: body !== undefined,
        status: body === undefined ? 404 : 200,
        json: async () => body,
      };
    }) as unknown as typeof fetch;
    const { night } = setup({}, { fetch: fakeGithub });
    const look = night.deps.testPullRequestState;
    expect(look).toBeDefined();
    expect(await look?.("o/a", "1")).toBe("open");
    expect(await look?.("o/a", "2")).toBe("merged");
    expect(await look?.("o/a", "3")).toBe("closed");
    expect(urls.map((u) => new URL(u).pathname)).toEqual([
      "/repos/o/a/pulls/1",
      "/repos/o/a/pulls/2",
      "/repos/o/a/pulls/3",
    ]);
    await expect(look?.("o/a", "4")).rejects.toThrow("HTTP 404");
  });

  it("uses the module types the Scout found", async () => {
    const { night } = setup({}, { moduleTypes: new Map([["o/a/core", "war"]]) });
    const input = await night.deps.moduleInput(planned("o/a", "core", { packs: ["java17"] }));
    expect(input.moduleType).toBe("war");
  });

  it("gives the Characterizer a test-keeper wired to Tirion, GitHub and the effect stores", async () => {
    let ctx: Record<string, unknown> | undefined;
    const admitted: string[] = [];
    const tasks: string[] = [];
    const { night } = setup(
      {
        characterize: (async (_r: unknown, _m: unknown, c: Record<string, unknown>) => {
          ctx = c;
          return { state: "skipped", reason: "fake" };
        }) as never,
        runAdmitTrial: (async () => {
          admitted.push("trial");
          return {
            admission: { kit: { ready: true, status: "passed", gates: [], adapterId: "t" } },
          };
        }) as never,
        runTirion: (async (worker: { command?: string }, task: { prompt: string }) => {
          tasks.push(`${worker.command}:${task.prompt}`);
          return { kind: "patched" };
        }) as never,
      },
      {},
      env({ TIRION_BIN: "/bin/tirion-fake" }),
    );
    const durable = { ledger: "L", claims: "C", journal: "J" } as never;
    const pipeline = night.deps.pipeline(durable);
    await night.deps.moduleInput(planned("o/a", "core", { packs: ["java17"] }));
    await pipeline.characterize?.(
      { name: "o/a", path: "/clone", baseCommit: "b" },
      { id: "core", path: "." },
    );
    const keeper = ctx?.testKeeper as {
      clone: string;
      effects: Record<string, unknown>;
      timeoutS: number;
      maxUsd: number;
      run: (task: { prompt: string }) => Promise<unknown>;
      gateway: { find: unknown; open: unknown; status: unknown };
    };
    expect(ctx).toMatchObject({ targetClassVersion: 61, minLineCoverage: 0.5, javaHome: "/jdk8" });
    expect(keeper.clone).toBe("/clone");
    expect(keeper.effects).toMatchObject({
      epoch: EPOCH,
      agent: "characterizer",
      ledger: "L",
      claims: "C",
    });
    expect(keeper.timeoutS).toBe(1800);
    expect(keeper.maxUsd).toBeCloseTo(5 / 6);
    expect(Object.keys(keeper.gateway).sort()).toEqual(["find", "open", "status"]);
    // Tirion is admitted once, before its first run.
    await keeper.run({ prompt: "one" });
    await keeper.run({ prompt: "two" });
    expect(admitted).toEqual(["trial"]);
    expect(tasks).toEqual(["/bin/tirion-fake:one", "/bin/tirion-fake:two"]);
    expect(kinds()).toContain("tirion_admission_started");
  });

  it("does not keep a failed admission for the night: the next run asks again", async () => {
    let trials = 0;
    let ctx: Record<string, unknown> | undefined;
    const { night } = setup(
      {
        characterize: (async (_r: unknown, _m: unknown, c: Record<string, unknown>) => {
          ctx = c;
          return { state: "skipped", reason: "fake" };
        }) as never,
        runAdmitTrial: (async () => {
          trials++;
          if (trials === 1) throw new Error("could not reach the provider");
          return {
            admission: { kit: { ready: true, status: "passed", gates: [], adapterId: "t" } },
          };
        }) as never,
        runTirion: (async () => ({ kind: "patched" })) as never,
      },
      {},
      env({ TIRION_BIN: "/bin/tirion-fake" }),
    );
    const durable = { ledger: "L", claims: "C", journal: "J" } as never;
    const pipeline = night.deps.pipeline(durable);
    await night.deps.moduleInput(planned("o/a", "core", { packs: ["java17"] }));
    await pipeline.characterize?.(
      { name: "o/a", path: "/clone", baseCommit: "b" },
      { id: "core", path: "." },
    );
    const keeper = ctx?.testKeeper as { run: (task: { prompt: string }) => Promise<unknown> };
    await expect(keeper.run({ prompt: "one" })).rejects.toThrow(/could not reach/);
    expect(kinds()).toContain("tirion_admission_failed");
    await expect(keeper.run({ prompt: "two" })).resolves.toMatchObject({ kind: "patched" });
    await keeper.run({ prompt: "three" });
    expect(trials).toBe(2);
  });

  it("characterizes a module that was never prepared with the default class version", async () => {
    let ctx: Record<string, unknown> | undefined;
    const { night } = setup({
      characterize: (async (_r: unknown, _m: unknown, c: Record<string, unknown>) => {
        ctx = c;
        return { state: "skipped", reason: "fake" };
      }) as never,
    });
    const durable = {} as never;
    await night.deps
      .pipeline(durable)
      .characterize?.(
        { name: "o/a", path: "/clone", baseCommit: "b" },
        { id: "unknown", path: "." },
      );
    expect(ctx?.targetClassVersion).toBe(61);
  });

  it("gives the Migrator the admission, lessons and the limits of the night", async () => {
    let ctx: Record<string, unknown> | undefined;
    const { night } = setup(
      {
        migrate: (async (_i: unknown, c: Record<string, unknown>) => {
          ctx = c;
          return { state: "parked" };
        }) as never,
        runAdmitTrial: (async () => ({
          admission: { kit: { ready: true, status: "passed", gates: [], adapterId: "t" } },
        })) as never,
      },
      {},
      env({ TIRION_CONFIG_SET: "cheap" }),
    );
    await night.deps.pipeline({} as never).migrate?.({ repo: "o/a", module: "core" } as never);
    expect(ctx).toMatchObject({
      epoch: EPOCH,
      maxAttemptsPerModule: 3,
      maxEnvironmentRetries: 2,
      timeoutS: 1800,
      configSet: "cheap",
      // The Migrator's cap comes from the budget left; the fixed value is its floor.
      shareBudget: true,
    });
    expect(typeof ctx?.maxUsd).toBe("number");
    expect(typeof ctx?.lessons).toBe("function");
  });

  it("gives the codemod and the Migrator the old packaging, except for a test-migration pack", async () => {
    const seen: Record<string, unknown>[] = [];
    const { night } = setup({
      migrate: (async (_i: unknown, c: Record<string, unknown>) => {
        seen.push(c);
        return { state: "parked" };
      }) as never,
      runAdmitTrial: (async () => ({
        admission: { kit: { ready: true, status: "passed", gates: [], adapterId: "t" } },
      })) as never,
    });
    await night.deps.moduleInput(planned("o/a", "core", { packs: ["java17"] }));
    await night.deps.moduleInput(planned("o/b", "web"));
    const pipeline = night.deps.pipeline({} as never);
    await pipeline.migrate?.({ repo: "o/a", module: "core" } as never);
    await pipeline.migrate?.({ repo: "o/b", module: "web" } as never);
    const options = (seen[0]?.challengeOptions ?? {}) as { packageBefore?: unknown };
    expect(typeof options.packageBefore).toBe("function");
    expect(seen[1]?.challengeOptions).toBeUndefined();
    const codemodCtx = pipeline.contexts?.codemod;
    expect(typeof codemodCtx?.packageBefore).toBe("function");
    await expect(codemodCtx?.packageBefore?.({ repo: "x/y", module: "m" })).rejects.toThrow(
      "module x/y/m has no input",
    );
  });

  it("parks a module and names the admission when Tirion is not admitted", async () => {
    const { night } = setup({
      migrate: forbidden("migrate") as never,
      runAdmitTrial: (async () => ({
        admission: {
          kit: { ready: false, status: "failed", gates: [], adapterId: "t" },
        },
      })) as never,
    });
    await expect(
      night.deps.pipeline({} as never).migrate?.({ repo: "o/a", module: "core" } as never),
    ).rejects.toThrow("not admitted");
  });

  async function gatekeeperDeps(pack: string, repo = "o/a") {
    let deps: GatekeeperDeps | undefined;
    let input: unknown;
    const calls: string[] = [];
    const run: CommandRunner = async (_program, args) => {
      calls.push(args.join(" "));
      return {
        exitCode: 0,
        stdout: JSON.stringify({ head: { sha: "h1" }, state: "open" }),
        stderr: "",
        timedOut: false,
      } as never;
    };
    const saga: unknown[] = [];
    const { night } = setup(
      {
        gatekeep: (async (d: GatekeeperDeps, i: unknown) => {
          deps = d;
          input = i;
          return { state: "parked", reason: "fake" };
        }) as never,
        runMergeSaga: (async (_ctx: unknown, params: unknown, remote: unknown) => {
          saga.push(params);
          await (remote as { getPullRequest(n: number): Promise<unknown> }).getPullRequest(7);
          return { state: "merged", mergeCommit: "m1" };
        }) as never,
      },
      {
        run,
        gh: "/bin/gh-fake",
        releaseGate: (async (_ctx: unknown, i: { sessionId: string }) => ({
          stage: "consolidated",
          consolidated: true,
          sessionId: i.sessionId,
        })) as never,
      },
    );
    const stores = openEffectStores(join(home, "durable"));
    opened.push(stores);
    const durable = { ...stores, journal: "J" } as never;
    await night.deps.moduleInput(planned(repo, "core", { packs: [pack] }));
    const report = await night.deps.pipeline(durable).gatekeep?.({
      repo,
      module: "core",
      patchSource: "worker",
    } as never);
    return { deps: deps as GatekeeperDeps, input, report, calls, saga };
  }

  it("wires the Gatekeeper: release gate, default Challenger, merge saga and reattempt", async () => {
    const { deps, report, calls, saga } = await gatekeeperDeps("java17");
    expect(report).toMatchObject({ state: "parked" });
    expect(typeof deps.sonar).toBe("function");
    expect(typeof deps.gitar).toBe("function");
    expect(typeof deps.challenge).toBe("function");
    expect(typeof deps.pushTemplates).toBe("function");
    await expect(deps.pushTemplates?.()).rejects.toThrow("no network");
    expect(await deps.releaseGate?.("h1", "session-1")).toEqual({
      consolidated: true,
      stage: "consolidated",
    });
    await deps.reattempt("core", [{ reason: "gitar_blocking", evidence: "x" }]);
    expect(await deps.merge({ prNumber: 7, headSha: "h1", patchHash: "p" })).toEqual({
      state: "merged",
      mergeCommit: "m1",
    });
    expect(saga[0]).toMatchObject({ repo: "o/a", module: "core", prNumber: 7, baseBranch: "main" });
    expect(calls).toEqual(["api repos/o/a/pulls/7"]);
    expect(kinds()).toContain("reattempt_recorded");
    expect(kinds()).toContain("release_gate_finished");
  });

  it("ends the SonarQube wait with scan_failed when the job `scan` failed on the head commit", async () => {
    const head = "f".repeat(40);
    const urls: string[] = [];
    const answer = (body: unknown, text = "") => ({
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => text,
    });
    const fakeFetch = (async (url: string) => {
      urls.push(url);
      if (url.includes("/check-runs"))
        return answer({
          check_runs: [
            {
              id: 91,
              name: "scan",
              head_sha: head,
              status: "completed",
              conclusion: "failure",
              started_at: "2026-12-17T05:00:00Z",
              html_url: "https://github.test/o/a/actions/runs/1/job/91",
            },
          ],
        });
      if (url.includes("/actions/jobs/91/logs"))
        return answer({}, "[ERROR] Unsupported class file major version 61");
      // SonarQube has analysed no pull request yet.
      return answer({ pullRequests: [] });
    }) as unknown as typeof fetch;
    let deps: GatekeeperDeps | undefined;
    const { night } = setup(
      {
        gatekeep: (async (d: GatekeeperDeps) => {
          deps = d;
          return { state: "parked", reason: "fake" };
        }) as never,
      },
      { fetch: fakeFetch },
    );
    await night.deps.pipeline({} as never).gatekeep?.({ repo: "o/a", module: "core" } as never);
    const events: string[] = [];
    const sonar = deps?.sonar;
    if (sonar === undefined) throw new Error("the Gatekeeper got no SonarQube gate");
    const result = await sonar(1, head, (kind) => {
      events.push(kind);
    });
    expect(result).toMatchObject({
      status: "failed",
      reason: "scan_failed",
      findings: [expect.stringContaining("Unsupported class file major version 61")],
    });
    expect(events).toContain("sonar.scan_failed");
    expect(events).not.toContain("sonar.scan_job_unknown");
    expect(urls.some((u) => u.endsWith(`/repos/o/a/commits/${head}/check-runs?per_page=100`))).toBe(
      true,
    );
  });

  it("wires the test-migration Challenger for the junit5 pack", async () => {
    const { deps, saga } = await gatekeeperDeps("junit5", "o/b");
    await deps.merge({ prNumber: 1, headSha: "h", patchHash: "p" });
    expect(saga[0]).toMatchObject({ baseBranch: "develop" });
    // No manifest is stored: the step fails before any build, after choosing the test-migration mode.
    await expect(deps.challenge?.("h1")).rejects.toThrow();
  });

  it("builds a Gatekeeper without Challenger or release gate for a module never prepared", async () => {
    let deps: GatekeeperDeps | undefined;
    const { night } = setup({
      gatekeep: (async (d: GatekeeperDeps) => {
        deps = d;
        return { state: "parked", reason: "fake" };
      }) as never,
      runMergeSaga: (async (_c: unknown, params: unknown) => params) as never,
    });
    await night.deps.pipeline({} as never).gatekeep?.({ repo: "o/a", module: "ghost" } as never);
    expect(deps?.challenge).toBeUndefined();
    expect(deps?.releaseGate).toBeUndefined();
    expect(await deps?.merge({ prNumber: 1, headSha: "h", patchHash: "p" })).toMatchObject({
      baseBranch: "main",
    });
  });

  it("runs the Clerk for the night, with email only when SMTP is set", async () => {
    const contexts: Array<Record<string, unknown>> = [];
    const impl = {
      runClerk: (async (c: Record<string, unknown>) => {
        contexts.push(c);
        return { ok: true };
      }) as never,
    };
    const plain = setup(impl);
    expect(await plain.night.deps.clerk(EPOCH)).toEqual({ ok: true });
    expect(contexts[0]).toMatchObject({ epoch: EPOCH, capUsd: 10 });
    expect(contexts[0]?.email).toBeUndefined();
    plain.night.budget.close();
    opened.pop();
    const withMail = setup(
      impl,
      {},
      env({
        SMTP_HOST: "smtp.example.test",
        SMTP_PORT: "587",
        SMTP_FROM: "a@example.test",
        SMTP_TO: "b@example.test",
      }),
    );
    await withMail.night.deps.clerk(EPOCH);
    expect(contexts[1]?.email).toMatchObject({ crew: { epoch: EPOCH, agent: "clerk" } });
  });
});
