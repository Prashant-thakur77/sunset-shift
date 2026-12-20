import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CrewEvent, listApprovals, resolveApproval } from "@sunset-shift/core";
import { scratchDir } from "@sunset-shift/core/test-support";
import { GitError, type GitRunner } from "@sunset-shift/tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carryOverFile, loadCarryOver, plan } from "./agents/dispatcher.js";
import { runNight } from "./night.js";
import {
  type CrewLimits,
  globMatches,
  isExcluded,
  MAX_OVERRIDES_BYTES,
  noOverrides,
  OverridesError,
  overrideEvents,
  parseOverrides,
  readOverridesText,
  resolveOverrides,
} from "./overrides.js";
import { runModule, storeApprovals } from "./pipeline.js";
import { EPOCH, nightFixture, OK_BUDGET } from "./test-support/night.js";
import { fakeDeps, fakeReport, moduleInput } from "./test-support/pipeline.js";

const CREW: CrewLimits = { attempts: 3, budgetUsd: 5, parallel: 2, packs: ["java17", "junit5"] };

function problem(text: string): OverridesError {
  try {
    parseOverrides(text);
  } catch (error) {
    if (error instanceof OverridesError) return error;
    throw error;
  }
  throw new Error("expected the file to be refused");
}

describe("parseOverrides: keys", () => {
  it("reads an empty file and a file of comments as no overrides", () => {
    expect(parseOverrides("")).toMatchObject({ exclude: [], limits: {}, approve: "risky" });
    expect(parseOverrides("# nothing\n")).toMatchObject({ exclude: [], approve: "risky" });
  });

  it("reads a valid value of every key", () => {
    const parsed = parseOverrides(
      "exclude: [a, 'legacy-*']\nlimits: { attempts: 2, budgetUsd: 0.5, parallel: 1 }\napprove: everything\npacks: [java17]\n",
    );
    expect(parsed).toMatchObject({
      exclude: ["a", "legacy-*"],
      limits: { attempts: 2, budgetUsd: 0.5, parallel: 1 },
      approve: "everything",
      packs: ["java17"],
    });
    expect(parseOverrides("approve: risky\n").approve).toBe("risky");
  });

  it.each([
    ["exclude", "exclude: a\n", "exclude", 1],
    ["exclude", "exclude: [1]\n", "exclude[0]", 1],
    ["exclude", "exclude:\n  - ok\n  - 'a b'\n", "exclude[1]", 3],
    [
      "exclude",
      `exclude: [${Array.from({ length: 201 }, (_, i) => `m${i}`).join(",")}]\n`,
      "exclude",
      1,
    ],
    ["limits", "limits: 3\n", "limits", 1],
    ["attempts", "limits:\n  attempts: two\n", "limits.attempts", 2],
    ["attempts", "limits:\n  attempts: 1.5\n", "limits.attempts", 2],
    ["attempts", "limits:\n  attempts: 0\n", "limits.attempts", 2],
    ["parallel", "limits:\n  parallel: -1\n", "limits.parallel", 2],
    ["parallel", "limits:\n  parallel: yes\n", "limits.parallel", 2],
    ["budgetUsd", "limits:\n  budgetUsd: free\n", "limits.budgetUsd", 2],
    ["budgetUsd", "limits:\n  budgetUsd: 0\n", "limits.budgetUsd", 2],
    ["approve", "approve: sometimes\n", "approve", 1],
    ["approve", "approve: true\n", "approve", 1],
    ["packs", "packs: java17\n", "packs", 1],
    ["packs", "packs: []\n", "packs", 1],
    ["packs", "packs: [java99]\n", "packs[0]", 1],
    ["packs", "packs: [3]\n", "packs[0]", 1],
  ])("refuses a wrong %s with its key and line", (_name, text, key, line) => {
    const error = problem(text);
    expect(error.key).toBe(key);
    expect(error.line).toBe(line);
    expect(error.message).toBe(`overrides: ${key} at line ${line}: ${error.allowed}`);
    expect(error.allowed.length).toBeGreaterThan(5);
  });

  it("refuses a file that is not a mapping, and syntax errors, and duplicate keys", () => {
    expect(problem("- a\n- b\n")).toMatchObject({ key: "(root)" });
    expect(problem("exclude: [a\n").key).toBe("(file)");
    expect(problem("approve: risky\napprove: everything\n")).toMatchObject({
      key: "(file)",
      line: 2,
    });
  });

  it("refuses an unknown key and a key that would switch a check off, with the line", () => {
    const unknown = problem("approve: risky\nfoo: 1\n");
    expect(unknown).toMatchObject({ key: "foo", line: 2 });
    expect(unknown.allowed).toContain("allowed keys: exclude, limits, approve, packs");
    for (const text of [
      "skipChecks: [sonar]\n",
      "gates: {}\n",
      "sonar: false\n",
      "checks: []\n",
      "release_gate: false\n",
    ]) {
      const error = problem(`exclude: []\n${text}`);
      expect(error.line).toBe(2);
      expect(error.allowed).toContain("cannot switch off a check");
    }
    expect(problem("limits:\n  gates: 1\n")).toMatchObject({ key: "limits.gates", line: 2 });
  });
});

