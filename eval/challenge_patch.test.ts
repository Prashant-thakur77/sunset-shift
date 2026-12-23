import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChallengeOptions, Manifest } from "@sunset-shift/challenger";
import type { Verdict } from "@sunset-shift/core";
import type { ScoutModule } from "@sunset-shift/crew";
import { describe, expect, it } from "vitest";
import {
  type ChallengeDeps,
  type ChallengeInput,
  main,
  reportOf,
  runChallenge,
  summarize,
} from "./challenge_patch.js";
import { FIXTURE, git, makeRepo, scratch } from "./test-support/repo.js";

/** The oracle's fixture with the coordinates the Scout needs to count a module. */
const PROJECT: Record<string, string> = {
  ...FIXTURE,
  "pom.xml":
    "<project><modelVersion>4.0.0</modelVersion><groupId>g</groupId><artifactId>a</artifactId>" +
    "<version>1</version><packaging>jar</packaging></project>\n",
};
const ENV = { ...process.env, JAVA8_HOME: "/jdk8", JAVA17_HOME: "/jdk17" };
const MANIFEST = { formatVersion: 1 } as unknown as Manifest;
const BASELINE = { status: "passed", goal: "verify" } as never;

interface Setup {
  input: ChallengeInput;
  deps: ChallengeDeps;
  calls: string[];
  options: ChallengeOptions[];
}

function setup(
  verdict: Verdict | (() => Promise<Verdict>),
  over: Partial<ChallengeDeps> = {},
  files: Record<string, string> = PROJECT,
  patchText?: string,
): Setup {
  const repo = scratch("cp-repo");
  const commit = makeRepo(repo, files);
  const patch = join(scratch("cp-patch"), "patch.diff");
  writeFileSync(patch, patchText ?? "");
  const calls: string[] = [];
  const options: ChallengeOptions[] = [];
  const deps: ChallengeDeps = {
    env: ENV,
    capture: async (dir) => {
      calls.push(`capture ${dir.includes("before") ? "before" : "?"}`);
      return MANIFEST;
    },
    prepare: async (dir, javaHome) => {
      calls.push(`prepare ${dir.includes("after") ? "after" : "?"} ${javaHome}`);
    },
    challenge: async (_manifest, dir, o) => {
      calls.push(`challenge ${dir.includes("after") ? "after" : "?"}`);
      options.push(o);
      await o.packageBefore?.();
      return typeof verdict === "function" ? verdict() : verdict;
    },
    packageBefore: async () => BASELINE,
    eventsDir: join(scratch("cp-events"), "events"),
    ...over,
  };
  return {
    input: {
      cloneUrl: repo,
      baseCommit: commit,
      patch,
      work: join(scratch("cp-work"), "w"),
    },
    deps,
    calls,
    options,
  };
}

function mod(
  id: string,
  path: string,
  packaging: string,
  testMethods: number,
  dependsOn: string[],
): ScoutModule {
  return {
    id,
    path,
    packaging,
    dependsOn,
    mainFiles: 1,
    testFiles: 1,
    testMethods,
    testParseErrors: 0,
  };
}

const PASS: Verdict = {
  ok: true,
  checks: [{ name: "frozen_oracle", status: "passed", detail: "ok" }],
};

