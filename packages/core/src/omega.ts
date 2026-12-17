import { type SpawnSyncOptionsWithStringEncoding, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { EnvSource } from "./paths.js";

export interface OmegaCommand {
  command: string;
  args: string[];
}

/**
 * The `omega` CLI: the pinned `@future-agi/omega` package when it is installed, else `omega` on PATH.
 */
export function omegaCommand(from: string = import.meta.url): OmegaCommand {
  const require = createRequire(from);
  for (const base of require.resolve.paths("@future-agi/omega") ?? []) {
    const manifest = join(base, "@future-agi", "omega", "package.json");
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8")) as {
      bin?: string | Record<string, string>;
    };
    const bin =
      typeof pkg.bin === "string" ? pkg.bin : (pkg.bin?.omega ?? Object.values(pkg.bin ?? {})[0]);
    if (bin !== undefined)
      return { command: process.execPath, args: [join(dirname(manifest), bin)] };
  }
  return { command: "omega", args: [] };
}

/**
 * The environment the CLI runs with: its own home, no update check, and none of the variables that
 * would turn on trace export (`OMEGA_*` apart from the store key, `OTEL_*`, `FI_*`).
 */
export function omegaEnv(env: EnvSource, home: string): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (/^(OTEL_|FI_)/.test(name)) continue;
    if (name.startsWith("OMEGA_") && name !== "OMEGA_STORE_KEY") continue;
    kept[name] = value;
  }
  return {
    ...kept,
    HOME: home,
    OMEGA_HOME: join(home, ".omega"),
    OMEGA_NO_UPDATE_CHECK: "1",
  };
}

export interface OmegaRun {
  status: number | null;
  stdout: string;
  stderr: string;
  json: unknown;
  /** True when the time limit stopped the process (only reported with `returnOnTimeout`). */
  timedOut: boolean;
}

export interface OmegaRunOptions {
  cwd: string;
  /** The CLI's own home directory, under `SUNSET_HOME`. */
  home: string;
  env?: EnvSource;
  /** Time limit in ms; omitted means 120 s. Never zero: a non-positive value is an error. */
  timeoutMs?: number;
  /** Return `timedOut: true` instead of throwing when the limit stops the process. */
  returnOnTimeout?: boolean;
  command?: OmegaCommand;
}

/** Runs the CLI with an argument array, never through a shell. */
export function runOmega(args: readonly string[], options: OmegaRunOptions): OmegaRun {
  mkdirSync(options.home, { recursive: true });
  if (options.timeoutMs !== undefined && !(options.timeoutMs > 0)) {
    throw new Error(`omega ${args[0] ?? ""}: timeoutMs must be a positive number of ms`);
  }
  const cli = options.command ?? omegaCommand();
  // Node honours `detached` in spawnSync, but its typings omit it.
  const spawnOptions: SpawnSyncOptionsWithStringEncoding & { detached: boolean } = {
    cwd: options.cwd,
    env: omegaEnv(options.env ?? process.env, options.home),
    encoding: "utf8",
    // 120 s suits the short commands; the worker drain passes the time left in the night window.
    timeout: options.timeoutMs ?? 120_000,
    // SIGKILL cannot be caught or ignored, so a hung process is gone when spawnSync returns.
    killSignal: "SIGKILL",
    // Own process group, so the whole group can be killed after a timeout.
    detached: true,
    // A worker report over 10 runs can pass the 1 MiB default; 64 MiB bounds memory yet fits any report.
    maxBuffer: 64 * 1024 * 1024,
  };
  const run = spawnSync(cli.command, [...cli.args, ...args], spawnOptions);
  const timedOut =
    run.error !== undefined && (run.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
  if (timedOut && run.pid !== undefined && run.pid > 0) {
    try {
      // Children that stayed in the worker's group die with it; none outlives the lease.
      process.kill(-run.pid, "SIGKILL");
    } catch {
      // the group is already gone (ESRCH)
    }
  }
  if (timedOut && options.returnOnTimeout === true) {
    return { status: null, stdout: run.stdout, stderr: run.stderr, json: undefined, timedOut };
  }
  if (run.error !== undefined) {
    throw new Error(`omega ${args[0] ?? ""} could not start: ${run.error.message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(run.stdout);
  } catch {
    json = undefined;
  }
  return { status: run.status, stdout: run.stdout, stderr: run.stderr, json, timedOut: false };
}
