import { describe, expect, it } from "vitest";
import {
  invocationProblem,
  MAX_TASK_BYTES,
  SUPERVISOR_GRACE_MS,
  scratchDirOf,
  tirionArgs,
  tirionProfile,
  tirionSandbox,
  workerEnv,
} from "./profile.js";

const base = { prompt: "Migrate core to Java 17", worktree: "/w/a b", timeoutS: 600 };

describe("tirionArgs", () => {
  it("passes the task text as one argument and never builds a shell string", () => {
    expect(tirionArgs(base)).toEqual([
      "--prompt",
      "Migrate core to Java 17",
      "--format",
      "jsonl",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--access",
      "workspace",
      "--timeout",
      "600",
      "--cd",
      "/w/a b",
    ]);
  });

  it("resumes a session and picks a config set", () => {
    const args = tirionArgs({ ...base, resumeSessionId: "sess_1", configSet: "strong" });
    expect(args.slice(0, 2)).toEqual(["--resume", "sess_1"]);
    expect(args.slice(-2)).toEqual(["--config-set", "strong"]);
    const access = args.indexOf("--access");
    expect(args[access + 1]).toBe("workspace");
  });

  it("adds a hooks document after the existing arguments", () => {
    const args = tirionArgs({ ...base, configSet: "strong", hooksConfig: "/h/a b/hooks.json" });
    expect(args.slice(0, -2)).toEqual(tirionArgs({ ...base, configSet: "strong" }));
    expect(args.slice(-2)).toEqual(["--hooks-config", "/h/a b/hooks.json"]);
    expect(tirionArgs(base)).not.toContain("--hooks-config");
  });
});

describe("invocationProblem", () => {
  it("accepts a normal task and refuses oversized, empty or untimed ones", () => {
    expect(invocationProblem(base)).toBeUndefined();
    expect(invocationProblem({ ...base, prompt: "x".repeat(MAX_TASK_BYTES + 1) })).toContain(
      "bytes",
    );
    expect(invocationProblem({ ...base, prompt: "  " })).toContain("empty");
    expect(invocationProblem({ ...base, timeoutS: 0 })).toContain("timeoutS");
  });
});

describe("workerEnv", () => {
  it("keeps only the allowed variables that are set", () => {
    expect(
      workerEnv({
        HOME: "/h",
        PATH: "/bin",
        TMPDIR: "",
        GITHUB_TOKEN: "x",
        SONAR_TOKEN: "y",
        TIRION_VORTEX_TOKEN: "v",
        JAVA8_HOME: "/j8",
      }),
    ).toEqual({ HOME: "/h", PATH: "/bin", TIRION_VORTEX_TOKEN: "v", JAVA8_HOME: "/j8" });
  });
});

describe("tirionProfile", () => {
  it("gives the supervisor more time than Tirion's own timeout", () => {
    const profile = tirionProfile({ ...base, command: "/opt/tirion" }, { PATH: "/bin" });
    expect(profile.command).toBe("/opt/tirion");
    expect(profile.timeoutMs).toBe(600_000 + SUPERVISOR_GRACE_MS);
    expect(profile.env).toEqual({ PATH: "/bin", TMPDIR: "/w/a b/.sunset-tmp" });
    expect(profile.cwd).toBe("/w/a b");
    expect(tirionSandbox("/w").mode).toBe("local");
  });

  it("sets the session cost cap from the invocation, over the host's value", () => {
    const host = { PATH: "/bin", TIRION_SESSION_COST_CAP_USD: "9" };
    const capped = tirionProfile({ ...base, sessionCostCapUsd: 0.066667999 }, host);
    expect(capped.env).toEqual({
      PATH: "/bin",
      TIRION_SESSION_COST_CAP_USD: "0.066667",
      TMPDIR: "/w/a b/.sunset-tmp",
    });
    expect(tirionProfile(base, host).env).toEqual({ ...host, TMPDIR: "/w/a b/.sunset-tmp" });
  });

  it("gives Tirion the scratch folder of its worktree as TMPDIR, over the host's value", () => {
    const profile = tirionProfile(base, { PATH: "/bin", TMPDIR: "/tmp" });
    expect(profile.env?.TMPDIR).toBe("/w/a b/.sunset-tmp");
    expect(scratchDirOf("/w/x")).toBe("/w/x/.sunset-tmp");
  });
});