describe("parseOverrides: refused documents", () => {
  it("refuses aliases and anchors", () => {
    expect(problem("exclude: &list [a]\npacks: *list\n").allowed).toContain("anchors");
    expect(problem("a: &x 1\nexclude: *x\n").key).toBe("(file)");
  });

  it("refuses an alias whose anchor is not declared, naming aliases and the line", () => {
    const error = problem("limits: {}\nexclude: *x\n");
    expect(error.key).toBe("(file)");
    expect(error.line).toBe(2);
    expect(error.allowed).toContain("aliases are not allowed");
  });

  it("refuses an alias even when the anchor is declared elsewhere", () => {
    const error = problem("limits: &l { attempts: 1 }\nother: *l\n");
    expect(error.key).toBe("(file)");
  });

  it("refuses a file over 16 KiB, before parsing it", () => {
    const big = `exclude: [a]\n# ${"x".repeat(17 * 1024)}\n`;
    expect(Buffer.byteLength(big)).toBeGreaterThan(17 * 1024);
    const error = problem(big);
    expect(error.key).toBe("(file)");
    expect(error.allowed).toContain("larger than 16384 bytes");
    expect(() => parseOverrides(`# ${"x".repeat(MAX_OVERRIDES_BYTES - 100)}\n`)).not.toThrow();
  });

  it("refuses custom and explicit tags", () => {
    expect(problem("approve: !custom everything\n").allowed).toContain("tags");
    expect(problem("exclude: !!set {a}\n").allowed).toContain("tags");
    expect(problem("approve: !!str everything\n").line).toBe(1);
  });
});

describe("resolveOverrides", () => {
  it("gives the crew's own values for no file and for an empty one", () => {
    expect(resolveOverrides(undefined, CREW)).toEqual({ ok: true, overrides: noOverrides(CREW) });
    expect(noOverrides(CREW)).toMatchObject({
      attempts: 3,
      budgetUsd: 5,
      parallel: 2,
      approveEverything: false,
      packs: ["java17", "junit5"],
    });
    expect(resolveOverrides("", CREW)).toMatchObject({ ok: true });
  });

  it("takes a lower limit as asked", () => {
    const r = resolveOverrides("limits: { attempts: 1, budgetUsd: 0.5, parallel: 1 }\n", CREW);
    expect(r).toMatchObject({ ok: true, overrides: { attempts: 1, budgetUsd: 0.5, parallel: 1 } });
    if (r.ok) expect(r.overrides.lowered).toEqual([]);
  });

  it("lowers a limit above the crew's, never raises it, and names each in an event", () => {
    const r = resolveOverrides("limits: { attempts: 9, budgetUsd: 50, parallel: 8 }\n", CREW);
    if (!r.ok) throw new Error("expected ok");
    expect(r.overrides).toMatchObject({ attempts: 3, budgetUsd: 5, parallel: 2 });
    expect(r.overrides.lowered).toEqual([
      { key: "limits.attempts", asked: 9, used: 3 },
      { key: "limits.budgetUsd", asked: 50, used: 5 },
      { key: "limits.parallel", asked: 8, used: 2 },
    ]);
    const events = overrideEvents(r, { ts: "t", epoch: EPOCH, repo: "o/a" });
    expect(events.map((e) => e.kind)).toEqual(Array(3).fill("overrides.lowered"));
    expect(events[0]?.data).toEqual({ key: "limits.attempts", asked: 9, used: 3 });
  });

  it("narrows the packs, and refuses a pack the roster did not give", () => {
    const narrowed = resolveOverrides("packs: [junit5, junit5]\n", CREW);
    expect(narrowed).toMatchObject({ ok: true, overrides: { packs: ["junit5"] } });
    const wider = resolveOverrides("approve: risky\npacks: [java21]\n", CREW);
    expect(wider).toMatchObject({ ok: false, key: "packs", line: 2 });
    if (!wider.ok) {
      expect(wider.reason).toBe(
        "overrides: packs at line 2: only packs of the roster (java17, junit5), not java21",
      );
    }
  });

  it("reports an invalid file as a reason with key and line, and an event", () => {
    const r = resolveOverrides("a: 1\n", CREW);
    expect(r).toMatchObject({ ok: false, key: "a", line: 1 });
    const [event] = overrideEvents(r, { ts: "t", epoch: EPOCH, repo: "o/a" });
    expect(event).toMatchObject({ kind: "overrides.invalid", data: { key: "a", line: 1 } });
    expect(
      overrideEvents({ ok: true, overrides: noOverrides(CREW) }, { ts: "t", epoch: EPOCH }),
    ).toEqual([]);
  });

  it("sets approve everything", () => {
    expect(resolveOverrides("approve: everything\n", CREW)).toMatchObject({
      overrides: { approveEverything: true },
    });
  });
});

