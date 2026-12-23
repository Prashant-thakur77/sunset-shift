import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SandboxRefusal, type SandboxStatus } from "@sunset-shift/challenger";
import type { CommandOptions, CommandResult } from "@sunset-shift/core";
import { sunsetPath } from "@sunset-shift/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sandboxedRunner } from "./release-sandbox.js";

let home: string;
let env: Record<string, string>;
let work: string;
let mvn: string;
let jdk: string;

beforeEach(() => {
  const base = sunsetPath(["tmp"]);
  mkdirSync(base, { recursive: true });
  home = realpathSync(mkdtempSync(join(base, "release-sandbox ")));
  env = { SUNSET_HOME: home, PATH: "/usr/bin" };
  work = join(home, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(home, "release-gate-home"), { recursive: true });
  mkdirSync(join(home, "maven", "bin"), { recursive: true });
  mvn = join(home, "maven", "bin", "mvn");
  writeFileSync(mvn, "#!/usr/bin/env sh\nexit 0\n");
  chmodSync(mvn, 0o755);
  jdk = join(home, "jdk");
  mkdirSync(join(jdk, "bin"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const active: () => Promise<SandboxStatus> = async () => ({ active: true, command: "/x/bwrap" });
const inactive: () => Promise<SandboxStatus> = async () => ({ active: false, reason: "none" });

const ok: CommandResult = { exitCode: 0, stdout: "out", stderr: "", timedOut: false };

const recorder = () => {
  const calls: { file: string; args: readonly string[]; options: CommandOptions }[] = [];
  const run = async (file: string, args: readonly string[], options: CommandOptions) => {
    calls.push({ file, args, options });
    return ok;
  };
  return { calls, run };
};

const check = (extra: readonly string[] = []): string[] => [
  `JAVA_HOME=${jdk}`,
  `PATH=${join(jdk, "bin")}:${join(home, "maven", "bin")}:/usr/bin`,
  `HOME=${join(home, "release-gate-home")}`,
  "mvn",
  "-B",
  ...extra,
  "test",
];

const has = (args: readonly string[], flag: string, path: string): boolean =>
  args.some((a, i) => a === flag && args[i + 1] === path);

describe("sandboxedRunner", () => {
  it("passes the command through when there is no sandbox", async () => {
    const r = recorder();
    const options = { timeoutMs: 5, cwd: work };
    const run = sandboxedRunner({ javaHome: jdk, env, find: inactive }, r.run);
    expect(await run("/usr/bin/env", ["a", "b"], options)).toBe(ok);
    expect(r.calls).toEqual([{ file: "/usr/bin/env", args: ["a", "b"], options }]);
  });

  it("starts bwrap with the worktree, repository and gate home writable", async () => {
    const r = recorder();
    const run = sandboxedRunner({ javaHome: jdk, env, find: active }, r.run);
    const options = { timeoutMs: 1234, cwd: work, maxOutputBytes: 99 };
    const result = await run("/usr/bin/env", check(), options);
    expect(result).toBe(ok);
    const call = r.calls[0];
    expect(call?.file).toBe("/x/bwrap");
    expect(call?.options).toBe(options);
    const args = call?.args ?? [];
    expect(args.slice(0, 3)).toEqual(["--ro-bind", "/", "/"]);
    expect(has(args, "--tmpfs", realpathSync(homedir()))).toBe(true);
    expect(has(args, "--tmpfs", "/tmp")).toBe(true);
    expect(has(args, "--bind", work)).toBe(true);
    expect(has(args, "--bind", join(home, "m2"))).toBe(true);
    expect(has(args, "--bind", join(home, "release-gate-home"))).toBe(true);
    expect(has(args, "--ro-bind", join(home, "maven"))).toBe(true);
    expect(args).toContain(mvn);
    expect(args).not.toContain("mvn");
    expect(args).toContain(`JAVA_HOME=${jdk}`);
    expect(has(args, "--chdir", work)).toBe(true);
  });

  it("takes the local repository from the argument", async () => {
    const r = recorder();
    const repo = join(home, "other-m2");
    const run = sandboxedRunner({ javaHome: jdk, env, find: active }, r.run);
    await run("/usr/bin/env", check([`-Dmaven.repo.local=${repo}`]), { timeoutMs: 1, cwd: work });
    expect(has(r.calls[0]?.args ?? [], "--bind", repo)).toBe(true);
  });

  it("returns exit code 127 and calls nothing for a missing program", async () => {
    const r = recorder();
    const run = sandboxedRunner({ javaHome: jdk, env, find: active }, r.run);
    const missing = await run("/usr/bin/env", [`PATH=${home}/none`, "nomvn", "test"], {
      timeoutMs: 1,
      cwd: work,
    });
    expect(missing.exitCode).toBe(127);
    expect(missing.stdout).toContain("nomvn");
    const none = await run("/usr/bin/env", ["A=b"], { timeoutMs: 1, cwd: work });
    expect(none.exitCode).toBe(127);
    expect(r.calls).toEqual([]);
  });

  it("throws on a refused plan and starts nothing", async () => {
    const r = recorder();
    const run = sandboxedRunner({ javaHome: jdk, env, find: active }, r.run);
    await expect(
      run("/usr/bin/env", check(), { timeoutMs: 1, cwd: "/usr" }),
    ).rejects.toBeInstanceOf(SandboxRefusal);
    expect(r.calls).toEqual([]);
  });

  it("allows a worktree in an allowed root", async () => {
    const r = recorder();
    const other = realpathSync(mkdtempSync(join(sunsetPath(["tmp"]), "root ")));
    try {
      const run = sandboxedRunner(
        { javaHome: jdk, env: { ...env, SUNSET_HOME: other }, find: active, allowedRoots: [home] },
        r.run,
      );
      await run("/usr/bin/env", check(), { timeoutMs: 1, cwd: work });
      expect(r.calls).toHaveLength(1);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});