describe("challenge_patch", () => {
  it("accepts a module the Challenger accepts and gives it the crew's options", async () => {
    const s = setup(PASS);
    const report = await runChallenge(s.input, s.deps);
    expect(report.error).toBeUndefined();
    expect(report).toMatchObject({ accepted: 1, refused: 0, notJudged: 0 });
    expect(report.modules[0]?.state).toBe("accepted");
    expect(s.calls).toEqual(["capture before", `prepare after /jdk17`, "challenge after"]);
    const o = s.options[0];
    expect(o?.javaHome).toBe("/jdk17");
    expect(o?.oldJavaHome).toBe("/jdk8");
    expect(o?.localRepo?.endsWith("m2")).toBe(true);
    expect(o?.proposeInputs).toBeUndefined();
    expect(existsSync(s.input.work)).toBe(false);
  });

  it("uses the Scout's modules when none are given", async () => {
    const s = setup(PASS);
    const { listModules: _unused, ...deps } = s.deps;
    const report = await runChallenge(s.input, deps);
    expect(report.modules).toHaveLength(1);
  });

  it("skips a module without tests on the base commit", async () => {
    const files = { ...PROJECT };
    delete files["src/test/java/FooTest.java"];
    const s = setup(PASS, {}, files);
    const report = await runChallenge(s.input, s.deps);
    expect(report.modules).toEqual([]);
    expect(s.calls).toEqual([]);
  });

  it("refuses with evidence cut to 300 characters", async () => {
    const s = setup({
      ok: false,
      refusals: [{ reason: "fuzz_counterexample", evidence: "e".repeat(500), file: "A.java" }],
      checks: [{ name: "behaviour", status: "failed", detail: "d".repeat(500) }],
    });
    const report = await runChallenge(s.input, s.deps);
    const module = report.modules[0];
    expect(module?.state).toBe("refused");
    expect(module?.refusals[0]?.evidence).toHaveLength(300);
    expect(module?.refusals[0]?.file).toBe("A.java");
    expect(module?.checks[0]?.detail).toHaveLength(300);
    expect(report.refused).toBe(1);
  });

  it("does not judge a module whose baseline cannot be captured", async () => {
    const s = setup(PASS, {
      capture: async () => {
        throw new Error("no test runs on Java 8");
      },
    });
    const report = await runChallenge(s.input, s.deps);
    expect(report.modules[0]?.state).toBe("not_judged");
    expect(report.modules[0]?.reason).toContain("no test runs on Java 8");
    expect(report.notJudged).toBe(1);
    expect(s.calls).toEqual([]);
  });

  it("does not judge a module when the machine failed", async () => {
    const s = setup({
      ok: false,
      refusals: [],
      checks: [
        { name: "frozen_oracle", status: "not_run", detail: "no space left", cause: "environment" },
      ],
    });
    const report = await runChallenge(s.input, s.deps);
    expect(report.modules[0]).toMatchObject({ state: "not_judged", reason: "no space left" });
    expect(report.refused).toBe(0);
  });

  it("does not judge a module when the Challenger throws", async () => {
    const s = setup(() => Promise.reject(new Error("boom")));
    const report = await runChallenge(s.input, s.deps);
    expect(report.modules[0]?.state).toBe("not_judged");
    expect(report.modules[0]?.reason).toContain("boom");
    expect(existsSync(s.input.work)).toBe(false);
  });

  it("reports a patch that does not apply as an error without a verdict", async () => {
    const s = setup(PASS, {}, PROJECT, "this is not a diff\n");
    const report = await runChallenge(s.input, s.deps);
    expect(report.error).toContain("the patch does not apply");
    expect(report.modules).toEqual([]);
    expect(s.calls).toEqual([]);
    expect(existsSync(s.input.work)).toBe(false);
  });

  it("applies a patch to the copy that is challenged", async () => {
    const repo = scratch("cp-edit");
    const commit = makeRepo(repo, PROJECT);
    writeFileSync(join(repo, "src/main/java/Foo.java"), "class Foo { int x; }\n");
    git(repo, "add", "-A");
    const text = git(repo, "diff", "--cached", "--binary");
    git(repo, "reset", "--hard", "--quiet", commit);
    const patch = join(scratch("cp-patch"), "p.diff");
    writeFileSync(patch, text);
    let seen = "";
    const s = setup(PASS, {
      challenge: async (_m, dir) => {
        seen = readFileSync(join(dir, "src/main/java/Foo.java"), "utf8");
        return PASS;
      },
    });
    const report = await runChallenge(
      { ...s.input, cloneUrl: repo, baseCommit: commit, patch },
      s.deps,
    );
    expect(report.accepted).toBe(1);
    expect(seen).toContain("int x");
  });

  it("removes the work folder when a step fails, and reports why", async () => {
    const s = setup(PASS, {
      listModules: async () => {
        throw new Error("scout failed");
      },
    });
    const report = await runChallenge(s.input, s.deps);
    expect(report.error).toContain("scout failed");
    expect(existsSync(s.input.work)).toBe(false);
  });

  it("reports a clone that fails and a missing JDK variable", async () => {
    const s = setup(PASS);
    const bad = await runChallenge({ ...s.input, cloneUrl: join(s.input.work, "nope") }, s.deps);
    expect(bad.error).toBeDefined();
    const noJdk = await runChallenge(s.input, { ...s.deps, env: { ...ENV, JAVA17_HOME: "" } });
    expect(noJdk.error).toBe("JAVA17_HOME is not set");
  });

  it("refuses a work folder outside SUNSET_HOME and leaves it alone", async () => {
    const s = setup(PASS);
    const outside = join(scratch("cp-outside"), "..", "..", "outside dir", "w");
    const report = await runChallenge({ ...s.input, work: outside }, s.deps);
    expect(report.error).toContain("not below SUNSET_HOME/worktrees");
    expect(existsSync(outside)).toBe(false);
  });

  it("captures a root pom with two tested modules once, in the root folder", async () => {
    const captured: string[] = [];
    const s = setup(PASS, {
      listModules: async () => [
        mod("g:root", ".", "pom", 0, []),
        mod("g:a", "a", "jar", 2, ["g:root"]),
        mod("g:b", "b", "jar", 3, ["g:root"]),
        mod("g:other", "other", "jar", 1, []),
      ],
      capture: async (dir) => {
        captured.push(dir);
        return MANIFEST;
      },
    });
    const report = await runChallenge(s.input, s.deps);
    expect(report.modules.map((m) => m.module)).toEqual(["g:root", "g:other"]);
    expect(captured).toHaveLength(2);
    expect(captured[0]?.endsWith(join("before", ".")) || captured[0]?.endsWith("before")).toBe(
      true,
    );
    expect(captured[1]?.endsWith(join("before", "other"))).toBe(true);
  });

  it("judges a one-module project as before", async () => {
    const s = setup(PASS, {
      listModules: async () => [mod("g:a", ".", "jar", 2, [])],
    });
    const report = await runChallenge(s.input, s.deps);
    expect(report.modules.map((m) => m.module)).toEqual(["g:a"]);
  });

  it("judges nothing when the modules of a root pom have no tests", async () => {
    const s = setup(PASS, {
      listModules: async () => [
        mod("g:root", ".", "pom", 0, []),
        mod("g:a", "a", "jar", 0, ["g:root"]),
      ],
    });
    const report = await runChallenge(s.input, s.deps);
    expect(report.modules).toEqual([]);
    expect(s.calls).toEqual([]);
  });

  it("summarizes and redacts", () => {
    expect(summarize([], "x").error).toBe("x");
    const verdict: Verdict = { ok: false, refusals: [], checks: [] };
    expect(reportOf("m", verdict).state).toBe("not_judged");
  });

  it("main: exit 0 when judged, 1 when not, 2 on usage", async () => {
    const s = setup(PASS);
    const out = join(scratch("cp-out"), "report.json");
    const args = [
      "--clone-url",
      s.input.cloneUrl,
      "--base-commit",
      s.input.baseCommit,
      "--patch",
      s.input.patch,
      "--work",
      s.input.work,
      "--out",
      out,
    ];
    expect(await main(args, s.deps)).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8")).accepted).toBe(1);
    expect(await main(["--clone-url", "x"], s.deps)).toBe(2);
    const missing = args.map((a) => (a === s.input.patch ? "/no/such/patch" : a));
    expect(await main(missing, s.deps)).toBe(1);
    expect(JSON.parse(readFileSync(out, "utf8")).error).toBeDefined();
  });
});