describe("exclude patterns", () => {
  it("matches names and simple * globs", () => {
    expect(globMatches("legacy-*", "legacy-reports")).toBe(true);
    expect(globMatches("legacy-*", "legacy-")).toBe(true);
    expect(globMatches("*-api", "shop-api")).toBe(true);
    expect(globMatches("a*b*c", "aXXbYYc")).toBe(true);
    expect(globMatches("a*b*c", "aXXbYY")).toBe(false);
    expect(globMatches("core", "core")).toBe(true);
    expect(globMatches("core", "core2")).toBe(false);
    expect(globMatches("*", "anything")).toBe(true);
    expect(globMatches("a**", "a")).toBe(true);
  });

  it("matches a module by id or by path", () => {
    expect(isExcluded(["libs/*"], "com.acme:x", "libs/x")).toBe(true);
    expect(isExcluded(["com.acme:*"], "com.acme:x", "libs/x")).toBe(true);
    expect(isExcluded(["other"], "com.acme:x", "libs/x")).toBe(false);
    expect(isExcluded([], "a", "a")).toBe(false);
  });
});

describe("readOverridesText", () => {
  const COMMIT = "a".repeat(40);

  it("runs git show with an argument array in the checkout", async () => {
    const calls: { args: readonly string[]; cwd?: string }[] = [];
    const git: GitRunner = async (call) => {
      calls.push({ args: call.args, ...(call.cwd === undefined ? {} : { cwd: call.cwd }) });
      return { stdout: "approve: everything\n", stderr: "" };
    };
    expect(await readOverridesText(git, "/clone", COMMIT)).toBe("approve: everything\n");
    expect(calls).toEqual([{ args: ["show", `${COMMIT}:.sunset.yml`], cwd: "/clone" }]);
  });

  it("treats a missing file as no overrides, and any other failure as an error", async () => {
    const missing: GitRunner = async () => {
      throw new GitError("git show failed: fatal: path '.sunset.yml' does not exist in 'abc'", 128);
    };
    expect(await readOverridesText(missing, "/clone", COMMIT)).toBeUndefined();
    const broken: GitRunner = async () => {
      throw new GitError("git show failed: fatal: bad object", 128);
    };
    await expect(readOverridesText(broken, "/clone", COMMIT)).rejects.toThrow("bad object");
    const other: GitRunner = async () => {
      throw new Error("boom");
    };
    await expect(readOverridesText(other, "/clone", COMMIT)).rejects.toThrow("boom");
  });

  it("refuses a base commit that is not a full hash", async () => {
    const git: GitRunner = async () => ({ stdout: "", stderr: "" });
    await expect(readOverridesText(git, "/clone", "--output=x")).rejects.toThrow(
      "full commit hash",
    );
  });
});

describe("documentation", () => {
  it("parses the example of docs/sunset-yml.md and documents every key", () => {
    const doc = readFileSync(
      join(import.meta.dirname, "..", "..", "..", "docs", "sunset-yml.md"),
      "utf8",
    );
    const example = /## Example\s+```yaml\n([\s\S]*?)\n```/.exec(doc)?.[1];
    if (example === undefined) throw new Error("no example in the doc");
    const parsed = parseOverrides(example);
    expect(parsed).toMatchObject({
      exclude: ["module-a", "legacy-*"],
      limits: { attempts: 2, budgetUsd: 0.5, parallel: 1 },
      approve: "everything",
      packs: ["java17"],
    });
    for (const key of [
      "exclude",
      "limits.attempts",
      "limits.budgetUsd",
      "limits.parallel",
      "approve",
      "packs",
    ]) {
      expect(doc).toContain(`\`${key}\``);
    }
  });
});

