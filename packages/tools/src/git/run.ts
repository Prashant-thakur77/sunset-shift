/**
 * The one place that starts git. The program is the system `git` found by `systemProgram`, the
 * `PATH` is the fixed system one, hooks and fsmonitor are switched off, and the file protocol is
 * refused unless a test allows local paths. Git never prompts and never reads the system config.
 * A token for a private clone is passed through `GIT_CONFIG_*` environment variables as an
 * `http.extraHeader`; it is never in a URL or in the arguments.
 */
import { execFile } from "node:child_process";
import { type EnvSource, redact, SYSTEM_PROGRAM_PATH, systemProgram } from "@sunset-shift/core";

export interface GitResult {
  stdout: string;
  stderr: string;
}

export interface GitCall {
  args: readonly string[];
  cwd?: string;
  /** Extra environment for this call. The fixed `PATH` and the safety variables win over it. */
  env?: Readonly<Record<string, string>>;
}

/** Runs git; tests inject a fake. */
export type GitRunner = (call: GitCall) => Promise<GitResult>;

/**
 * A clone or fetch of a big repository (145 MB and more) takes minutes; every other call takes
 * seconds. Ten minutes: a clone or a fetch is stopped there, other calls keep their own limit.
 */
export const CLONE_TIMEOUT_MS = 10 * 60_000;
/** The subcommands that move a repository over the network and get {@link CLONE_TIMEOUT_MS}. */
const TRANSFER_SUBCOMMANDS: ReadonlySet<string> = new Set(["clone", "fetch"]);
/** One minute covers a cold cache on a big worktree. */
export const GIT_TIMEOUT_MS = 60_000;
/** A status listing of a large worktree stays below 16 MiB; `rev-parse` prints a line. */
export const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/** No hooks and no fsmonitor command, whatever the repository's own config says. */
export const GIT_SAFE_ARGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
] as const;

const NO_LOCAL_PROTOCOL = ["-c", "protocol.file.allow=never"] as const;

/**
 * The environment of a git call: the fixed system `PATH`, `HOME` from `source`, no prompts, no
 * system config, and the token header when a token is given.
 */
export function gitEnv(
  source: EnvSource = process.env,
  token?: string,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = { ...extra };
  const home = source.HOME;
  if (home !== undefined && home !== "") env.HOME = home;
  if (token !== undefined && token !== "") {
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.extraHeader";
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  }
  env.PATH = SYSTEM_PROGRAM_PATH;
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  return env;
}

export interface GitRunnerOptions {
  /** Allow `file://` and local-path clones. Tests only. */
  allowLocal?: boolean;
  /** Default {@link GIT_TIMEOUT_MS}. Not for `clone` and `fetch`: see `transferTimeoutMs`. */
  timeoutMs?: number;
  /** Limit of `clone` and `fetch`. Default {@link CLONE_TIMEOUT_MS}, or `timeoutMs` when longer. */
  transferTimeoutMs?: number;
  /** Default {@link GIT_MAX_BUFFER}. */
  maxBuffer?: number;
  /** Environment read for `HOME` and the token. Default `process.env`. */
  env?: EnvSource;
  /** Names an environment variable holding a token. Its value is never in an argument. */
  tokenVariable?: string;
  /**
   * How git's output is decoded. Default `utf8`. `latin1` maps every byte to one code unit, so a
   * blob that is not UTF-8 comes back unchanged with `Buffer.from(text, "latin1")`.
   */
  encoding?: "utf8" | "latin1";
}

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";

/**
 * The git subcommand of `args`: the first argument that is not an option, skipping the value of a
 * leading `-c` or `-C`. "git" when there is none.
 */
export function gitSubcommand(args: readonly string[]): string {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "-c" || arg === "-C") {
      i++;
      continue;
    }
    if (!arg.startsWith("-")) return arg;
  }
  return "git";
}

