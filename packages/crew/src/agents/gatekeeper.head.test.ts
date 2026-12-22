import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CrewEvent, DEFAULT_GATES, plainLines, readEvents } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { abortableSleep, type GateResult, pollWithBackoff } from "@sunset-shift/tools";
import { afterEach, describe, expect, it } from "vitest";
import { testSagaContext } from "../../../tools/src/test-support/saga-context.js";
import { runModule } from "../pipeline.js";
import { fakeDeps, moduleInput, needsMigrator } from "../test-support/pipeline.js";
import {
  type GateFn,
  type GatekeeperDeps,
  type GatekeeperGithub,
  type GatekeeperInput,
  gatekeep,
  gitarGateFn,
  PUSHED_HEAD_NOT_SHOWN,
  sonarGateFn,
} from "./gatekeeper.js";

const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const item of open.splice(0)) item.close();
});

const input: GatekeeperInput = {
  repo: "fork/repo",
  module: "core",
  patchHash: "p1",
  branch: "sunset/core",
  base: "main",
  title: "Migrate core",
  body: "Migration of core.",
  patchSource: "codemod",
};

/**
 * A pull request whose head answers come from `heads`, one per read; the last one stays. `newer`
 * contains the pushed commit, any other head does not.
 */
function stubGithub(heads: string[], contains?: GatekeeperGithub["contains"]) {
  const reads: string[] = [];
  const github: GatekeeperGithub = {
    pushPatch: async () => ({ sha: "pushed" }),
    openPullRequest: async () => ({ number: 7, headSha: "old" }),
    comment: async () => ({ id: 1 }),
    markBody: async () => ({ changed: false }),
    lastEditedAt: async () => null,
    pullRequest: async () => {
      const head = (heads.length > 1 ? heads.shift() : heads[0]) ?? "";
      reads.push(head);
      return { headSha: head };
    },
    contains: contains ?? (async (head, commit) => head === "newer" && commit === "pushed"),
  };
  return { github, reads };
}

function world(github: GatekeeperGithub, over: Partial<GatekeeperDeps> = {}) {
  const dir = scratchDir("gatekeeper-head");
  const ctx = testSagaContext(dir);
  open.push(ctx);
  const tree = join(dir, "tree");
  writeFileSync(join(dir, "a.txt"), "new");
  const clock = { t: 0 };
  const asked: string[] = [];
  const gate: GateFn = async (_n, sha) => {
    asked.push(sha);
    return { status: "passed", detail: `ok for ${sha}` };
  };
  const deps: GatekeeperDeps = {
    ctx,
    github,
    gates: DEFAULT_GATES,
    worktree: {
      dir,
      baseCommit: "c0",
      git: async ({ args }) => ({
        exitCode: 0,
        stdout: args[0] === "diff" ? "M\0a.txt\0" : "",
        stderr: "",
      }),
    },
    sonar: gate,
    merge: async () => ({ state: "merged", mergeCommit: "m1" }),
    reattempt: async () => undefined,
    clock: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    ...over,
  };
  return { ctx, deps, asked, clock, tree };
}

const kinds = (dir: string): string[] => readEvents(dir).map((e) => e.kind);
const eventOf = (dir: string, kind: string): CrewEvent | undefined =>
  readEvents(dir).find((e) => e.kind === kind);

