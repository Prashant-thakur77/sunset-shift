/**
 * Clones and worktrees under `SUNSET_HOME`. A clone is made in `<name>.partial` and renamed when
 * git has finished, so a kill leaves either no clone or a complete one; a leftover `.partial` is
 * removed on the next run. One worktree per module and attempt, with a record of its base commit
 * next to it. A worktree that is dirty or half made after a crash is removed and created again (unless
 * the caller asks to keep it); one recorded at another base commit than the caller asks for is made
 * again at the requested one unless the work goes on from it (see `WorktreeRequest.baseCommit`).
 *
 * Git is called through the runner of `./run.ts`. With `onDirty: "keep"` a worktree that holds
 * the work of a resumable session is returned as it is instead of being made again.
 */
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  assertCloneInHome,
  assertWorktreeInHome,
  type CrewEvent,
  type EnvSource,
  MAVEN_LOCAL_DIR,
  moduleSlug,
  SCRATCH_DIR,
  sunsetPath,
} from "@sunset-shift/core";
import { GitError, type GitRunner, isTransientGitError } from "./run.js";

/**
 * The `info/exclude` line older runs wrote for Maven's build output: a `target` folder at any depth,
 * which also hid sources in a Java package named `target`. It is removed when the exclude is written.
 */
export const LEGACY_TARGET_EXCLUDE = "target/";
/** First and last line of the block of build output paths the crew keeps in `info/exclude`. */
export const BUILD_OUTPUT_BEGIN = "# sunset-shift build output: begin";
export const BUILD_OUTPUT_END = "# sunset-shift build output: end";
/** Directories never searched for Maven modules: VCS data, dependencies, sources, crew folders. */
const NOT_MODULE_TREES: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "src",
  MAVEN_LOCAL_DIR,
  SCRATCH_DIR,
]);

/**
 * The `info/exclude` lines of Maven's build output in `root`: `/<module>/target/` for every directory
 * that holds a `pom.xml` (`/target/` for the root), in code unit order. A `target` beside a `pom.xml`
 * is build output and not searched; source roots (`src`) are not searched either.
 */
export async function buildOutputExcludes(root: string): Promise<string[]> {
  const out: string[] = [];
  const visit = async (dir: string, rel: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    const module = entries.some((e) => e.isFile() && e.name === "pom.xml");
    if (module) out.push(`${rel}/target/`);
    for (const entry of entries) {
      if (!entry.isDirectory() || NOT_MODULE_TREES.has(entry.name)) continue;
      if (module && entry.name === "target") continue;
      await visit(join(dir, entry.name), `${rel}/${entry.name}`);
    }
  };
  await visit(root, "");
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * `text` of an exclude file with the crew's block of build output lines replaced by `lines` and the
 * legacy `target/` line removed; other lines are kept as they are.
 */
export function withBuildOutputBlock(text: string, lines: readonly string[]): string {
  const kept: string[] = [];
  let inBlock = false;
  for (const line of text.split("\n")) {
    if (line === BUILD_OUTPUT_BEGIN) inBlock = true;
    else if (line === BUILD_OUTPUT_END) inBlock = false;
    else if (!inBlock && line !== LEGACY_TARGET_EXCLUDE) kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1] === "") kept.pop();
  const block = lines.length === 0 ? [] : [BUILD_OUTPUT_BEGIN, ...lines, BUILD_OUTPUT_END];
  const all = [...kept, ...block];
  return all.length === 0 ? "" : `${all.join("\n")}\n`;
}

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
  emit: (event: Omit<CrewEvent, "ts" | "epoch" | "agent">) => void;
  /** Wait before the second try of a clone. Default {@link CLONE_RETRY_WAIT_MS}. */
  cloneRetryWaitMs?: number;
  /** Waits `ms`; tests inject one that does not. */
  sleep?: (ms: number) => Promise<void>;
}

/** A short wait before a clone that failed for the network or the time limit is tried again. */
export const CLONE_RETRY_WAIT_MS = 30_000;

const sleep = (ms: number): Promise<void> =>
  new Promise((done) => {
    setTimeout(done, ms);
  });

