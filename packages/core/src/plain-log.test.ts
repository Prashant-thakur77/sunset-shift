import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appendEvent, writeRunTimeZone } from "./events.js";
import {
  AGENT_COLUMN,
  clockTime,
  isKnownKind,
  PLAIN_FORMATTERS,
  plainLines,
  QUIET_KINDS,
} from "./plain-log.js";
import { REPO_ROOT, scratchDir } from "./test-support/harness.js";
import { AGENT_NAMES, type CrewEvent } from "./types.js";

function ev(kind: string, data?: CrewEvent["data"], over: Partial<CrewEvent> = {}): CrewEvent {
  return {
    ts: "2026-12-18T22:04:00.000Z",
    epoch: "2026-12-18",
    agent: "scout",
    kind,
    ...(data === undefined ? {} : { data }),
    ...over,
  };
}

/** Every source file of the packages, tests and test support left out. */
function sourceFiles(): string[] {
  const out: string[] = [];
  const root = join(REPO_ROOT, "packages");
  for (const rel of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!rel.endsWith(".ts") || rel.endsWith(".test.ts")) continue;
    if (rel.includes("node_modules") || rel.includes("test-support") || rel.includes("dist/"))
      continue;
    if (!rel.includes("/src/")) continue;
    out.push(join(root, rel));
  }
  return out;
}

