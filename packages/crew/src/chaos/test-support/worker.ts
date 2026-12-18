/**
 * The Tirion stand-in as a child process of a fixture night. Any non-zero exit, any signal and any
 * spawn error means the worker is dead, whether or not it was told to hang. Test support only.
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendEvent } from "@sunset-shift/core";
import { EPOCH } from "../../test-support/night.js";

const FAKE_TIRION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../tools/src/tirion/test-support/fake-tirion.mjs",
);
/** The stand-in hangs for 20 s at most, so a worker still alive after a minute is a bug. */
const WORKER_TIMEOUT_MS = 60_000;

/** Exit code of a crew that lost its worker; the parent starts the night again. */
export const WORKER_DIED_EXIT = 75;

export interface WorkerConfig {
  home: string;
}

export interface WorkerHooks {
  say: (line: string) => void;
  /** Called once when the worker is dead. The default prints `tirion-died` and exits 75. */
  onDied?: (reason: string) => void;
  /** Test seams: another program, or another stand-in scenario. */
  command?: string;
  prompt?: string;
}

export function runWorker(config: WorkerConfig, hang: boolean, hooks: WorkerHooks): Promise<void> {
  const dir = join(config.home, "chaos-tirion");
  const worktree = join(dir, "worktrees", "w");
  mkdirSync(worktree, { recursive: true });
  const event = (kind: string, data: Record<string, string | number | null>): void =>
    appendEvent(dir, { ts: new Date().toISOString(), epoch: EPOCH, agent: "codemod", kind, data });
  const died = (reason: string): void => {
    event("chaos.worker.died", { reason, hang: hang ? 1 : 0 });
    if (hooks.onDied !== undefined) {
      hooks.onDied(reason);
      return;
    }
    hooks.say("tirion-died");
    process.exit(WORKER_DIED_EXIT);
  };
  const prompt = hooks.prompt ?? (hang ? "hang-after-header" : "patched");
  const child = spawn(
    hooks.command ?? process.execPath,
    [FAKE_TIRION, "--prompt", prompt, "--cd", worktree],
    { stdio: "ignore", timeout: WORKER_TIMEOUT_MS },
  );
  hooks.say(`tirion ${child.pid}`);
  return new Promise((done) => {
    let settled = false;
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      died(`spawn error: ${error.message}`);
      done();
    });
    child.once("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      if (signal !== null || code !== 0) {
        // The worker died under us: the crew gives up the night and is started again.
        died(signal !== null ? `signal ${signal}` : `exit ${String(code)}`);
      }
      done();
    });
  });
}