describe("gatekeep: the first round after a push", () => {
  it("asks again while GitHub answers with the old head, then checks the pushed commit", async () => {
    const { github, reads } = stubGithub(["old", "old", "pushed"]);
    const w = world(github);
    const report = await gatekeep(w.deps, input);
    expect(report.headSha).toBe("pushed");
    expect(w.asked).toEqual(["pushed"]);
    expect(reads.slice(0, 3)).toEqual(["old", "old", "pushed"]);
    expect(eventOf(w.ctx.runDir, "gatekeeper.head_waited")?.data).toEqual({
      sha: "pushed",
      headSha: "pushed",
      seconds: 10,
    });
    expect(eventOf(w.ctx.runDir, "gatekeeper.round")?.data).toEqual({
      round: 1,
      headSha: "pushed",
    });
  });

  it("checks a newer head that contains the pushed commit, without waiting", async () => {
    const { github } = stubGithub(["newer"]);
    const w = world(github);
    const report = await gatekeep(w.deps, input);
    expect(report.headSha).toBe("newer");
    expect(w.asked).toEqual(["newer"]);
    expect(kinds(w.ctx.runDir)).not.toContain("gatekeeper.head_old");
    expect(kinds(w.ctx.runDir)).not.toContain("gatekeeper.head_waited");
  });

  it("without `contains`, only the pushed commit itself is the head", async () => {
    const { github } = stubGithub(["newer", "pushed"]);
    const { contains: _none, ...plain } = github;
    const w = world(plain);
    const report = await gatekeep(w.deps, input);
    expect(report.headSha).toBe("pushed");
    expect(eventOf(w.ctx.runDir, "gatekeeper.head_waited")?.data?.seconds).toBe(5);
  });

  it("parks as a machine fault after two minutes and never asks the gates about the old head", async () => {
    const { github, reads } = stubGithub(["old"]);
    const w = world(github);
    const report = await gatekeep(w.deps, input);
    expect(report).toMatchObject({
      state: "parked",
      reason: PUSHED_HEAD_NOT_SHOWN,
      machineFault: true,
    });
    expect(w.asked).toEqual([]);
    expect(w.clock.t).toBe(120_000);
    expect(reads).toHaveLength(25);
    expect(eventOf(w.ctx.runDir, "gatekeeper.head_not_shown")?.data).toEqual({
      sha: "pushed",
      headSha: "old",
      seconds: 120,
    });
    expect(kinds(w.ctx.runDir)).toContain("gatekeeper.head_old");
    expect(kinds(w.ctx.runDir)).not.toContain("gatekeeper.round");
  });

  it("takes a failed compare as not shown yet and asks again", async () => {
    let calls = 0;
    const { github } = stubGithub(["other", "newer"], async (head) => {
      calls++;
      if (calls === 1) throw new Error("GitHub 404 on compare");
      return head === "newer";
    });
    const w = world(github);
    const report = await gatekeep(w.deps, input);
    expect(report.headSha).toBe("newer");
    expect(eventOf(w.ctx.runDir, "gatekeeper.head_compare_failed")?.data).toMatchObject({
      message: "GitHub 404 on compare",
    });
  });

  it("does not wait without a push", async () => {
    const { github } = stubGithub(["old"]);
    const w = world(github);
    const { worktree: _none, ...rest } = w.deps;
    const report = await gatekeep(rest, input);
    expect(report.headSha).toBe("old");
    expect(kinds(w.ctx.runDir)).not.toContain("gatekeeper.head_old");
  });
});

describe("gatekeep: a head that changes while the gates wait", () => {
  it("ends the round's wait and checks the new head in the next round", async () => {
    const { github } = stubGithub(["pushed", "h2"]);
    const signals: AbortSignal[] = [];
    const asked: string[] = [];
    const sonar: GateFn = (_n, sha, _emit, _nb, signal) => {
      asked.push(sha);
      if (signal !== undefined) signals.push(signal);
      if (sha === "h2") return Promise.resolve({ status: "passed", detail: "ok" });
      // The gate of the old head never answers on its own: only the abort ends it.
      return new Promise<GateResult>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    };
    const w = world(github, { sonar });
    const report = await gatekeep(w.deps, input);
    expect(report.headSha).toBe("h2");
    expect(asked).toEqual(["pushed", "h2"]);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(eventOf(w.ctx.runDir, "gatekeeper.head_changed")?.data).toEqual({
      round: 1,
      from: "pushed",
      headSha: "h2",
    });
    const rounds = readEvents(w.ctx.runDir)
      .filter((e) => e.kind === "gatekeeper.round")
      .map((e) => e.data?.headSha);
    expect(rounds).toEqual(["pushed", "h2"]);
  });

  it("keeps waiting when a look at the head fails", async () => {
    const { github } = stubGithub(["pushed"]);
    let looks = 0;
    const failing: GatekeeperGithub = {
      ...github,
      pullRequest: async (n) => {
        looks++;
        if (looks === 2) throw new Error("GitHub 502");
        return github.pullRequest(n);
      },
    };
    let release: (r: GateResult) => void = () => undefined;
    const sonar: GateFn = () =>
      new Promise<GateResult>((resolve) => {
        release = resolve;
      });
    const w = world(failing, {
      sonar,
      sleep: async (ms) => {
        w.clock.t += ms;
        // The gate answers after the second look at the head.
        if (looks >= 3) release({ status: "passed", detail: "ok" });
      },
    });
    const report = await gatekeep(w.deps, input);
    expect(report.headSha).toBe("pushed");
    expect(eventOf(w.ctx.runDir, "gatekeeper.head_watch_failed")?.data).toMatchObject({
      message: "GitHub 502",
    });
    expect(kinds(w.ctx.runDir)).not.toContain("gatekeeper.head_changed");
  });
});

