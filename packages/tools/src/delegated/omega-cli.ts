/**
 * Runs the `omega` CLI for the delegated-work modules. The CLI is the pinned `@future-agi/omega`
 * file started with Node, never a name looked up on `PATH`. Its environment is an allow-list:
 * `PATH`, a private `HOME` under the night's Omega directory, `OMEGA_NO_UPDATE_CHECK=1` and
 * `GIT_CONFIG_NOSYSTEM=1`. Nothing else of the parent reaches it, so no `OMEGA_*`, `OTEL_*` or
 * `GIT_*` variable can turn on trace export or point git somewhere else. Every call writes only into
 * the Omega directory of the night (`runs/<epoch>/omega/`) or the worktree it is given.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AgentName,
  appendEvent,
  type CommandRunner,
  type EnvSource,
  type JsonObject,
  type OmegaCommand,
  omegaCommand,
  redact as redactWith,
  runCommand,
  SYSTEM_PROGRAM_PATH,
} from "@sunset-shift/core";

/** One minute covers every store command; admission passes its own, longer limit. */
export const OMEGA_TIMEOUT_MS = 60_000;
/** The `--json` answers are records of a few KB; a kit or a patch capture stays below 16 MiB. */
export const OMEGA_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Where the CLI runs and what it may see. */
export interface DelegatedContext {
  epoch: string;
  /** `runs/<epoch>`: events go to its `events.jsonl`. */
  runDir: string;
  /** The Omega stores of the night. Default `<runDir>/omega`. */
  omegaDir?: string;
  /** Read for `PATH` (admission only), secrets to redact and the variables handed to Tirion. */
  env?: EnvSource;
  /** The process runner. Default `runCommand` of core. */
  run?: CommandRunner;
  /** The CLI. Default the pinned package, started with `process.execPath`. */
  cli?: OmegaCommand;
}

/** The store files of one night. */
export interface OmegaStores {
  dir: string;
  home: string;
  delegatedWork: string;
  subagentSessions: string;
  adapters: string;
  mailboxes: string;
  workerRecovery: string;
}

export function omegaStores(ctx: Pick<DelegatedContext, "runDir" | "omegaDir">): OmegaStores {
  const dir = ctx.omegaDir ?? join(ctx.runDir, "omega");
  return {
    dir,
    home: join(dir, "home"),
    delegatedWork: join(dir, "delegated-work.json"),
    subagentSessions: join(dir, "subagent-sessions.json"),
    adapters: join(dir, "delegated-worker-adapters.json"),
    mailboxes: join(dir, "agent-mailboxes.json"),
    workerRecovery: join(dir, "worker-recovery.json"),
  };
}

/**
 * The whole environment of an `omega` call. `path` is the fixed system `PATH` unless the caller
 * hands over another one (admission, whose worker must find `tirion`).
 */
export function omegaChildEnv(
  home: string,
  path: string = SYSTEM_PROGRAM_PATH,
): Record<string, string> {
  return { PATH: path, HOME: home, OMEGA_NO_UPDATE_CHECK: "1", GIT_CONFIG_NOSYSTEM: "1" };
}

export interface OmegaCallOptions {
  timeoutMs?: number;
  /** `PATH` for this call; default the fixed system one. */
  path?: string;
  /** Extra variables, for admission only: the ones named with `--pass-env`. */
  passEnv?: Readonly<Record<string, string>>;
  /** Working directory; default the Omega directory. */
  cwd?: string;
}

export interface OmegaCallResult {
  exitCode: number | null;
  /** Redacted. */
  stdout: string;
  /** Redacted. */
  stderr: string;
  json: JsonObject | undefined;
  timedOut: boolean;
}

/** A call that did not give an answer the caller can use. The message is redacted. */
export class OmegaCliError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
  ) {
    super(message);
    this.name = "OmegaCliError";
  }
}

function parseJson(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return value as JsonObject;
    }
  } catch {
    // not JSON: the caller decides
  }
  return undefined;
}

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";

/**
 * The key the crew's own Omega stores are encrypted with: `OMEGA_STORE_KEY`, else the key file of
 * the crew's Omega home. The CLI runs with a private `HOME`, so without it the CLI could not read the
 * session store `runTirion` wrote. It is handed over in the environment only, never in an argument
 * or a file; `undefined` when the crew has no key yet.
 */
export function crewStoreKey(env: EnvSource): string | undefined {
  const configured = env.OMEGA_STORE_KEY?.trim();
  if (configured !== undefined && configured !== "") return configured;
  const home = env.OMEGA_HOME ?? (env.HOME === undefined ? undefined : join(env.HOME, ".omega"));
  if (home === undefined) return undefined;
  try {
    const text = readFileSync(join(home, "store.key"), "utf8").trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Runs `omega <args>`. Output is redacted before it is returned. */
export async function omega(
  ctx: DelegatedContext,
  args: readonly string[],
  options: OmegaCallOptions = {},
): Promise<OmegaCallResult> {
  const stores = omegaStores(ctx);
  mkdirSync(stores.home, { recursive: true });
  const env = ctx.env ?? process.env;
  const redact = (text: string): string => redactWith(text, env);
  const cli = ctx.cli ?? omegaCommand();
  const run = ctx.run ?? runCommand;
  const key = crewStoreKey(env);
  const result = await run(cli.command, [...cli.args, ...args], {
    timeoutMs: options.timeoutMs ?? OMEGA_TIMEOUT_MS,
    maxOutputBytes: OMEGA_MAX_OUTPUT_BYTES,
    cwd: options.cwd ?? stores.dir,
    replaceEnv: true,
    env: {
      ...options.passEnv,
      ...(key === undefined ? {} : { OMEGA_STORE_KEY: key }),
      ...omegaChildEnv(stores.home, options.path),
    },
  });
  const stdout = redact(result.stdout);
  const stderr = redact(result.stderr);
  return {
    exitCode: result.exitCode,
    stdout,
    stderr,
    json: parseJson(stdout),
    timedOut: result.timedOut,
  };
}

/** Like {@link omega}, but a missing JSON answer is an error naming the subcommand. */
export async function omegaJson(
  ctx: DelegatedContext,
  args: readonly string[],
  options: OmegaCallOptions = {},
): Promise<OmegaCallResult & { json: JsonObject }> {
  const result = await omega(ctx, args, options);
  if (result.json === undefined) {
    const what = result.timedOut ? "timed out" : `exited ${String(result.exitCode)}`;
    throw new OmegaCliError(
      `omega ${args.slice(0, 2).join(" ")} ${what} without JSON: ${firstLine(result.stderr)}`,
      result.exitCode,
    );
  }
  return { ...result, json: result.json };
}

/** Emits one `CrewEvent` into the night's events, redacted by `appendEvent`. */
export function emitter(
  ctx: DelegatedContext,
  agent: AgentName,
  prefix: string,
  base: { repo?: string; module?: string } = {},
): (kind: string, data?: JsonObject) => void {
  return (kind, data = {}) =>
    appendEvent(
      ctx.runDir,
      {
        ts: new Date().toISOString(),
        epoch: ctx.epoch,
        agent,
        kind: `${prefix}.${kind}`,
        ...base,
        data,
      },
      ctx.env ?? process.env,
    );
}

/** A string field of a JSON object, or `undefined`. */
export function str(value: JsonObject | undefined, key: string): string | undefined {
  const v = value?.[key];
  return typeof v === "string" ? v : undefined;
}

/** An object field of a JSON object, or `undefined`. */
export function obj(value: JsonObject | undefined, key: string): JsonObject | undefined {
  const v = value?.[key];
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : undefined;
}