/** The time limit of a call with `args`: transfers get the longer one. */
export function gitTimeoutMs(
  args: readonly string[],
  options: Pick<GitRunnerOptions, "timeoutMs" | "transferTimeoutMs"> = {},
): number {
  const plain = options.timeoutMs ?? GIT_TIMEOUT_MS;
  if (!TRANSFER_SUBCOMMANDS.has(gitSubcommand(args))) return plain;
  return options.transferTimeoutMs ?? Math.max(CLONE_TIMEOUT_MS, plain);
}

/** How a git call failed when git did not end it itself. */
export type GitFailure = "timeout" | "buffer";

/** A failed git call. `exitCode` is set only when git itself ran and exited with that code. */
export class GitError extends Error {
  constructor(
    message: string,
    readonly exitCode?: number,
    /** `timeout`: stopped at its time limit; `buffer`: its output passed the buffer limit. */
    readonly failure?: GitFailure,
  ) {
    super(message);
    this.name = "GitError";
  }
}

/**
 * Lower-case pieces of git's text when the network failed, not the repository or the command:
 * plain substrings, no pattern.
 */
const NETWORK_TEXTS: readonly string[] = [
  "could not resolve host",
  "failed to connect",
  "connection timed out",
  "connection reset",
  "connection refused",
  "operation timed out",
  "network is unreachable",
  "early eof",
  "rpc failed",
  "the remote end hung up unexpectedly",
  "unexpected disconnect",
  "gnutls",
  "ssl_read",
  "tls connection",
  "http/2 stream",
  "returned error: 5",
];

/** Whether a git failure is one a second try can cure: the time limit or the network. */
export function isTransientGitError(error: unknown): boolean {
  if (!(error instanceof GitError)) return false;
  if (error.failure === "timeout") return true;
  const text = error.message.toLowerCase();
  return NETWORK_TEXTS.some((piece) => text.includes(piece));
}

/** Why Node ended the call, when it did: the buffer limit has its own code, else a kill on time. */
function failureOf(error: {
  code?: unknown;
  killed?: boolean | undefined;
}): GitFailure | undefined {
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "buffer";
  return error.killed === true ? "timeout" : undefined;
}

/** A time limit as people read it: whole minutes, else seconds, else milliseconds. */
export function formatLimit(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) {
    const min = ms / 60_000;
    return `${min} minute${min === 1 ? "" : "s"}`;
  }
  if (ms >= 1000 && ms % 1000 === 0) return `${ms / 1000} s`;
  return `${ms} ms`;
}

/** The real runner. Every call has a timeout and a buffer limit. */
export function createGitRunner(options: GitRunnerOptions = {}): GitRunner {
  const source = options.env ?? process.env;
  const config = options.allowLocal === true ? [] : NO_LOCAL_PROTOCOL;
  return ({ args, cwd, env: extra }) =>
    new Promise((resolvePromise, reject) => {
      const token = options.tokenVariable === undefined ? undefined : source[options.tokenVariable];
      const timeout = gitTimeoutMs(args, options);
      execFile(
        systemProgram("git"),
        [...GIT_SAFE_ARGS, ...config, ...args],
        {
          ...(cwd === undefined ? {} : { cwd }),
          env: gitEnv(source, token, extra),
          timeout,
          maxBuffer: options.maxBuffer ?? GIT_MAX_BUFFER,
          encoding: options.encoding ?? "utf8",
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolvePromise({ stdout, stderr });
            return;
          }
          // The message names the git subcommand only: arguments may hold a URL.
          const sub = gitSubcommand(args);
          // Git's text can hold a URL with credentials: it is redacted before it is kept.
          const text = redact(firstLine(stderr) || firstLine(error.message), source);
          // A timeout or a buffer overflow has no exit code of git's own: `killed` or a string code.
          const exitCode =
            typeof error.code === "number" && error.killed !== true ? error.code : undefined;
          const failure = failureOf(error);
          const said =
            failure === "timeout"
              ? `time limit of ${formatLimit(timeout)} reached${text === "" ? "" : ` (${text})`}`
              : text;
          reject(new GitError(`git ${sub} failed: ${said}`, exitCode, failure));
        },
      );
    });
}