describe("gate functions and polling stop on abort", () => {
  it("pollWithBackoff throws the abort and wakes from its pause", async () => {
    const stop = new AbortController();
    let steps = 0;
    const polling = pollWithBackoff(
      async () => {
        steps++;
        return { done: false };
      },
      { timeoutMs: 60_000, initialDelayMs: 50_000, signal: stop.signal },
    );
    stop.abort(new Error("head moved"));
    await expect(polling).rejects.toThrow("head moved");
    expect(steps).toBe(1);
  });

  it("abortableSleep ends on abort and when already aborted", async () => {
    const stop = new AbortController();
    const pause = abortableSleep(60_000, stop.signal);
    stop.abort();
    await expect(pause).resolves.toBeUndefined();
    await expect(abortableSleep(60_000, stop.signal)).resolves.toBeUndefined();
    await expect(abortableSleep(1)).resolves.toBeUndefined();
  });

  it("sonarGateFn and gitarGateFn hand the signal to their polling", async () => {
    const stop = new AbortController();
    stop.abort(new Error("moved"));
    const seen: Array<AbortSignal | undefined> = [];
    const sonar = sonarGateFn(
      {
        waitFor: async (_n, _sha, poll) => {
          seen.push(poll.signal);
          return { status: "passed", detail: "ok" };
        },
      },
      DEFAULT_GATES,
    );
    await sonar(1, "h", () => undefined, undefined, stop.signal);
    await sonar(1, "h", () => undefined);
    expect(seen).toEqual([stop.signal, undefined]);
    const gitar = gitarGateFn(
      {
        checkRuns: async () => [],
        issueComments: async () => [],
        reviewThreads: async () => ({ headSha: "h", threads: [] }),
      },
      DEFAULT_GATES,
    );
    await expect(gitar(1, "h", () => undefined, undefined, stop.signal)).rejects.toThrow("moved");
  });
});

describe("plain log of the head waits", () => {
  const at = { repo: "acme/shop", module: "core" };
  const ev = (kind: string, data?: CrewEvent["data"]): CrewEvent => ({
    ts: "2026-12-22T12:53:50.000Z",
    epoch: "2026-12-22",
    agent: "gatekeeper",
    kind,
    ...at,
    ...(data === undefined ? {} : { data }),
  });
  const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.split(": ").slice(1).join(": "));

  it("says how long GitHub took to show the pushed commit", () => {
    expect(text(ev("gatekeeper.head_waited", { seconds: 4 }))).toEqual([
      "GitHub showed the pushed commit on the pull request after 4 seconds; the checks run on it",
    ]);
    expect(text(ev("gatekeeper.head_waited"))).toEqual([
      "GitHub showed the pushed commit on the pull request after a wait; the checks run on it",
    ]);
  });

  it("says the other head events in plain words", () => {
    expect(text(ev("gatekeeper.head_old", { headSha: "88b9c906" }))).toEqual([
      "GitHub still shows 88b9c906 after the push, waiting for the pushed commit",
    ]);
    expect(text(ev("gatekeeper.head_old"))[0]).toContain("the old head");
    expect(text(ev("gatekeeper.head_not_shown", { seconds: 120 }))).toEqual([
      "GitHub did not show the pushed commit on the pull request within 120 seconds; the module is tried again later",
    ]);
    expect(text(ev("gatekeeper.head_not_shown"))[0]).toContain("pull request; the module");
    expect(text(ev("gatekeeper.head_changed", { headSha: "h2" }))[0]).toContain("changed to h2");
    expect(text(ev("gatekeeper.head_changed"))[0]).toContain("a new commit");
    expect(text(ev("gatekeeper.head_compare_failed", { message: "404" }))[0]).toContain(": 404");
    expect(text(ev("gatekeeper.head_compare_failed"))[0]).toContain("no reason recorded");
    expect(text(ev("gatekeeper.head_watch_failed", { message: "502" }))[0]).toContain(": 502");
    expect(text(ev("gatekeeper.head_watch_failed"))[0]).toContain("no reason recorded");
  });
});

describe("runModule: a pushed head GitHub does not show", () => {
  it("parks the module as a machine fault", async () => {
    const { deps } = fakeDeps({
      codemod: async () => needsMigrator(),
      gatekeep: async () => ({
        prNumber: 7,
        headSha: "old",
        checks: [],
        notRun: [],
        state: "parked",
        reason: PUSHED_HEAD_NOT_SHOWN,
        machineFault: true,
      }),
    });
    const outcome = await runModule(moduleInput("o/a", "m"), deps);
    expect(outcome).toMatchObject({
      state: "parked",
      reason: PUSHED_HEAD_NOT_SHOWN,
      machineFault: true,
      pullRequest: 7,
    });
    expect(outcome.awaiting).toBeUndefined();
  });
});