const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const emitter =
  (options: WorktreeOptions) =>
  (
    kind: string,
    data: Record<string, string | number>,
    repo?: string,
    module?: string,
    attempt?: number,
  ) =>
    options.emit({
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
 * when `refresh` is set). A `.partial` directory left by a killed run is removed first. A clone that
 * fails for the network or its time limit is tried once more after a short wait, its partial folder
 * removed again first; a second failure is thrown with a `clone_failed` event.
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
    const removePartial = async (): Promise<void> => {
      if (!(await isDirectory(partial))) return;
      assertCloneInHome(partial, options.env);
      await rm(partial, { recursive: true, force: true });
      emit("clone_partial_removed", {}, input.name);
    };
    await removePartial();
    await mkdir(dirname(target), { recursive: true });
    // `--` ends options so a URL can never be read as one.
    const clone = () => options.run({ args: ["clone", "--quiet", "--", input.url, partial] });
    try {
      await clone();
    } catch (error) {
      // One more try for a failure of the network or the time limit, after a short wait.
      if (!isTransientGitError(error)) throw error;
      const waitMs = options.cloneRetryWaitMs ?? CLONE_RETRY_WAIT_MS;
      emit("clone_retry", { message: describeError(error), waitMs }, input.name);
      await (options.sleep ?? sleep)(waitMs);
      await removePartial();
      await clone();
    }
    await rename(partial, target);
    emit("clone_done", {}, input.name);
    return target;
  } catch (error) {
    emit("clone_failed", { message: describeError(error) }, input.name);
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
  /** The real module id, for example `group:artifact`; the directory name is `moduleSlug(module)`. */
  module: string;
  attempt: number;
  /**
   * Full commit id the worktree starts at. It wins over the commit an earlier run recorded, except
   * where work goes on from the worktree as it is: a module carried over (`carriedOver`), and a
   * restart in the epoch the record names (`epoch`) unless the module starts from the first step
   * (`fromStart`). A worktree recorded at another commit is otherwise made again here, clean or
   * dirty, with a `worktree_base_moved` event.
   */
  baseCommit: string;
  /**
   * What to do with a ready worktree that is not clean at its base commit. `recreate` removes it.
   * `keep` returns it as it is, with `dirty: true`, when its base commit is an ancestor of `HEAD`
   * or equal to it, so a Tirion session can resume there. A half-made one is made again. A
   * worktree git reports as broken (exit code other than 1) is moved to `<path>.broken-<n>`, at
   * most 3 kept, and made again.
   */
  onDirty: "recreate" | "keep";
  /**
   * The night the worktree is prepared for, kept in its record. With it, `keep` keeps a dirty
   * worktree only when the work goes on from it: a restart in the epoch the record names, or a reason
   * in `carriedOver`. A dirty worktree of an earlier epoch (or of a record without one) is made again
   * at its base commit, so a module that starts again from the first step starts clean.
   */
  epoch?: string;
  /** Why a module carried over from an earlier epoch goes on from its worktree, e.g. its approval. */
  carriedOver?: string;
  /**
   * The module starts again from its first step in the epoch the record names, e.g. after its test
   * pull request was merged: the requested base commit wins over the recorded one.
   */
  fromStart?: boolean;
}

/**
 * Worktrees a session of this process works in, by path, with the number of sessions. Such a
 * worktree is never removed or set aside.
 */
const held = new Map<string, number>();