describe("kinds", () => {
  it("every kind the code emits has a formatter or is in the quiet list", () => {
    const call = /\b(?:emit\??\.?|step|event|log)\(\s*"([a-z][a-z_.]*)"/g;
    const agents: ReadonlySet<string> = new Set(AGENT_NAMES);
    const missing = new Set<string>();
    let found = 0;
    for (const file of sourceFiles()) {
      for (const match of readFileSync(file, "utf8").matchAll(call)) {
        found += 1;
        const kind = match[1] ?? "";
        // `event("gatekeeper", ...)` and the like name an agent, not a kind.
        if (agents.has(kind)) continue;
        if (!isKnownKind(kind)) missing.add(kind);
      }
    }
    expect(found).toBeGreaterThan(100);
    expect([...missing]).toEqual([]);
  });

  describe("child, recheck and golden content events", () => {
    const place = { repo: "acme/shop", module: "core" };
    const line = (kind: string, data: CrewEvent["data"], over: Partial<CrewEvent> = {}): string =>
      plainLines(ev(kind, data, { ...place, ...over }), "UTC")[0] ?? "";

    it("child_recorded", () => {
      expect(line("child_recorded", { path: "api", calls: 1 })).toContain(
        "acme/shop core: recorded the behaviour of the part api below it, 1 call",
      );
    });

    it("child_not_run", () => {
      expect(line("child_not_run", { path: "api", reason: "no classes" })).toContain(
        "could not check the part api below it, so it is left out: no classes",
      );
    });

    it("children_time_limit", () => {
      expect(line("children_time_limit", { path: "api" })).toContain(
        "ran out of time before the part api below it",
      );
    });

    it("capture_through_children", () => {
      expect(line("capture_through_children", { modules: ["a", "b"] })).toContain(
        "run from the top: a, b",
      );
    });

    it("recheck_started, from the check and from the command", () => {
      expect(line("recheck_started", { modules: 3 })).toContain("second check of 3 modules");
      expect(line("recheck_started", { repo: "acme/shop", base: "a", head: "b" })).toContain(
        "second check of acme/shop, comparing two commits",
      );
    });

    it("recheck_module", () => {
      expect(line("recheck_module", { path: "api", status: "same" })).toContain(
        "api behaves as before",
      );
      expect(line("recheck_module", { path: "api", status: "different" })).toContain(
        "api behaves differently",
      );
      expect(line("recheck_module", { path: "api", status: "not_run" })).toContain(
        "api had nothing to compare",
      );
      expect(line("recheck_module", { path: "api", status: "error" })).toContain(
        "api could not be checked",
      );
    });

    it("test_keeper_check_red", () => {
      expect(line("test_keeper_check_red", { module: "core", sessionId: "s" })).toContain(
        "check was red, but it added new tests",
      );
    });

    it("golden_explained_by_content leaves the long values out", () => {
      const text = line("golden_explained_by_content", {
        type: "lib.Answer",
        old: "returns lib.Answer@1a2b",
        now: "returns lib.Answer@3c4d",
        call: "x",
      });
      expect(text).toContain(
        "text of a library object changed but its content did not (lib.Answer)",
      );
      expect(text).not.toContain("1a2b");
    });

    it("golden_asked_alone names the call", () => {
      const text = line("golden_asked_alone", { call: "p.A#f() with []", answer: "throws X" });
      expect(text).toContain("asked again alone it gave the same answer on both");
      expect(text).toContain("p.A#f() with []");
    });

    it("golden_ask_alone_failed", () => {
      expect(line("golden_ask_alone_failed", { reason: "boom" })).toContain(
        "its difference stands: boom",
      );
    });

    it("golden_parts_failed", () => {
      expect(line("golden_parts_failed", { reason: "boom" })).toContain(
        "could not compare library objects by content, so their differences stand: boom",
      );
    });
  });

  it("names an attempt's cap when it is above the fixed value", () => {
    const raised = ev(
      "attempt_cap_raised",
      { capUsd: 1.333333, fixedUsd: 0.8, leftUsd: 8, rule: "share" },
      { agent: "migrator", repo: "o/r", module: "m", attempt: 1 },
    );
    expect(plainLines(raised, "UTC")).toEqual([
      expect.stringContaining("attempt 1 may spend $1.33, more than the fixed $0.80"),
    ]);
    // The attempt's own event, with the cap and how it was reached, stays out of the plain log.
    const fixed = ev("attempt_started", { capUsd: 0.8, fixedUsd: 0.8, rule: "fixed" });
    expect(plainLines(fixed, "UTC")).toEqual([]);
    expect(plainLines(ev("attempt_cap_raised", {}), "UTC")[0]).toContain("more than the fixed cap");
  });

  it("says that the branch moved and the module starts at the new commit", () => {
    const data = {
      module: "com.acme:core",
      from: "ad68bd5".padEnd(40, "0"),
      to: "b3dd5e4".padEnd(40, "1"),
    };
    const text = "the branch moved from ad68bd5 to b3dd5e4; the module starts at the new commit";
    expect(plainLines(ev("worktree_base_moved", data, { agent: "controller" }), "UTC")).toEqual([
      expect.stringContaining(`com.acme:core: ${text}`),
    ]);
    const placed = ev("worktree_base_moved", { from: "x" }, { repo: "o/r", module: "m" });
    expect(plainLines(placed, "UTC")[0]).toContain("o/r m: the branch moved from x to ?;");
  });

  it("says when the old build does not repeat a difference or cannot be asked", () => {
    const challenger = { agent: "pipeline" as const, repo: "o/r", module: "m" };
    expect(
      plainLines(ev("golden_confirmed", { unstable: ["a", "b"] }, challenger), "UTC")[0],
    ).toContain(
      "o/r m: the old build does not repeat its own result for 2 golden calls, so they are not held against the migration: a, b",
    );
    expect(plainLines(ev("golden_confirmed", { unstable: [] }, challenger), "UTC")[0]).toContain(
      "o/r m: the old build repeats its own result for every golden difference, so each one stands",
    );
    expect(
      plainLines(ev("fuzz_unconfirmed", { calls: ["a", "b", "c", "d", "e"] }), "UTC")[0],
    ).toContain("for 5 fuzz calls, so they are no counterexample: a, b, c and 2 more");
    expect(plainLines(ev("golden_confirm_unavailable", { reason: "no jar" }), "UTC")[0]).toContain(
      "could not ask the old build about a golden difference, so every difference stands: no jar",
    );
    expect(
      plainLines(
        ev("pit_measured_again", {
          build: "new",
          first: { killed: 300, total: 549, lost: 28 },
          second: { killed: 328, total: 577, lost: 0 },
        }),
        "UTC",
      )[0],
    ).toContain(
      "measured the mutation score of the new build again, alone, as results may have been lost: 300 of 549 killed, 28 results lost, then 328 of 577 killed",
    );
    expect(
      plainLines(
        ev("pit_measured_again", { build: "old", first: { killed: 1, total: 2, lost: 1 } }),
        "UTC",
      )[0],
    ).toContain(
      "of the old build again, alone, as results may have been lost: 1 of 2 killed, 1 result lost, then ?",
    );
    expect(
      plainLines(ev("pit_measured_again", { build: "old", first: {}, second: [] }), "UTC")[0],
    ).toContain("lost: not run, then ?");
    expect(plainLines(ev("golden_confirm_failed", {}), "UTC")[0]).toContain(
      "every difference stands: no reason recorded",
    );
    expect(plainLines(ev("fuzz_confirm_failed", { reason: "timeout" }), "UTC")[0]).toContain(
      "about a fuzz difference, so every difference stands: timeout",
    );
  });

  it("names the test classes whose report is cut off", () => {
    const named = ev("build_report_unreadable", { classes: ["a.FooTest", "a.BarTest"] });
    expect(plainLines(named, "UTC")[0]).toContain(
      "test report is cut off for a.FooTest, a.BarTest;",
    );
    const bare = ev("build_report_unreadable", {});
    expect(plainLines(bare, "UTC")[0]).toContain("cut off for tests it could not name;");
  });

  it("keeps formatted kinds out of the quiet list", () => {
    const quiet = new Set(QUIET_KINDS);
    for (const kind of Object.keys(PLAIN_FORMATTERS)) expect(quiet.has(kind), kind).toBe(false);
  });
});

describe("plain lines", () => {
  it("writes HH:MM, the agent padded to the longest name, then the message", () => {
    const lines = plainLines(
      ev(
        "scout_done",
        { modules: 4, runtime: "Java 8", build: "Maven", testMethods: 212 },
        { repo: "acme/shop" },
      ),
      "UTC",
    );
    expect(lines).toEqual([
      `22:04  ${"scout".padEnd(AGENT_COLUMN)}  acme/shop: 4 modules, Java 8, Maven, 212 tests`,
    ]);
  });

  it("says a newer recorded behaviour replaces an older one", () => {
    const [line] = plainLines(
      ev("manifest_superseded", {
        fromBaseCommit: "aaaaaaaaaabbbbbbbb",
        toBaseCommit: "ccccccccccdddddddd",
        kept: "m/old.json",
      }),
      "UTC",
    );
    expect(line).toContain("base commit ccccccccc takes the place of the one for aaaaaaaaa");
    expect(line).toContain("kept at m/old.json");
  });

  it("says the store of recorded behaviour is not connected", () => {
    const [line] = plainLines(ev("manifest_store_missing", {}), "UTC");
    expect(line).toContain("not connected, so an earlier record cannot be brought back");
  });

  it("says the base branch moved after the behaviour was recorded", () => {
    const [line] = plainLines(
      ev("manifest_base_differs", {
        expected: "ccccccccccdddddddd",
        stored: "aaaaaaaaaabbbbbbbb",
      }),
      "UTC",
    );
    expect(line).toContain("moved on from aaaaaaaaa to ccccccccc");
    expect(line).toContain("used as it is");
  });

  it("says what the release gate allows and when it has no baseline", () => {
    const [known] = plainLines(ev("release_gate_known_failures", { count: 2, tests: [] }), "UTC");
    expect(known).toContain(
      "the release gate allows 2 tests that already failed before the change",
    );
    const [missing] = plainLines(ev("release_gate_baseline_missing", {}), "UTC");
    expect(missing).toContain(
      "the release gate has no recorded baseline, so every failing test counts",
    );
  });

  it("says whether builds run in the file sandbox", () => {
    const pad = "controller".padEnd(AGENT_COLUMN);
    expect(plainLines(ev("build_sandbox", { active: true }), "UTC")).toEqual([
      `22:04  ${pad}  builds run in a file sandbox`,
    ]);
    expect(plainLines(ev("build_sandbox", { active: false, reason: "no bwrap" }), "UTC")).toEqual([
      `22:04  ${pad}  builds run without a file sandbox: no bwrap`,
    ]);
    expect(plainLines(ev("build_sandbox", { active: false }), "UTC")).toEqual([
      `22:04  ${pad}  builds run without a file sandbox: no reason recorded`,
    ]);
  });

  it("says that a clone failed and is tried once more after the wait", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const message = "git clone: time limit of 10 minutes reached";
    expect(
      text(ev("clone_retry", { message, waitMs: 30_000 }, { repo: "acme__shop", agent: "scout" })),
    ).toEqual([
      `acme/shop: could not clone or fetch the repository (${message}); tried once more after 30 seconds`,
    ]);
    const line = plainLines(ev("clone_retry", { message: "reset", waitMs: 1 }), "UTC")[0];
    expect(line).toContain(`22:04  ${"scout".padEnd(AGENT_COLUMN)}  could not clone or fetch a`);
    expect(line).toContain("(reset); tried once more after 1 ms");
    expect(text(ev("clone_retry", {}, { repo: "acme/shop", agent: "controller" }))).toEqual([
      "acme/shop: could not clone or fetch the repository (no reason recorded); tried once more after a short wait",
    ]);
    expect(text(ev("clone_retry", { waitMs: 1000 }, { repo: "local" }))[0]).toBe(
      "local: could not clone or fetch the repository (no reason recorded); tried once more after 1 second",
    );
  });

  it("tells the steps of an evaluation arm", () => {
    const text = (kind: string, data: CrewEvent["data"]) =>
      plainLines(ev(`eval.${kind}`, data, { repo: "acme/shop", agent: "controller" }), "UTC").map(
        (l) => l.slice(7 + AGENT_COLUMN + 2).replace("acme/shop: ", ""),
      );
    expect(text("arm_started", { arm: "D", fromNight: false, fake: false })).toEqual([
      "evaluation arm D started",
    ]);
    expect(text("arm_started", { arm: "D", fromNight: true, fake: false })).toEqual([
      "evaluation arm D started, reading a night that already ran",
    ]);
    expect(text("arm_started", { fake: true })).toEqual(["evaluation arm ? started, with fakes"]);
    expect(text("arm_finished", { arm: "D", states: ["merged", "parked"] })).toEqual([
      "evaluation arm D finished, crew states: merged, parked",
    ]);
    expect(text("arm_finished", { arm: "D", states: [] })).toEqual([
      "evaluation arm D finished, crew states: none",
    ]);
    expect(text("arm_failed", { reason: "no fork" })).toEqual([
      "the evaluation arm could not run for a reason of the machine (no fork); its patch is empty",
    ]);
    expect(text("night_not_started", { reason: "program not found: mvn" })).toEqual([
      "the night of the evaluation did not start: program not found: mvn",
    ]);
    expect(text("night_exited", { code: 3 })).toEqual([
      "the night of the evaluation ended with exit code 3",
    ]);
    expect(text("night_exited", {})).toEqual([
      "the night of the evaluation ended with exit code unknown",
    ]);
    const fault =
      "the night failed for a reason of the machine, not of the code, so the arm has no result";
    expect(text("night_machine_fault", { reason: "machine fault: no Scout report: x" })).toEqual([
      `${fault}: no Scout report: x`,
    ]);
    expect(text("night_machine_fault", { reason: "the night left no outcome" })).toEqual([
      `${fault}: the night left no outcome`,
    ]);
    expect(text("approval_head_merged", { module: "core", pullRequest: 12 })).toEqual([
      "pull request #12 of core, which waits for the first-merge approval, was merged into the local clone for scoring",
    ]);
    expect(text("approval_head_skipped", { pullRequest: 12, why: "conflict" })).toEqual([
      "pull request #12 was left out of the scoring: conflict",
    ]);
    expect(text("approval_head_skipped", {})).toEqual([
      "pull request #? was left out of the scoring: no reason recorded",
    ]);
  });

  it("applies the time zone, and falls back to UTC for an unknown one", () => {
    expect(clockTime("2026-12-18T22:04:00.000Z", "Asia/Tokyo")).toBe("07:04");
    expect(clockTime("2026-12-18T22:04:00.000Z", "Nowhere/Land")).toBe("22:04");
    expect(clockTime("not a date", "UTC")).toBe("??:??");
  });

  it("counts the files whose line endings were put back", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const m = { agent: "codemod" } as const;
    expect(text(ev("line_endings_kept", { files: 1 }, m))).toEqual([
      "put back the line endings of 1 file as in the base commit, so unchanged lines do not count as new code",
    ]);
    expect(text(ev("line_endings_failed", { reason: "boom" }, m))[0]).toMatch(
      /^could not put back the line endings of the base commit \(boom\)/,
    );
  });

  it("names the workflow files of a refused workflow change", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const m = { agent: "migrator" } as const;
    expect(text(ev("workflow_change_refused", { files: [".github/workflows/ci.yml"] }, m))).toEqual(
      [
        "Tirion changed workflow files (.github/workflows/ci.yml), which the crew may not push and cannot put back without a base commit, so the module waits for a person",
      ],
    );
    expect(text(ev("workflow_change_refused", {}, m))[0]).toMatch(
      /^Tirion changed workflow files, /,
    );
  });

  it("says that a failed run's patch is judged", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const m = { agent: "migrator" } as const;
    expect(text(ev("failed_run_judged", { outcome: "failed" }, m))).toEqual([
      "Tirion's run failed but left a new patch; the Challenger judges it",
    ]);
    expect(text(ev("failed_run_judged", { outcome: "cost_cap" }, m))).toEqual([
      "Tirion's run stopped at its spending cap but left a new patch; the Challenger judges it",
    ]);
    expect(text(ev("failed_run_judged", {}, m))[0]).toMatch(/^Tirion's run failed /);
  });

  it("says that the crew approves a failed session's patch that passed every check", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const g = { agent: "gatekeeper" } as const;
    const data = { sessionRecordId: "s1", checks: ["maven-test", "lint"] };
    expect(text(ev("release_gate.failed_session_accepted", data, g))).toEqual([
      "Tirion's session ended as failed, but the patch passed all 2 checks, so the crew approves it",
    ]);
    expect(text(ev("failed_session_accepted", { checks: ["maven-test"] }, g))).toEqual([
      "Tirion's session ended as failed, but the patch passed all 1 check, so the crew approves it",
    ]);
  });

  it("says the worker session came from an earlier night", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const g = { agent: "gatekeeper" } as const;
    expect(
      text(
        ev("release_gate.session_from_earlier_night", { sessionId: "s", epoch: "2026-12-22" }, g),
      ),
    ).toEqual(["the worker session of this patch was found in the night of 2026-12-22"]);
  });

  it("names the package check and a failed scan job in plain words", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const g = { agent: "gatekeeper" } as const;
    expect(text(ev("challenger.package_check", { status: "failed" }, g))).toEqual([
      "the module can no longer be packaged",
    ]);
    expect(text(ev("challenger.package_check", { status: "passed" }, g))).toEqual([
      "the module still packages",
    ]);
    expect(text(ev("package_check", { status: "not_run", detail: "old code" }, g))).toEqual([
      "the packaging check did not run: old code",
    ]);
    expect(text(ev("package_fell_back", { goal: "package" }, g))).toEqual([
      "the old code already fails at verify, so the module is checked with package instead",
    ]);
    expect(
      text(
        ev("package_before_fell_back", { module: "core", goal: "package", status: "passed" }, g),
      ),
    ).toEqual(["the old build failed at verify, so package was measured: passed"]);
    expect(text(ev("package_before_fell_back", { goal: "package" }, g))).toEqual([
      "the old build failed at verify, so package was measured: no status recorded",
    ]);
    expect(text(ev("sonar.scan_failed", { conclusion: "failure" }, g))).toEqual([
      "the SonarQube scan job ended failure; no longer waiting for SonarQube",
    ]);
    const fault = { host: "repo.maven.apache.org", status: "429", headSha: "abc" };
    expect(text(ev("gatekeeper.scan_download_failed", fault, g))).toEqual([
      "the SonarQube scan job of abc could not download: repo.maven.apache.org answered 429; the patch is not to blame",
    ]);
    expect(text(ev("gatekeeper.scan_started_again", { try: 2 }, g))).toEqual([
      "closed and reopened the pull request to start the scan job again (try 2)",
    ]);
    expect(text(ev("gatekeeper.scan_restart_failed", { message: "closed" }, g))).toEqual([
      "could not start the scan job again: closed",
    ]);
    expect(
      text(ev("gatekeeper.scan_download_parked", { reason: "scan_download_failed: x" }, g)),
    ).toEqual([
      "the scan job kept failing on a download, nothing is wrong with the patch; tried again the next night (scan_download_failed: x)",
    ]);
    for (const kind of [
      "closed",
      "reopened",
      "reopened_after_crash",
      "closed_by_person",
      "no_new_scan",
    ])
      expect(text(ev(`scan_restart.${kind}`, {}, g))).toHaveLength(1);
    expect(
      text(ev("controller.fault_not_counted", { reason: "scan_download_failed: x" }, g)),
    ).toEqual([
      "an outside service failed the module, not this machine; not counted as a fault in a row (scan_download_failed: x)",
    ]);
    expect(plainLines(ev("gatekeeper.sonar.scan_download_fault"), "UTC")).toEqual([]);
  });

  it("leaves quiet kinds out", () => {
    expect(plainLines(ev("controller.heartbeat"), "UTC")).toEqual([]);
    expect(plainLines(ev("run.started"), "UTC")).toEqual([]);
  });

  it("formats the kinds of the night: start, end, kill, restart, refusal, merge", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const c = { agent: "controller" } as const;
    expect(text(ev("controller.planned", { repositories: 3, modules: 11, capUsd: 25 }, c))).toEqual(
      ["night 2026-12-18 started: 3 repositories, 11 modules queued, cap $25.00"],
    );
    expect(
      text(
        ev(
          "controller.night_ended",
          { merged: 6, refused: 1, parked: 2, spentUsd: 7.5, capUsd: 25 },
          c,
        ),
      ),
    ).toEqual(["night ended: 6 merged, 1 refused, 2 waiting for a person; spent $7.50 of $25.00"]);
    expect(
      text(ev("controller.night_ended", { merged: 0, refused: 0, fault: "error: disk full" }, c)),
    ).toEqual([
      "night ended for the crew's own fault (error: disk full): 0 merged, 0 refused, 0 waiting for a person",
    ]);
    expect(
      text(
        ev(
          "controller.fault_stop",
          { count: 3, modules: ["a/b/c"], message: "error: disk full", stop: 2 },
          c,
        ),
      ),
    ).toEqual([
      "stopped to restart: 3 modules in a row failed on the crew's own fault (error: disk full), stop 2",
    ]);
    expect(
      text(ev("controller.fault_ended", { message: "error: disk full", stops: 3 }, c)),
    ).toEqual(["night stopped for the crew's own fault after 3 stops: error: disk full"]);
    expect(plainLines(ev("controller.fault_counted"), "UTC")).toEqual([]);
    const seen = { agent: "controller", repo: "o/r", module: "core" } as const;
    expect(text(ev("controller.approval_seen", { decision: "approved" }, seen))).toEqual([
      "a person approved core, going on with the merge",
    ]);
    expect(text(ev("controller.approval_seen", { decision: "denied" }, seen))).toEqual([
      "a person refused core, it is not merged",
    ]);
    const prSeen = { pullRequest: "7", decision: "merged" };
    expect(text(ev("controller.test_pull_request_seen", prSeen, seen))).toEqual([
      "the test pull request 7 was merged; the module goes on",
    ]);
    const prClosed = { pullRequest: "7", decision: "closed" };
    expect(text(ev("controller.test_pull_request_seen", prClosed, seen))).toEqual([
      "the test pull request 7 was closed; the module goes on",
    ]);
    expect(text(ev("process_killed", {}, c))).toEqual(["process stopped"]);
    const plan = { step: 4, point: "a:b", moment: "during the write" };
    expect(text(ev("chaos.plan", { ...plan, control: false }, c))).toEqual([
      "will stop the process during step 4 (during the write)",
    ]);
    expect(text(ev("chaos.plan", { ...plan, control: true }, c))).toEqual([
      "will stop the process during step 4 (during the write) (control run, no reconcile)",
    ]);
    expect(
      text(ev("chaos.killed", { step: 4, moment: "during the write", finished: 3 }, c)),
    ).toEqual(["stopped the process during step 4; 3 steps had finished"]);
    expect(
      text(
        ev("chaos.restarted", { recoverSeconds: 5.71, repeated: 0, lost: 0, resumed: "step 4" }, c),
      ),
    ).toEqual(["back in 5.7 s at step 4; 0 finished steps run again, 0 modules lost"]);
    expect(text(ev("chaos.restarted", {}, c))).toEqual([
      "back in unknown time; 0 finished steps run again, 0 modules lost",
    ]);
    expect(
      text(
        ev(
          "night_restarted",
          { agent: "gatekeeper", step: 4, totalSteps: 6, finishedSteps: 3, repeated: 0 },
          { ...c, repo: "acme/shop", module: "web" },
        ),
      ),
    ).toEqual([
      "picked up again at gatekeeper, acme/shop web (step 4 of 6); 3 finished steps read from the journal, 0 repeated",
    ]);
    expect(
      text(
        ev(
          "module_refused",
          { reason: "assertion_removed", evidence: "FooTest.java:40 lost an assertEquals" },
          { repo: "acme/api", module: "billing" },
        ),
      ),
    ).toEqual([
      "acme/api billing: refused, assertion_removed, FooTest.java:40 lost an assertEquals",
    ]);
    expect(
      text(
        ev(
          "module_merged",
          { pullRequest: "acme/shop#12", gate: "passed", gitar: "no findings" },
          { repo: "acme/shop", module: "core" },
        ),
      ),
    ).toEqual([
      "acme/shop core: SonarQube gate passed, Gitar no findings",
      "acme/shop core: merged as acme/shop#12",
    ]);
    expect(
      text(ev("module_merged", { pullRequest: "1" }, { repo: "acme/shop", module: "core" })),
    ).toContain("acme/shop core: merged as #1");
    expect(
      text(ev("module_merged", { pullRequest: 7 }, { repo: "acme/shop", module: "core" })),
    ).toContain("acme/shop core: merged as #7");
  });

  it("formats an unchanged module, a pushed patch and an empty one", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core" };
    expect(
      text(ev("module_unchanged", { reason: "the patch is empty" }, { ...at, agent: "pipeline" })),
    ).toEqual(["acme/shop core: no change needed, the patch is empty"]);
    expect(text(ev("module_unchanged", undefined, at))).toEqual([
      "acme/shop core: no change needed, the patch is empty",
    ]);
    expect(
      text(
        ev(
          "gatekeeper.patch_pushed",
          { branch: "sunset/core", sha: "abc", files: ["pom.xml", "a.txt"] },
          { ...at, agent: "gatekeeper" },
        ),
      ),
    ).toEqual(["acme/shop core: pushed 2 files to sunset/core"]);
    expect(text(ev("gatekeeper.patch_pushed", undefined, at))).toEqual([
      "acme/shop core: pushed the patch to the branch",
    ]);
    expect(text(ev("gatekeeper.patch_empty", { baseCommit: "c0" }, at))).toEqual([
      "acme/shop core: nothing to push, the worktree holds no change over c0",
    ]);
    expect(text(ev("gatekeeper.patch_empty", undefined, at))).toEqual([
      "acme/shop core: nothing to push, the worktree holds no change",
    ]);
  });

  it("says that an unchanged patch was not pushed or checked again", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "pipeline" } as const;
    expect(
      text(ev("unchanged_patch", { patchHash: "0123456789abcdef", gate: "SonarQube" }, at)),
    ).toEqual([
      "acme/shop core: Tirion left the patch 0123456789ab unchanged, so it was not pushed again and SonarQube was not asked again",
    ]);
    expect(text(ev("unchanged_patch", undefined, at))).toEqual([
      "acme/shop core: Tirion left the patch unchanged, so it was not pushed again and the gate was not asked again",
    ]);
  });

  it("says that a person's written refusal goes back to the Migrator", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "pipeline" } as const;
    expect(text(ev("approval_denied_returned", { round: 2, reason: "keep the API" }, at))).toEqual([
      'acme/shop core: a person refused the patch and wrote why "keep the API"; the Migrator gets it back (round 2)',
    ]);
    expect(text(ev("approval_denied_returned", undefined, at))).toEqual([
      "acme/shop core: a person refused the patch and wrote why; the Migrator gets it back",
    ]);
  });

  it("says when the person refusals could not be read or a refusal is not returned", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "pipeline" } as const;
    expect(text(ev("person_refusals_failed", { reason: "bad file" }, at))).toEqual([
      "acme/shop core: the reasons people wrote for this module could not be read: bad file",
    ]);
    expect(text(ev("approval_denied_not_returned", { reason: "rounds_used" }, at))).toEqual([
      "acme/shop core: a person refused core and no further round is left tonight",
    ]);
    expect(text(ev("approval_denied_not_returned", { reason: "attempts_used" }, at))).toEqual([
      "acme/shop core: a person refused core and no further attempt is left tonight",
    ]);
    expect(text(ev("approval_denied_not_returned", { reason: "no_checkpoint" }, at))).toEqual([
      "acme/shop core: a person refused core and no saved state is left to go on from",
    ]);
  });

  it("says when a Gitar finding was answered, and whether Gitar closed or kept it", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "pipeline" } as const;
    expect(
      text(
        ev(
          "finding_answered",
          { finding: "Bug: JDK 8", commentId: 7, head: "0123456789abcdef" },
          at,
        ),
      ),
    ).toEqual([
      "acme/shop core: answered Gitar's finding \"Bug: JDK 8\" on 0123456789ab with Tirion's answer; Gitar decides",
    ]);
    expect(text(ev("finding_answer_accepted", { findings: "Bug: JDK 8" }, at))).toEqual([
      'acme/shop core: Gitar closed the answered finding "Bug: JDK 8"; the same patch goes through every gate again',
    ]);
    expect(text(ev("finding_answer_kept", undefined, at))).toEqual([
      "acme/shop core: Gitar kept the answered finding; Tirion gets its reply",
    ]);
    expect(text(ev("finding_answer_failed", { reason: "HTTP 502" }, at))).toEqual([
      "acme/shop core: could not answer Gitar's finding: HTTP 502",
    ]);
    expect(
      text(ev("finding_answer_timeout", { head: "0123456789abcdef", limitMs: 1_800_000 }, at)),
    ).toEqual([
      "acme/shop core: Gitar gave no verdict on the answered finding on 0123456789ab within 30 minutes; the finding counts as kept and Tirion gets one more attempt",
    ]);
    expect(text(ev("finding_answer_timeout", undefined, at))).toEqual([
      "acme/shop core: Gitar gave no verdict on the answered finding; the finding counts as kept and Tirion gets one more attempt",
    ]);
    expect(text(ev("finding_answer_read_failed", { message: "HTTP 502" }, at))).toEqual([
      "acme/shop core: could not read Gitar's threads after the answer (HTTP 502); asked again at the next poll",
    ]);
    expect(text(ev("finding_answer_read_failed", {}, at))).toEqual([
      "acme/shop core: could not read Gitar's threads after the answer (no reason recorded); asked again at the next poll",
    ]);
    expect(plainLines(ev("finding_answer_waits", { unread: "1" }, at), "UTC")).toEqual([]);
  });

  it("says where a module goes on after a crash, and why a saved place was not used", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "pipeline" } as const;
    expect(text(ev("resumed_from_checkpoint", { stage: "gates", attempt: 3 }, at))).toEqual([
      "acme/shop core: goes on at the gates with the patch of attempt 3; nothing before it is done again",
    ]);
    expect(text(ev("resumed_from_checkpoint", { stage: "gates", attempt: 0 }, at))[0]).toContain(
      "the patch of the automatic rewrite",
    );
    expect(text(ev("resumed_from_checkpoint", { stage: "migrate", attempt: 2 }, at))).toEqual([
      "acme/shop core: goes on with the Migrator at attempt 2",
    ]);
    expect(text(ev("resumed_from_checkpoint", { stage: "migrate" }, at))).toEqual([
      "acme/shop core: goes on with the Migrator",
    ]);
    expect(text(ev("checkpoint_not_used", { reason: "it is of another base commit" }, at))).toEqual(
      [
        "acme/shop core: starts from the beginning: the saved place was not used, it is of another base commit",
      ],
    );
    expect(text(ev("checkpoint_not_used", undefined, at))[0]).toContain("no reason recorded");
    expect(text(ev("worktree_started_clean", { removed: 3 }, at))).toEqual([
      "acme/shop core: starts again from the base commit; 3 changed files of the interrupted run were removed",
    ]);
    expect(text(ev("worktree_started_clean", { removed: 1 }, at))[0]).toContain(
      "1 changed file of the interrupted run was removed",
    );
    expect(text(ev("patch_source_unproven", undefined, at))[0]).toContain("release gate applies");
    expect(text(ev("pom_patch_unread", { reason: "git timed out" }, at))).toEqual([
      "acme/shop core: could not read the change of the POM files (git timed out), so the pull request text leaves the version moves out",
    ]);
    expect(text(ev("worktree_reset_failed", { reason: "locked" }, at))[0]).toContain(
      "could not bring the worktree back to the base commit (locked)",
    );
    expect(text(ev("checkpoint_failed", { step: "write", reason: "disk full" }, at))[0]).toContain(
      "could not save its place in the night (disk full)",
    );
    expect(text(ev("checkpoint_failed", { step: "remove" }, at))[0]).toContain("could not remove");
    expect(text(ev("checkpoint_written", { stage: "gates" }, at))).toEqual([]);
  });

  it("says the Migrator gets the refusals of the automatic rewrite, with and without reasons", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "controller" } as const;
    expect(
      text(ev("codemod_refusals_sent", { reasons: ["assertion_removed", "package_failed"] }, at)),
    ).toEqual([
      "acme/shop core: the checks refused the automatic rewrite (assertion_removed, package_failed), so the Migrator gets the evidence and fixes it",
    ]);
    expect(text(ev("codemod_refusals_sent", undefined, at))[0]).toContain("(no reason recorded)");
  });

  it("leaves a shared old-build measurement out", () => {
    const c = { agent: "gatekeeper", module: "core" } as const;
    expect(plainLines(ev("package_before_shared", { module: "core" }, c), "UTC")).toEqual([]);
  });

  it("says the issue is posted when the report files fail, with and without the error", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const c = { agent: "clerk" } as const;
    expect(text(ev("clerk.report_write_failed", { error: "disk full" }, c))).toEqual([
      "the issue is posted, but writing the report files failed: disk full",
    ]);
    expect(text(ev("clerk.report_write_failed", undefined, c))).toEqual([
      "the issue is posted, but writing the report files failed: ?",
    ]);
  });

  it("says the report keeps the night's text when the saved facts cannot be rendered", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const c = { agent: "clerk" } as const;
    expect(text(ev("clerk.report_fallback", { error: "bad facts" }, c))).toEqual([
      "the saved facts could not be rendered, the report keeps the night's text: bad facts",
    ]);
    expect(text(ev("clerk.report_fallback", undefined, c))).toEqual([
      "the saved facts could not be rendered, the report keeps the night's text: ?",
    ]);
  });

  it("says a machine failure charged nothing: a run without a session and a store key not set", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "migrator" } as const;
    expect(text(ev("tirion.no_session", { message: "spawn failed", settledUsd: 0 }, at))).toEqual([
      "acme/shop core: Tirion started but never opened a session, a fault of the machine and not of the module, so it runs again and nothing was charged",
    ]);
    expect(text(ev("tirion.no_session", { settledUsd: 0.25 }, at))[0]).toContain(
      "only the $0.25 Tirion reported was charged",
    );
    const retry = { try: 2, tries: 3, waitMs: 5000, message: "tirion vortex status timed out" };
    expect(text(ev("tirion.vortex_retry", retry, at))).toEqual([
      "acme/shop core: tirion vortex status could not be asked (tirion vortex status timed out), so it is asked again (try 2 of 3) in 5 s",
    ]);
    expect(text(ev("tirion.vortex_retry", {}, at))).toEqual([
      "acme/shop core: tirion vortex status could not be asked (no reason recorded), so it is asked again",
    ]);
    expect(
      text(ev("base_tree_failed", { reason: "git ls-tree failed: object store unreadable" }, at)),
    ).toEqual([
      "acme/shop core: git could not read the module's base commit (git ls-tree failed: object store unreadable), so nothing was measured and the module is tried again",
    ]);
    expect(text(ev("base_tree_failed", undefined, at))[0]).toContain("(no reason recorded)");
    const c = { agent: "controller" } as const;
    expect(
      text(ev("controller.store_key_failed", { message: "key file must have mode 0600" }, c)),
    ).toEqual([
      "the machine could not set up the key of its encrypted stores (key file must have mode 0600), so nothing was started and nothing was charged",
    ]);
    expect(plainLines(ev("controller.store_key", { source: "file" }, c), "UTC")).toEqual([]);
  });

  it("says the crew runs the refused build itself and what it gave", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC").map((l) => l.slice(7 + AGENT_COLUMN + 2));
    const at = { repo: "acme/shop", module: "core", agent: "migrator" } as const;
    expect(text(ev("crew_build_started", { goal: "test" }, at))).toEqual([
      "acme/shop core: Tirion may not run the build, so the crew runs it itself in the worktree, offline",
    ]);
    const done = {
      started: true,
      exitCode: 1,
      durationMs: 42_400,
      tests: 4,
      failures: 1,
      errors: 0,
    };
    expect(text(ev("crew_build_done", done, at))).toEqual([
      "acme/shop core: the crew's own build ended with exit code 1 after 42 seconds, 4 tests run, 1 failed, 0 errors; the result goes to the session",
    ]);
    expect(text(ev("crew_build_done", { started: true, timedOut: true }, at))[0]).toContain(
      "did not finish within its time limit after 0 seconds;",
    );
    expect(
      text(ev("crew_build_done", { started: false, reason: "no JDK is configured" }, at)),
    ).toEqual([
      "acme/shop core: the crew's own build could not start (no JDK is configured); the session is told so",
    ]);
    expect(text(ev("tirion_permission_resume", { resume: 2, maxResumes: 3 }, at))[0]).toContain(
      "continuing the same session with the crew's build result (2 of 3)",
    );
    expect(
      text(ev("tirion_permission_resume", { resume: 1, maxResumes: 3, build: false }, at))[0],
    ).toContain("the crew does not run it and continues the same session without it (1 of 3)");
    expect(text(ev("crew_build_started", { goal: "test", command: "unknown" }, at))).toEqual([
      "acme/shop core: Tirion was refused a command its output does not name, so the crew runs the build itself in the worktree, offline",
    ]);
  });

  it("formats every table entry, with and without data", () => {
    const full = { reason: "r", reasons: ["a", "b"], files: 2, tests: 3 };
    for (const [kind, format] of Object.entries(PLAIN_FORMATTERS)) {
      expect(format(ev(kind)), kind).toBeDefined();
      expect(format(ev(kind, full, { repo: "r", module: "m" })), kind).toBeDefined();
    }
  });
});

