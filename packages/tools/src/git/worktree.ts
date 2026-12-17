/**
 * Clones and worktrees under `SUNSET_HOME`. A clone is made in `<name>.partial` and renamed when
 * git has finished, so a kill leaves either no clone or a complete one; a leftover `.partial` is
 * removed on the next run. One worktree per module and attempt, with a record of its base commit
 * next to it. A worktree that is dirty, half made or on another commit after a crash is removed and
 * created again at the recorded base commit.
 *
 * Git is called with an argument array, `GIT_TERMINAL_PROMPT=0`, a timeout and a buffer limit. A
 * token for a private clone is passed through `GIT_CONFIG_*` environment variables as an
 * `http.extraHeader`; it is never in a URL or in the arguments.
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type CrewEvent, type EnvSource, sunsetPath } from "@sunset-shift/core";

export interface GitResult {
  stdout: string;
  stderr: string;
}

export interface GitCall {
  args: readonly string[];
  cwd?: string;
  /** Extra environment for this call, for example the token header. */
  env?: Readonly<Record<string, string>>;
}

/** Runs git; tests inject a fake. */
export type GitRunner = (call: GitCall) => Promise<GitResult>;

/** A clone of a big repository can take minutes; every other call takes seconds. */
export const CLONE_TIMEOUT_MS = 10 * 60_000;
export const GIT_TIMEOUT_MS = 60_000;
/** `git status --porcelain` and `rev-parse` print little; 8 MiB is far above any real answer. */
const GIT_MAX_BUFFER = 8 * 1024 * 1024;

const SAFE_CONFIG = ["-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=never"];
const SAFE_CONFIG_LOCAL = ["-c", "core.hooksPath=/dev/null"];

export interface GitRunnerOptions {
  /** Allow `file://` and local-path clones. Tests only. */
  allowLocal?: boolean;
  timeoutMs?: number;
  /** Environment read for `GIT_TOKEN`. */
  env?: EnvSource;
}

/**
 * The real runner. `tokenVariable` names an environment variable holding a token; its value goes
 * into `http.extraHeader` through `GIT_CONFIG_*`, never into the arguments.
 */
export function createGitRunner(
  options: GitRunnerOptions & { tokenVariable?: string } = {},
): GitRunner {
  const env = options.env ?? process.env;
  return ({ args, cwd, env: extra }) =>
    new Promise((resolvePromise, reject) => {
      const childEnv: Record<string, string> = {};
      for (const key of ["PATH", "HOME", "LANG", "LC_ALL", "SUNSET_HOME"]) {
        const value = env[key];
        if (value !== undefined) childEnv[key] = value;
      }
      childEnv.GIT_TERMINAL_PROMPT = "0";
      const token = options.tokenVariable === undefined ? undefined : env[options.tokenVariable];
      if (token !== undefined && token !== "") {
        childEnv.GIT_CONFIG_COUNT = "1";
        childEnv.GIT_CONFIG_KEY_0 = "http.extraHeader";
        childEnv.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
      }
      Object.assign(childEnv, extra);
      const config = options.allowLocal === true ? SAFE_CONFIG_LOCAL : SAFE_CONFIG;
      execFile(
        "git",
        [...config, ...args],
        {
          cwd,
          env: childEnv,
          timeout: options.timeoutMs ?? GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error === null) {
            resolvePromise({ stdout, stderr });
            return;
          }
          // The message names the git subcommand only: arguments may hold a URL.
          const sub = args.find((a) => !a.startsWith("-")) ?? "git";
          reject(
            new Error(`git ${sub} failed: ${firstLine(stderr) || error.message.split("\n")[0]}`),
          );
        },
      );
    });
}

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";

const NAME = /^[A-Za-z0-9_.-]+$/;
const COMMIT = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

function checkName(label: string, value: string): void {
  if (!NAME.test(value) || value === "." || value === "..")
    throw new Error(`${label} must match [A-Za-z0-9_.-]+ and not be . or ..`);
}

export interface WorktreeOptions {
  run: GitRunner;
  /** Default: the process environment. */
  env?: EnvSource;
  /** Receives one event per step and per failure. */
  emit?: (event: Omit<CrewEvent, "ts" | "epoch" | "agent">) => void;
}

const emitter =
  (options: WorktreeOptions) =>
  (
    kind: string,
    data: Record<string, string | number>,
    repo?: string,
    module?: string,
    attempt?: number,
  ) =>
    options.emit?.({
      kind,
      ...(repo === undefined ? {} : { repo }),
      ...(module === undefined ? {} : { module }),
      ...(attempt === undefined ? {} : { attempt }),
      data,
    });

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Where the clone of `name` lives. */
export const clonePath = (name: string, env?: EnvSource): string =>
  sunsetPath(["clones", name], env);

/**
 * Clones `url` into `SUNSET_HOME/clones/<name>`. An existing complete clone is kept (and fetched
 * when `refresh` is set). A `.partial` directory left by a killed run is removed first.
 */