describe("plan with overrides", () => {
  const roster = {
    repos: [
      { repo: "o/a", packs: ["java17", "junit5"] as ["java17", "junit5"] },
      { repo: "o/b", packs: ["java17"] as ["java17"] },
    ],
  };
  const reports = {
    "o/a": fakeReport("o/a", [
      { id: "lib" },
      { id: "mid", dependsOn: ["lib"] },
      { id: "app", dependsOn: ["mid"] },
      { id: "free" },
    ]),
    "o/b": fakeReport("o/b", [{ id: "x" }]),
  };
  const run = async (overrides: Parameters<typeof plan>[0]["overrides"]) => {
    const events: CrewEvent[] = [];
    const result = await plan(
      {
        epoch: EPOCH,
        roster,
        reports,
        carryOver: [],
        budget: OK_BUDGET,
        maxModulesPerNight: 20,
        ...(overrides === undefined ? {} : { overrides }),
      },
      {
        emit: (e) => events.push(e),
        lessons: { lessons: async () => [] },
        approvals: { state: async () => "none" },
        env: { SUNSET_HOME: scratchDir("plan-overrides") },
      },
    );
    return { result, events };
  };
  const resolved = (text: string, packs: readonly string[] = ["java17", "junit5"]) =>
    resolveOverrides(text, { ...CREW, packs });

  it("skips an excluded module, and the modules that depend on it, with the reason", async () => {
    const { result, events } = await run({ "o/a": resolved("exclude: [lib]\n") });
    expect(result.skipped).toEqual([
      { repo: "o/a", module: "lib", reason: "excluded by .sunset.yml" },
      { repo: "o/a", module: "mid", reason: "depends on excluded lib" },
      { repo: "o/a", module: "app", reason: "depends on excluded lib" },
    ]);
    expect(result.modules.map((m) => `${m.repo}/${m.module}`).sort()).toEqual([
      "o/a/free",
      "o/b/x",
    ]);
    expect(
      events.filter((e) => e.kind === "dispatcher.skipped" && e.module === "mid"),
    ).toHaveLength(1);
  });

  it("excludes by glob and by path", async () => {
    const { result } = await run({ "o/a": resolved("exclude: ['m*', free]\n") });
    expect(result.skipped.map((s) => s.module)).toEqual(["mid", "app", "free"]);
  });

  it("narrows the packs the modules run with", async () => {
    const { result } = await run({ "o/a": resolved("packs: [junit5]\n") });
    expect(
      result.modules.filter((m) => m.repo === "o/a").every((m) => m.packs[0] === "junit5"),
    ).toBe(true);
    expect(result.modules.find((m) => m.repo === "o/b")?.packs).toEqual(["java17"]);
  });

  it("parks every module of a repository with an invalid file, and runs the others", async () => {
    const { result, events } = await run({
      "o/a": resolved("approve: risky\nskipChecks: [sonar]\n"),
    });
    const reason = result.carriedOver.find((o) => o.module === "lib")?.reason;
    expect(reason).toMatch(/^overrides: skipChecks at line 2: .*switch off a check/);
    expect(result.carriedOver.filter((o) => o.repo === "o/a")).toHaveLength(4);
    expect(result.carriedOver.every((o) => o.state === "parked" && o.carryOver)).toBe(true);
    expect(result.modules.map((m) => m.repo)).toEqual(["o/b"]);
    expect(events.some((e) => e.kind === "dispatcher.repo_parked" && e.repo === "o/a")).toBe(true);
  });
});