describe("night-shift.log", () => {
  it("is written beside night.log, in the time zone of the night", () => {
    const dir = scratchDir("plain-log");
    writeRunTimeZone(dir, "Asia/Tokyo");
    appendEvent(dir, ev("process_killed", {}, { agent: "controller" }), {});
    appendEvent(dir, ev("controller.heartbeat", {}, { agent: "controller" }), {});
    expect(readFileSync(join(dir, "night-shift.log"), "utf8")).toBe(
      `07:04  ${"system".padEnd(AGENT_COLUMN)}  process stopped\n`,
    );
    expect(readFileSync(join(dir, "night.log"), "utf8").split("\n").length).toBe(3);
  });

  it("closes a torn last line from a kill, as night.log does", () => {
    const dir = scratchDir("plain-log");
    appendFileSync(join(dir, "night-shift.log"), "22:04  scout   acme/sh");
    appendEvent(dir, ev("process_killed", {}, { agent: "controller" }), {});
    const lines = readFileSync(join(dir, "night-shift.log"), "utf8").split("\n");
    expect(lines[0]).toBe("22:04  scout   acme/sh");
    expect(lines[1]).toContain("process stopped");
  });

  it("prints a parked module once: the Migrator's event is quiet, the pipeline's is not", () => {
    const text = (e: CrewEvent) => plainLines(e, "UTC");
    const place = { repo: "acme/shop", module: "core" };
    const data = { reason: "same_patch: attempt 2 gave the patch of attempt 1" };
    expect(text(ev("module_parked", data, { ...place, agent: "migrator" }))).toEqual([]);
    expect(text(ev("module_parked", data, { ...place, agent: "controller" }))).toHaveLength(1);
    expect(text(ev("parked", data, { ...place, agent: "controller" }))).toHaveLength(1);
  });

  it("redacts a secret of the environment and a token shape", () => {
    const dir = scratchDir("plain-log");
    const secret = "hunter2-very-secret";
    appendEvent(
      dir,
      ev(
        "module_parked",
        { reason: `failed with ${secret} and ghp_abcdefgh12345678` },
        { repo: "acme/shop", module: "core", agent: "controller" },
      ),
      { SONAR_TOKEN: secret },
    );
    const text = readFileSync(join(dir, "night-shift.log"), "utf8");
    expect(text).toContain("waiting for a person");
    expect(text).not.toContain(secret);
    expect(text).not.toContain("ghp_abcdefgh");
  });
});