/** Marks `path` as used by a session until the returned function is called (once). */
export function holdWorktree(path: string): () => void {
  const key = resolve(path);
  held.set(key, (held.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (held.get(key) ?? 1) - 1;
    if (left <= 0) held.delete(key);
    else held.set(key, left);
  };
}

/** Whether a session of this process works in `path`. */
export function isWorktreeHeld(path: string): boolean {
  return held.has(resolve(path));
}

function assertNotHeld(path: string): void {
  if (isWorktreeHeld(path))
    throw new Error(`worktree ${path} is in use by a session of this process; it is not removed`);
}

/**
 * The base commit the worktree is prepared at: the requested one, or the recorded one where the work
 * goes on from the worktree as it is. `keptFor` names why a different recorded one stays.
 */
function chooseBase(
  record: Record_ | undefined,
  request: WorktreeRequest,
): { baseCommit: string; moved?: string; keptFor?: KeptFor } {
  if (record === undefined || record.baseCommit === request.baseCommit)
    return { baseCommit: request.baseCommit };
  // The approved patch was made on the recorded base commit.
  if (request.carriedOver !== undefined)
    return { baseCommit: record.baseCommit, keptFor: "carried_over" };
  // A crash in the middle of the module: the unfinished patch and the session belong to that commit.
  if (request.epoch !== undefined && record.epoch === request.epoch && request.fromStart !== true)
    return { baseCommit: record.baseCommit, keptFor: "same_epoch_restart" };
  return { baseCommit: request.baseCommit, moved: record.baseCommit };
}

/** Why a dirty worktree was kept, named in the `worktree_kept` event. */
export type KeptFor = "same_epoch_restart" | "carried_over" | "resumable";

export interface Worktree {
  path: string;
  baseCommit: string;
  /** True when a worktree of an earlier run was removed and made again. */
  recreated: boolean;
  /** True when an unclean worktree was kept (`onDirty: "keep"`). */
  dirty: boolean;
}

interface Record_ {
  baseCommit: string;
  state: "creating" | "ready";
  /** The epoch the worktree was last prepared for; absent in records written before it. */
  epoch?: string;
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
    ) {
      const epoch = (value as Record_).epoch;
      return {
        baseCommit: (value as Record_).baseCommit,
        state: (value as Record_).state,
        ...(typeof epoch === "string" ? { epoch } : {}),
      };
    }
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

/** Whether `commit` is an ancestor of `HEAD` in `cwd`, or equal to it. */
async function isAncestor(run: GitRunner, cwd: string, commit: string): Promise<boolean> {
  try {
    // Exit 0: ancestor or equal. Exit 1: not an ancestor, which git reports as a failure.
    await run({ args: ["merge-base", "--is-ancestor", commit, "HEAD"], cwd });
    return true;
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1) return false;
    throw error; // a timeout, a buffer overflow, a lock or a bad object is not an answer
  }
}

/**
 * Adds `.sunset-m2/` (Tirion's Maven repository) and `.sunset-tmp/` (its scratch folder, TMPDIR) inside
 * the worktree, and the exact `target/` path of every Maven module found in the worktree (the clone's
 * files at the base commit), to the repository's `info/exclude`, so `git status`, `git diff` and
 * `git add` never see untracked files there. A `target` package below `src/` is not hidden. The
 * module paths are found again each time the worktree is prepared and replace the earlier ones.
 * Idempotent; local only. `git rev-parse --git-path` answers the exclude file shared by the clone and
 * its worktrees.
 */
async function excludeLocalRepo(
  path: string,
  options: WorktreeOptions,
  emit: ReturnType<typeof emitter>,
  where: readonly [string, string, number],
): Promise<void> {
  const { stdout } = await options.run({
    args: ["rev-parse", "--git-path", "info/exclude"],
    cwd: path,
  });
  const file = resolve(path, stdout.trim());
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch {
    // no exclude file yet: it is created below
  }
  const before = text;
  const added: string[] = [];
  for (const line of [`/${MAVEN_LOCAL_DIR}/`, `/${SCRATCH_DIR}/`]) {
    if (text.split("\n").includes(line)) continue;
    text = `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`;
    added.push(line);
  }
  // Exact module paths, never a bare `target/`, which would hide a source package of that name. An
  // exclude never hides a tracked file, so changes to tracked files below a `target` folder still show.
  const targets = await buildOutputExcludes(path);
  text = withBuildOutputBlock(text, targets);
  if (text === before) return;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  emit("worktree_excluded", { path, entry: [...added, ...targets].join(" ") }, ...where);
}

/** The crew's scratch folder inside a worktree: created empty when the worktree is prepared. */
async function ensureScratch(path: string): Promise<void> {
  await mkdir(join(path, SCRATCH_DIR), { recursive: true });
}

/** Like {@link excludeLocalRepo}, but a failure is only a `worktree_exclude_failed` event. */
async function excludeSafely(
  path: string,
  options: WorktreeOptions,
  emit: ReturnType<typeof emitter>,
  where: readonly [string, string, number],
): Promise<void> {
  try {
    await excludeLocalRepo(path, options, emit, where);
  } catch (error) {
    emit(
      "worktree_exclude_failed",
      { path, message: error instanceof Error ? error.message : String(error) },
      ...where,
    );
  }
}

