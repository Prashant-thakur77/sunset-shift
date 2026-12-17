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

/** A clone of a big repository can take minutes; every other call takes seconds. */
export const CLONE_TIMEOUT_MS = 10 * 60_000;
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
  /** Default {@link GIT_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Default {@link GIT_MAX_BUFFER}. */
  maxBuffer?: number;
  /** Environment read for `HOME` and the token. Default `process.env`. */
  env?: EnvSource;
  /** Names an environment variable holding a token. Its value is never in an argument. */
  tokenVariable?: string;
}

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";

/** A failed git call. `exitCode` is set only when git itself ran and exited with that code. */
export class GitError extends Error {
  constructor(
    message: string,
    readonly exitCode?: number,
  ) {
    super(message);
    this.name = "GitError";
  }
}

/** The real runner. Every call has a timeout and a buffer limit. */
export function createGitRunner(options: GitRunnerOptions = {}): GitRunner {
  const source = options.env ?? process.env;
  const config = options.allowLocal === true ? [] : NO_LOCAL_PROTOCOL;
  return ({ args, cwd, env: extra }) =>
    new Promise((resolvePromise, reject) => {
      const token = options.tokenVariable === undefined ? undefined : source[options.tokenVariable];
      execFile(
        systemProgram("git"),
        [...GIT_SAFE_ARGS, ...config, ...args],
        {
          ...(cwd === undefined ? {} : { cwd }),
          env: gitEnv(source, token, extra),
          timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
          maxBuffer: options.maxBuffer ?? GIT_MAX_BUFFER,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolvePromise({ stdout, stderr });
            return;
          }
          // The message names the git subcommand only: arguments may hold a URL.
          const sub = args.find((a) => !a.startsWith("-")) ?? "git";
          // Git's text can hold a URL with credentials: it is redacted before it is kept.
          const text = redact(firstLine(stderr) || firstLine(error.message), source);
          // A timeout or a buffer overflow has no exit code of git's own: `killed` or a string code.
          const exitCode =
            typeof error.code === "number" && error.killed !== true ? error.code : undefined;
          reject(new GitError(`git ${sub} failed: ${text}`, exitCode));
        },
      );
    });
}