export async function ensureClone(
  input: { name: string; url: string; refresh?: boolean },
  options: WorktreeOptions,
): Promise<string> {
  checkName("clone name", input.name);
  const target = clonePath(input.name, options.env);
  const partial = `${target}.partial`;
  const emit = emitter(options);
  try {
    if (await isDirectory(target)) {
      if (input.refresh === true) {
        await options.run({ args: ["fetch", "--prune", "origin"], cwd: target, env: {} });
        emit("clone_refreshed", {}, input.name);
      } else emit("clone_reused", {}, input.name);
      return target;
    }
    if (await isDirectory(partial)) {
      await rm(partial, { recursive: true, force: true });
      emit("clone_partial_removed", {}, input.name);
    }
    await mkdir(dirname(target), { recursive: true });
    // `--` ends options so a URL can never be read as one.
    await options.run({ args: ["clone", "--quiet", "--", input.url, partial] });
    await rename(partial, target);
    emit("clone_done", {}, input.name);
    return target;
  } catch (error) {
    emit(
      "clone_failed",
      { message: error instanceof Error ? error.message : String(error) },
      input.name,
    );
    throw error;
  }
}

/** Full commit id of `ref` in `clone`. */
export async function resolveCommit(clone: string, ref: string, run: GitRunner): Promise<string> {
  if (ref.startsWith("-")) throw new Error("ref must not start with '-'");
  const { stdout } = await run({ args: ["rev-parse", "--verify", `${ref}^{commit}`], cwd: clone });
  const id = stdout.trim();
  if (!COMMIT.test(id)) throw new Error("git rev-parse did not answer a commit id");
  return id;
}

export interface WorktreeRequest {
  repo: string;
  module: string;
  attempt: number;
  /** Full commit id the worktree starts at. A record from an earlier run wins. */
  baseCommit: string;
}

export interface Worktree {
  path: string;
  baseCommit: string;
  /** True when a worktree of an earlier run was removed and made again. */
  recreated: boolean;
}

interface Record_ {
  baseCommit: string;
  state: "creating" | "ready";
}

async function readRecord(path: string): Promise<Record_ | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (
      typeof value === "object" &&
      value !== null &&
      typeof (value as Record_).baseCommit === "string" &&
      COMMIT.test((value as Record_).baseCommit) &&
      ((value as Record_).state === "creating" || (value as Record_).state === "ready")
    )
      return { baseCommit: (value as Record_).baseCommit, state: (value as Record_).state };
  } catch {
    // missing or torn record: treated as no record
  }
  return undefined;
}

async function writeRecord(path: string, record: Record_): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(record));
  await rename(tmp, path);
}

/** Creates, reuses or recreates the worktree of one module and attempt. */
export async function prepareWorktree(
  clone: string,
  request: WorktreeRequest,
  options: WorktreeOptions,
): Promise<Worktree> {
  checkName("repo", request.repo);
  checkName("module", request.module);
  if (!Number.isInteger(request.attempt) || request.attempt < 1)
    throw new Error("attempt must be a positive integer");
  if (!COMMIT.test(request.baseCommit)) throw new Error("baseCommit must be a full commit id");
  const emit = emitter(options);
  const base = sunsetPath(["worktrees", request.repo], options.env);
  const path = join(base, `${request.module}-${request.attempt}`);
  const recordPath = `${path}.json`;
  const where = [request.repo, request.module, request.attempt] as const;
  try {
    await mkdir(base, { recursive: true });
    const record = await readRecord(recordPath);
    const baseCommit = record?.baseCommit ?? request.baseCommit;
    let recreated = false;
    if (await isDirectory(path)) {
      let healthy = false;
      if (record?.state === "ready") {
        try {
          const status = await options.run({
            args: ["status", "--porcelain", "--untracked-files=all"],
            cwd: path,
          });
          const head = await options.run({ args: ["rev-parse", "HEAD"], cwd: path });
          healthy = status.stdout.trim() === "" && head.stdout.trim() === baseCommit;
        } catch {
          healthy = false;
        }
      }
      if (healthy) {
        emit("worktree_reused", { path }, ...where);
        return { path, baseCommit, recreated: false };
      }
      await removeWorktree(clone, path, options.run);
      recreated = true;
      emit("worktree_removed", { reason: "dirty or half made" }, ...where);
    } else {
      // A registration without a directory is pruned so the path can be used again.
      await options.run({ args: ["worktree", "prune"], cwd: clone });
    }
    await writeRecord(recordPath, { baseCommit, state: "creating" });
    await options.run({
      args: ["worktree", "add", "--detach", "--", path, baseCommit],
      cwd: clone,
    });
    await writeRecord(recordPath, { baseCommit, state: "ready" });
    emit("worktree_created", { path, baseCommit }, ...where);
    return { path, baseCommit, recreated };
  } catch (error) {
    emit(
      "worktree_failed",
      { message: error instanceof Error ? error.message : String(error) },
      ...where,
    );
    throw error;
  }
}

/** Removes a worktree directory and its registration. */
export async function removeWorktree(clone: string, path: string, run: GitRunner): Promise<void> {
  try {
    await run({ args: ["worktree", "remove", "--force", "--", path], cwd: clone });
  } catch {
    // not registered, or half made: the directory is removed below
  }
  await rm(path, { recursive: true, force: true });
  await run({ args: ["worktree", "prune"], cwd: clone });
}