function keptReason(keptFor: KeptFor | undefined, request: WorktreeRequest): string {
  if (keptFor === "same_epoch_restart") return `a restart in epoch ${request.epoch ?? ""}`;
  if (keptFor === "carried_over") return `carried over: ${request.carriedOver ?? ""}`;
  return "a session can resume there";
}

/** Creates, reuses or recreates the worktree of one module and attempt. */
export async function prepareWorktree(
  clone: string,
  request: WorktreeRequest,
  options: WorktreeOptions,
): Promise<Worktree> {
  checkName("repo", request.repo);
  if (request.module === "") throw new Error("module must not be empty");
  if (request.onDirty !== "recreate" && request.onDirty !== "keep")
    throw new Error('onDirty must be "recreate" or "keep"');
  if (!Number.isInteger(request.attempt) || request.attempt < 1)
    throw new Error("attempt must be a positive integer");
  if (!COMMIT.test(request.baseCommit)) throw new Error("baseCommit must be a full commit id");
  const emit = emitter(options);
  const base = sunsetPath(["worktrees", request.repo], options.env);
  const path = join(base, `${moduleSlug(request.module)}-${request.attempt}`);
  const recordPath = `${path}.json`;
  const where = [request.repo, request.module, request.attempt] as const;
  try {
    await mkdir(base, { recursive: true });
    const record = await readRecord(recordPath);
    const chosen = chooseBase(record, request);
    const baseCommit = chosen.baseCommit;
    if (chosen.keptFor !== undefined) {
      emit(
        "worktree_base_kept",
        { path, baseCommit, requested: request.baseCommit, keptFor: chosen.keptFor },
        ...where,
      );
    }
    let recreated = false;
    if (chosen.moved !== undefined && (await isDirectory(path))) {
      // The branch moved since the worktree was made: it is made again at the new commit, clean or
      // dirty. Never while a session of this process works in it.
      assertNotHeld(path);
      await removeCopy(clone, path, options);
      recreated = true;
      emit(
        "worktree_base_moved",
        { path, module: request.module, from: chosen.moved, to: baseCommit },
        ...where,
      );
    } else if (chosen.moved !== undefined) {
      await options.run({ args: ["worktree", "prune"], cwd: clone });
      emit(
        "worktree_base_moved",
        { path, module: request.module, from: chosen.moved, to: baseCommit },
        ...where,
      );
    } else if (await isDirectory(path)) {
      let healthy = false;
      let resumable = false;
      let broken: string | undefined;
      if (record?.state === "ready") {
        try {
          const status = await options.run({
            args: ["status", "--porcelain", "--untracked-files=all"],
            cwd: path,
          });
          const head = await options.run({ args: ["rev-parse", "HEAD"], cwd: path });
          healthy = status.stdout.trim() === "" && head.stdout.trim() === baseCommit;
        } catch (error) {
          if (request.onDirty === "keep") {
            // Resumable work must survive a git failure that says nothing about its state. Only a
            // definite answer (git ran and exited with a code other than 1) marks it as broken.
            if (error instanceof GitError && error.exitCode !== undefined && error.exitCode !== 1) {
              broken = error.message;
            } else throw error;
          }
          healthy = false;
        }
        if (!healthy && broken === undefined && request.onDirty === "keep") {
          resumable = await isAncestor(options.run, path, baseCommit);
        }
      }
      // Dirty work is kept only where it goes on: a restart in the same epoch or a carried module.
      let keptFor: KeptFor | undefined;
      let stale = false;
      if (resumable) {
        if (request.epoch === undefined) keptFor = "resumable";
        else if (record?.epoch === request.epoch) keptFor = "same_epoch_restart";
        else if (request.carriedOver !== undefined) keptFor = "carried_over";
        else {
          resumable = false;
          stale = true;
        }
      }
      if ((healthy || resumable) && request.epoch !== undefined && record?.epoch !== request.epoch)
        await writeRecord(recordPath, { baseCommit, state: "ready", epoch: request.epoch });
      // The exclude entry is only written for a worktree that is kept. Its failure is an event of its
      // own and does not decide the state of the worktree.
      if (healthy || resumable) {
        await excludeSafely(path, options, emit, where);
        await ensureScratch(path);
      }
      if (healthy) {
        emit("worktree_reused", { path }, ...where);
        return { path, baseCommit, recreated: false, dirty: false };
      }
      if (resumable) {
        emit(
          "worktree_kept",
          {
            path,
            reason: `dirty, base commit is an ancestor of HEAD; ${keptReason(keptFor, request)}`,
            keptFor: keptFor ?? "resumable",
          },
          ...where,
        );
        return { path, baseCommit, recreated: false, dirty: true };
      }
      assertNotHeld(path);
      if (broken !== undefined) {
        const asideTo = await setAside(path, options);
        await options.run({ args: ["worktree", "prune"], cwd: clone });
        recreated = true;
        emit("worktree_set_aside", { path, to: asideTo, reason: broken }, ...where);
      } else {
        await removeCopy(clone, path, options);
        recreated = true;
        emit(
          "worktree_removed",
          {
            reason: stale
              ? "dirty from an earlier epoch: the module starts again from the first step"
              : "dirty or half made",
          },
          ...where,
        );
      }
    } else {
      // A registration without a directory is pruned so the path can be used again.
      await options.run({ args: ["worktree", "prune"], cwd: clone });
    }
    const epochOf = request.epoch === undefined ? {} : { epoch: request.epoch };
    await writeRecord(recordPath, { baseCommit, state: "creating", ...epochOf });
    await options.run({
      args: ["worktree", "add", "--detach", "--", path, baseCommit],
      cwd: clone,
    });
    await excludeLocalRepo(path, options, emit, where);
    await ensureScratch(path);
    await writeRecord(recordPath, { baseCommit, state: "ready", ...epochOf });
    emit("worktree_created", { path, baseCommit }, ...where);
    return { path, baseCommit, recreated, dirty: false };
  } catch (error) {
    emit(
      "worktree_failed",
      { message: error instanceof Error ? error.message : String(error) },
      ...where,
    );
    throw error;
  }
}