describe("runModule with overrides", () => {
  let dir = "";
  beforeEach(() => {
    dir = scratchDir("overrides-approval");
    vi.stubEnv("SUNSET_HOME", dir);
  });
  afterEach(() => vi.unstubAllEnvs());

  const store = () => join(dir, "approvals", "permissions.json");
  const everything = { overrides: { approveEverything: true } };

  it("files one request per module, merges nothing without it, and survives a restart", async () => {
    const approvals = storeApprovals(store());
    const first = fakeDeps({ approvals });
    const a = await runModule(moduleInput("o/a", "m1", everything), first.deps);
    const b = await runModule(moduleInput("o/a", "m2", everything), first.deps);
    expect(a).toMatchObject({ state: "parked", awaiting: "approval", carryOver: true });
    expect(b).toMatchObject({ state: "parked", awaiting: "approval" });
    // The checks ran before the request; the fake Gatekeeper held the merge.
    expect(first.calls.filter((c) => c === "gatekeep")).toHaveLength(2);
    expect(first.events.some((e) => e.kind === "overrides_applied")).toBe(true);

    // A restart before the outcome was stored runs the module again: still one request each.
    const restarted = fakeDeps({ approvals });
    await runModule(moduleInput("o/a", "m1", everything), restarted.deps);
    expect(await listApprovals(store(), {})).toHaveLength(2);
    expect(restarted.calls.filter((c) => c === "gatekeep")).toHaveLength(1);

    // The next night: undecided stays parked, with no agent call.
    const waiting = fakeDeps({ approvals });
    const still = await runModule(
      moduleInput("o/a", "m1", { ...everything, carried: a }),
      waiting.deps,
    );
    expect(still).toMatchObject({ state: "parked", awaiting: "approval" });
    expect(waiting.calls).toEqual([]);

    const [record] = await listApprovals(store(), { status: "pending" });
    if (record === undefined) throw new Error("no request");
    await resolveApproval(store(), record.id, { approved: true, reviewerId: "p" });
    const decided = fakeDeps({ approvals });
    const merged = await runModule(
      moduleInput("o/a", "m1", { ...everything, carried: a }),
      decided.deps,
    );
    expect(merged.state).toBe("merged");
    expect(decided.calls).toEqual(["gatekeep"]);
    expect(await listApprovals(store(), {})).toHaveLength(2);
  });

  it("merges without a person for risky, as today", async () => {
    const { deps, calls } = fakeDeps({ approvals: storeApprovals(store()) });
    const outcome = await runModule(
      moduleInput("o/a", "m", { overrides: { approveEverything: false } }),
      deps,
    );
    expect(outcome.state).toBe("merged");
    expect(calls).toContain("gatekeep");
  });

  it("lowers the attempts: the Migrator gets the limit and the Gatekeeper stops at it", async () => {
    const seen: (number | undefined)[] = [];
    const { deps } = fakeDeps({
      codemod: async () => (await import("./test-support/pipeline.js")).needsMigrator(),
      migrate: async (m) => {
        seen.push(m.maxAttempts);
        return (await import("./test-support/pipeline.js")).migrated({ attempts: 1 });
      },
    });
    await runModule(moduleInput("o/a", "m", { overrides: { attempts: 1 } }), deps);
    expect(seen).toEqual([1]);
    const none = fakeDeps();
    const unchanged: (number | undefined)[] = [];
    none.deps.codemod = async () => (await import("./test-support/pipeline.js")).needsMigrator();
    none.deps.migrate = async (m) => {
      unchanged.push(m.maxAttempts);
      return (await import("./test-support/pipeline.js")).migrated();
    };
    await runModule(moduleInput("o/a", "m"), none.deps);
    expect(unchanged).toEqual([undefined]);
  });
});

describe("runNight with overrides", () => {
  it("parks a repository with an invalid file, lowers the budget and runs the others", async () => {
    const home = scratchDir("night-overrides");
    const events: CrewEvent[] = [];
    const caps: [string, number][] = [];
    const { options, deps } = nightFixture({ home, events });
    const texts: Record<string, string> = {
      "o/merged": "exclude: [core]\nbogus: 1\n",
      "o/refused": "limits: { attempts: 9, budgetUsd: 1, parallel: 9 }\n",
    };
    const result = await runNight(options, {
      ...deps,
      budget: {
        status: () => OK_BUDGET,
        limitRepo: (repo, usd) => caps.push([repo, usd]),
      },
      readOverrides: async (repo) => {
        if (repo === "o/parked") throw new Error("clone failed");
        return texts[repo];
      },
    });
    if (result.status !== "finished") throw new Error("not finished");
    const carried = loadCarryOver(EPOCH, options.env);
    expect(carryOverFile(EPOCH, options.env)).toContain(EPOCH);
    const merged = carried.find((o) => o.repo === "o/merged");
    expect(merged?.reason).toBe(
      "overrides: bogus at line 2: allowed keys: exclude, limits, approve, packs",
    );
    expect(carried.find((o) => o.repo === "o/parked")?.reason).toBe(
      "overrides: (file) at line 1: cannot be read: clone failed",
    );
    expect(caps).toEqual([["o/refused", 1]]);
    expect(result.outcomes.map((o) => o.repo)).toEqual(["o/refused"]);
    expect(result.outcomes[0]?.state).toBe("refused");
    const kinds = events.map((e) => e.kind);
    expect(kinds.filter((k) => k === "overrides.invalid")).toHaveLength(2);
    const lowered = events.filter((e) => e.kind === "overrides.lowered");
    expect(lowered.map((e) => e.data)).toEqual([
      { key: "limits.attempts", asked: 9, used: 3 },
      { key: "limits.parallel", asked: 9, used: 1 },
    ]);
    expect(events.some((e) => e.kind === "overrides_applied" && e.repo === "o/refused")).toBe(true);
  });
});
