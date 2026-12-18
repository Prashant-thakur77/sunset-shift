import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sunsetPath } from "../packages/core/src/paths.js";

const SCRIPT = resolve(import.meta.dirname, "supervise.sh");
const EPOCH = "2026-09-22";

let dir: string;

beforeEach(async () => {
  const base = sunsetPath(["tmp"]);
  await mkdir(base, { recursive: true });
  // The name has a space, as the workspace path does.
  dir = await mkdtemp(join(base, "supervise "));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function standIn(body: string): Promise<string> {
  const file = join(dir, "night child.sh");
  await writeFile(file, `#!/usr/bin/env bash\n${body}\n`);
  await chmod(file, 0o755);
  return file;
}

function supervise(cmd: string): ReturnType<typeof spawn> {
  return spawn("bash", [SCRIPT, EPOCH, "--runs-dir", join(dir, "runs")], {
    env: { ...process.env, SUNSET_NIGHT_CMD: cmd, SUNSET_RESTART_DELAY: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function done(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolveExit) => child.on("close", (code) => resolveExit(code)));
}

const logFile = () => join(dir, "runs", EPOCH, "supervise.log");
const lines = (needle: string) =>
  readFileSync(logFile(), "utf8")
    .split("\n")
    .filter((l) => l.includes(needle));

describe("supervise.sh", () => {
  it("restarts a child that crashes twice and then exits 0", async () => {
    const counter = join(dir, "count");
    const cmd = await standIn(
      `n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; if [ $n -le 2 ]; then exit 7; fi; exit 0`,
    );
    const code = await done(supervise(cmd));
    expect(code).toBe(0);
    expect(lines("start:")).toHaveLength(3);
    expect(lines("restart ")).toHaveLength(2);
    expect(lines("exit: code 7")).toHaveLength(2);
    expect(lines("start:")[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z /);
  }, 30_000);

  it("restarts a night that was killed with SIGKILL, and tells the child its pid", async () => {
    const counter = join(dir, "count");
    const seen = join(dir, "supervisor-pid");
    const cmd = await standIn(
      `echo "$SUNSET_SUPERVISOR_PID" > "${seen}"; n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"; if [ $n -eq 1 ]; then kill -9 $$; fi; exit 0`,
    );
    const child = supervise(cmd);
    const code = await done(child);
    expect(code).toBe(0);
    expect(lines("start:")).toHaveLength(2);
    expect(lines("exit: code 137")).toHaveLength(1);
    expect(lines("restart ")).toHaveLength(1);
    expect(Number(readFileSync(seen, "utf8").trim())).toBe(child.pid);
  }, 30_000);

  it("does not restart on exit code 3", async () => {
    const cmd = await standIn("exit 3");
    expect(await done(supervise(cmd))).toBe(3);
    expect(lines("start:")).toHaveLength(1);
  }, 30_000);

  it("stops at the restart limit when the child always crashes", async () => {
    const cmd = await standIn("exit 9");
    const child = supervise(cmd);
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    expect(await done(child)).toBe(1);
    expect(lines("start:")).toHaveLength(6);
    expect(lines("restart ")).toHaveLength(5);
    expect(lines("giving up")).toHaveLength(1);
    expect(stderr).toContain("restarts in 60 minutes");
  }, 60_000);

  it("forwards SIGTERM to the child and ends without a restart", async () => {
    const ready = join(dir, "ready");
    const cmd = await standIn(
      `trap 'exit 143' TERM; touch "${ready}"; while true; do sleep 0.1; done`,
    );
    const child = supervise(cmd);
    const exited = done(child);
    for (let i = 0; i < 200 && !existsSync(ready); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(existsSync(ready)).toBe(true);
    child.kill("SIGTERM");
    expect(await exited).toBe(143);
    expect(lines("start:")).toHaveLength(1);
    expect(lines("restart ")).toHaveLength(0);
    expect(lines("stopped by signal")).toHaveLength(1);
  }, 30_000);
});