/**
 * Brings an existing worktree back to `baseCommit` as a worktree made new would be: tracked files
 * reset, untracked and ignored files (build output included) cleaned, then the crew's exclude entries
 * and scratch folder written again. Answers the number of changed files that were thrown away, as
 * `git status` saw them. Local and repeatable: run again after a crash it finds nothing more to
 * remove. Refuses a path outside `SUNSET_HOME/worktrees` and a path that is itself a symbolic link;
 * `git clean` removes a link inside the worktree and never follows it.
 */
export async function resetWorktreeToBase(
  path: string,
  baseCommit: string,
  options: WorktreeOptions,
  /** Repository and module named in the events. */
  place: { repo: string; module: string },
): Promise<{ removed: number }> {
  if (!COMMIT.test(baseCommit)) throw new Error("baseCommit must be a full commit id");
  const info = await lstat(path);
  if (info.isSymbolicLink())
    throw new Error("the worktree path is a symbolic link; it is not reset");
  if (!info.isDirectory()) throw new Error("the worktree path is not a directory");
  assertWorktreeInHome(path, options.env);
  const emit = emitter(options);
  const where = [place.repo, place.module, 1] as const;
  try {
    await clearStaleIndexLock(path, options, emit, where);
    const status = await options.run({
      args: ["status", "--porcelain", "--untracked-files=all"],
      cwd: path,
    });
    const removed = status.stdout.split("\n").filter((line) => line.trim() !== "").length;
    await options.run({ args: ["reset", "--hard", "--quiet", baseCommit], cwd: path });
    await options.run({ args: ["clean", "-ffdxq"], cwd: path });
    await excludeSafely(path, options, emit, where);
    await ensureScratch(path);
    emit("worktree_reset", { path, baseCommit, removed }, ...where);
    return { removed };
  } catch (error) {
    emit("worktree_reset_failed", { path, message: describeError(error) }, ...where);
    throw error;
  }
}

/** When this process started, in milliseconds since the epoch. */
const PROCESS_START_MS = performance.timeOrigin;

