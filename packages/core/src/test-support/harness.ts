import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createSqliteSideEffectLedger } from "@future-agi/omega-core/harness-os-society-scheduler";
import { durablePaths } from "../durable.js";
import { type CrewContext, EffectClaims } from "../effect.js";
import { sunsetPath } from "../paths.js";
import type { AgentName } from "../types.js";

/** Lets a test call `openDurable` again in the same process. */
export { resetToolJournalDefaultsForTests } from "@future-agi/omega-core/testing";

export const SUPPORT_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SUPPORT_DIR, "..", "..", "..", "..");

/** A fresh directory under `SUNSET_HOME`, with a space in its name. */
export function scratchDir(prefix: string): string {
  const base = sunsetPath(["tests"]);
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `${prefix} `));
}

/** Test limit, in ms, for a test that starts a few Node processes: on slow CI each takes 13 to 26 s. */
export const CHILD_PROCESS_TEST_TIMEOUT_MS = 120_000;
/** Test limit, in ms, for the kill tests, which start a child, kill it and start another. */
export const KILL_TEST_TIMEOUT_MS = 180_000;

const live = new Set<ChildProcess>();

/** Runs a TypeScript file under tsx in a child process. Arguments are an array; no shell. */
export function spawnTs(
  file: string,
  args: readonly string[],
  env: Record<string, string> = {},
): ChildProcess {
  const child = spawn(process.execPath, ["--import", "tsx", resolve(SUPPORT_DIR, file), ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  live.add(child);
  child.once("exit", () => live.delete(child));
  return child;
}

/** Kills every child still running. Call it in `afterAll`. */
export function killAll(): void {
  for (const child of live) child.kill("SIGKILL");
  live.clear();
}

export interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export function waitExit(child: ChildProcess): Promise<Exit> {
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  child.stdin?.end();
  return new Promise((done) => {
    child.once("close", (code, signal) => done({ code, signal, stdout, stderr }));
  });
}

/**
 * Resolves once the child's stdout has shown `text`, even when it arrives in several chunks.
 * Rejects at once if the child closes first, naming its exit code or signal and its stderr.
 */
export function waitForLine(child: ChildProcess, text: string): Promise<void> {
  return new Promise((done, fail) => {
    let stdout = "";
    let stderr = "";
    const onOut = (chunk: Buffer): void => {
      stdout += chunk.toString("utf8");
      if (stdout.includes(text)) {
        cleanup();
        done();
      }
    };
    const onErr = (chunk: Buffer): void => {
      stderr += chunk.toString("utf8");
    };
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      cleanup();
      fail(
        new Error(
          `child exited before printing "${text}": code ${String(code)}, signal ${String(signal)}, stderr: ${stderr}`,
        ),
      );
    };
    const cleanup = (): void => {
      child.stdout?.off("data", onOut);
      child.stderr?.off("data", onErr);
      child.off("close", onClose);
    };
    child.stdout?.on("data", onOut);
    child.stderr?.on("data", onErr);
    child.once("close", onClose);
  });
}

export interface Remote {
  port: number;
  log: string;
  stop(): Promise<void>;
  posts(key: string): number;
}

/**
 * Parses the complete lines of the remote's request log. Text after the last newline may be a
 * write still in progress, so it is ignored. A complete line that is not JSON throws.
 */
export function parseCompleteLines(text: string): { method: string; key: string }[] {
  const end = text.lastIndexOf("\n");
  if (end < 0) return [];
  return text
    .slice(0, end)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { method: string; key: string });
}

/** Starts the fake remote in its own process. */
export async function startRemote(dir: string, lagMs: number): Promise<Remote> {
  const log = join(dir, "remote-requests.jsonl");
  const child = spawnTs("fake-remote.ts", [log, String(lagMs)]);
  const port = await new Promise<number>((done, fail) => {
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
      const line = out.split("\n")[0];
      if (out.includes("\n") && line !== undefined)
        done((JSON.parse(line) as { port: number }).port);
    });
    child.once("exit", () => fail(new Error("fake remote exited before listening")));
  });
  return {
    port,
    log,
    posts(key) {
      let text = "";
      try {
        text = readFileSync(log, "utf8");
      } catch {
        return 0;
      }
      return parseCompleteLines(text).filter(
        (entry) => entry.method === "POST" && entry.key === key,
      ).length;
    },
    stop() {
      return new Promise((done) => {
        if (child.exitCode !== null || child.signalCode !== null) return done();
        child.once("exit", () => done());
        child.stdin?.end();
      });
    },
  };
}

/** Client side of the fake remote, used inside the child processes. */
export async function remoteWrite(
  port: number,
  key: string,
  step: string,
): Promise<{ id: string; key: string; step: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/writes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key, step }),
  });
  if (response.status !== 201) throw new Error(`remote write failed: ${response.status}`);
  return (await response.json()) as { id: string; key: string; step: string };
}

export async function remoteRead(
  port: number,
  key: string,
): Promise<{ id: string; key: string; step: string } | undefined> {
  const response = await fetch(`http://127.0.0.1:${port}/writes/${encodeURIComponent(key)}`);
  if (response.status === 404) return undefined;
  if (response.status !== 200) throw new Error(`remote read failed: ${response.status}`);
  return (await response.json()) as { id: string; key: string; step: string };
}

/** An effect context over fresh claim and ledger files in `stateDir`; call `close` when done. */
export function openCrew(
  stateDir: string,
  runDir: string,
  epoch: string,
  agent: AgentName = "clerk",
): CrewContext & { close(): void } {
  mkdirSync(stateDir, { recursive: true });
  const paths = durablePaths(stateDir);
  const ledger = createSqliteSideEffectLedger({ databasePath: paths.ledger });
  const claims = new EffectClaims(paths.claims);
  return {
    epoch,
    agent,
    runDir,
    ledger,
    claims,
    close() {
      claims.close();
      ledger.close();
    },
  };
}