/**
 * Removes the `index.lock` a killed git command left in the worktree's git folder, so a reset after a
 * crash is not stopped by it. Only where no process of the crew can hold it any more: the worktree is
 * the crew's own (below `SUNSET_HOME/worktrees`, checked by the caller), no session of this process
 * works in it, and the lock is older than the start of this process. A lock that is a symbolic link
 * or not a file, or a newer one, which another process may hold, is left for git to report.
 */
async function clearStaleIndexLock(
  path: string,
  options: WorktreeOptions,
  emit: ReturnType<typeof emitter>,
  where: readonly [string, string, number],
): Promise<void> {
  const { stdout } = await options.run({ args: ["rev-parse", "--absolute-git-dir"], cwd: path });
  const lock = join(stdout.trim(), "index.lock");
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(lock); // never follows a link
  } catch {
    return; // no lock
  }
  const keep = (reason: string): void => emit("worktree_lock_kept", { lock, reason }, ...where);
  if (info.isSymbolicLink()) return keep("the lock is a symbolic link");
  if (!info.isFile()) return keep("the lock is not a file");
  if (isWorktreeHeld(path)) return keep("a session of this process works in the worktree");
  if (info.mtimeMs >= PROCESS_START_MS) return keep("the lock is newer than this process");
  // The git folder of a crew worktree lies in its clone below SUNSET_HOME/clones.
  try {
    assertCloneInHome(dirname(lock), options.env);
  } catch {
    return keep("the git folder is not below SUNSET_HOME/clones");
  }
  await rm(lock); // unlinks the entry itself; a link put there meanwhile is not followed
  emit(
    "worktree_lock_removed",
    { lock, modifiedAt: new Date(info.mtimeMs).toISOString() },
    ...where,
  );
}

const MAX_BROKEN = 3;

/**
 * Moves a broken worktree to `<path>.broken-<n>` (first free n) below the same parent and keeps at
 * most {@link MAX_BROKEN} of them; the oldest are removed after the containment check.
 */
async function setAside(path: string, options: WorktreeOptions): Promise<string> {
  assertWorktreeInHome(path, options.env);
  const parent = dirname(path);
  const prefix = `${basename(path)}.broken-`;
  let n = 1;
  while (await exists(`${path}.broken-${n}`)) n += 1;
  const target = `${path}.broken-${n}`;
  assertWorktreeInHome(dirname(target), options.env);
  await rename(path, target);
  const kept: { path: string; n: number; mtime: number }[] = [];
  for (const name of await readdir(parent)) {
    const suffix = name.slice(prefix.length);
    if (!name.startsWith(prefix) || !/^[0-9]+$/.test(suffix)) continue;
    const full = join(parent, name);
    kept.push({ path: full, n: Number(suffix), mtime: (await lstat(full)).mtimeMs });
  }
  // Oldest first; the one just made is never among the removed.
  kept.sort((a, b) => a.mtime - b.mtime || a.n - b.n);
  for (const old of kept
    .filter((k) => k.path !== target)
    .slice(0, Math.max(0, kept.length - MAX_BROKEN))) {
    assertWorktreeInHome(old.path, options.env);
    await rm(old.path, { recursive: true, force: true });
  }
  return target;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path); // a dangling link counts: it is checked, and refused, too
    return true;
  } catch {
    return false;
  }
}

async function removeCopy(clone: string, path: string, options: WorktreeOptions): Promise<void> {
  // Real location, links followed: nothing outside SUNSET_HOME/worktrees is ever deleted.
  if (await exists(path)) assertWorktreeInHome(path, options.env);
  try {
    await options.run({ args: ["worktree", "remove", "--force", "--", path], cwd: clone });
  } catch {
    // not registered, or half made: the directory is removed below
  }
  await rm(path, { recursive: true, force: true });
  await options.run({ args: ["worktree", "prune"], cwd: clone });
}

/** Removes a worktree directory and its registration. Refuses a path outside `SUNSET_HOME/worktrees`. */
export async function removeWorktree(
  clone: string,
  path: string,
  options: WorktreeOptions,
): Promise<void> {
  const emit = emitter(options);
  try {
    assertNotHeld(path);
    await removeCopy(clone, path, options);
    emit("worktree_removed", { path, reason: "requested" });
  } catch (error) {
    emit("worktree_failed", { message: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
