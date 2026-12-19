/**
 * A Tirion `PreToolUse` hook that blocks edits to the frozen test paths of a module.
 *
 * Tirion writes the payload (`schema_version: 2`, `hook_event_name: "PreToolUse"`, `tool_name`,
 * `tool_input`, `cwd`) to stdin. Exit 0 lets the call proceed; exit 2 blocks it with stderr as the
 * reason. The hook is declared with `"onFailure": "block"`, and any payload this script does not
 * understand is blocked too (fail closed). It is a first guard only: the Challenger's hash check of
 * the frozen tests refuses a patch that got past it.
 *
 * Usage: `node frozen-paths.js <frozen-list-file> <worktree>`, the file holding one path per line,
 * relative to the worktree. The script imports only `node:` modules so it runs from `dist/` or, with Node's type
 * stripping, from `src/`.
 */
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface HookDecision {
  allow: boolean;
  reason: string;
}

/** Programs and subcommands that change files, matched against the words of a shell command. */
const WRITING_WORDS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "mv",
  "cp",
  "ln",
  "touch",
  "truncate",
  "tee",
  "dd",
  "install",
  "chmod",
  "chown",
  "sed",
  "perl",
  "awk",
  "python",
  "python3",
  "node",
  "ruby",
  "patch",
  "git",
  "shred",
  "rsync",
]);
/** Words of a shell command that are read-only, so naming a frozen path with them is allowed. */
const READ_ONLY_GIT = new Set(["diff", "log", "show", "status", "blame", "grep", "ls-files"]);

const PATH_KEYS = new Set([
  "path",
  "file_path",
  "from",
  "to",
  "new_path",
  "old_path",
  "destination",
  "source",
  "target",
  "move_to",
]);

/** A path in worktree-relative POSIX form with `.` and `..` resolved; `null` when it leaves the root. */
export function normalizePath(path: string, root: string, cwd: string = root): string | null {
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  const rel = relative(root, absolute).split(sep).join("/");
  if (rel === "") return "";
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null;
  return posix.normalize(rel);
}

/**
 * The Maven local repository inside a worktree (`MAVEN_LOCAL_DIR` in `@sunset-shift/core`; this script
 * imports only `node:` modules, so the name is repeated here). Writes below it are always allowed.
 */
const MAVEN_LOCAL_DIR = ".sunset-m2";
/** The crew's scratch folder in a worktree (`SCRATCH_DIR` in `@sunset-shift/core`, repeated here too). */
const SCRATCH_DIR = ".sunset-tmp";

/** Whether `path` is one of the crew's own folders in the worktree. Writes below them are always allowed. */
const inLocalRepo = (path: string): boolean =>
  [MAVEN_LOCAL_DIR, SCRATCH_DIR].some((dir) => path === dir || path.startsWith(`${dir}/`));

/** Whether `path` is a frozen path or a directory that holds one. */
function touchesFrozen(path: string, frozen: ReadonlySet<string>): string | undefined {
  if (frozen.has(path)) return path;
  const prefix = path === "" ? "" : `${path}/`;
  for (const f of frozen) if (f.startsWith(prefix)) return f;
  return undefined;
}

/** Every file a patch text names: `*** Update File:`, `*** Move to:`, `--- a/`, `rename from`, .... */
export function patchPaths(patch: string): string[] {
  const out: string[] = [];
  const prefixes = [
    "*** Update File: ",
    "*** Add File: ",
    "*** Delete File: ",
    "*** Move to: ",
    "--- ",
    "+++ ",
    "rename from ",
    "rename to ",
    "copy from ",
    "copy to ",
    "diff --git ",
  ];
  for (const raw of patch.split("\n")) {
    const line = raw.trimEnd();
    const prefix = prefixes.find((p) => line.startsWith(p));
    if (prefix === undefined) continue;
    const rest = line.slice(prefix.length).trim();
    const parts = prefix === "diff --git " ? rest.split(" ") : [rest.split("\t")[0] ?? ""];
    for (const part of parts) {
      if (part === "" || part === "/dev/null") continue;
      out.push(part.startsWith("a/") || part.startsWith("b/") ? part.slice(2) : part);
    }
  }
  return out;
}

/** Path-like string values of a tool input, at any depth; `undefined` for a shape with none. */
function collectPaths(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, out);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (PATH_KEYS.has(key) && typeof item === "string") out.push(item);
    else if ((key === "patch" || key === "input" || key === "diff") && typeof item === "string") {
      out.push(...patchPaths(item));
    } else collectPaths(item, out);
  }
}

function shellWords(command: string): string[] {
  return command
    .split(/[\s;&|()<>"'`]+/)
    .map((w) => w.trim())
    .filter((w) => w !== "");
}

/** Whether a shell command can write: a redirect, or a word from {@link WRITING_WORDS}. */
function shellWrites(command: string, words: readonly string[]): boolean {
  if (command.includes(">")) return true;
  const gitAt = words.indexOf("git");
  const others = words.filter((w) => w !== "git" && WRITING_WORDS.has(w));
  if (others.length > 0) return true;
  if (gitAt < 0) return false;
  const sub = words[gitAt + 1];
  return sub === undefined || !READ_ONLY_GIT.has(sub);
}

const block = (reason: string): HookDecision => ({ allow: false, reason });
const ALLOW: HookDecision = { allow: true, reason: "no frozen path touched" };

/** The decision for one payload. `root` is the worktree the frozen paths are relative to. */
export function decide(
  payload: unknown,
  frozenList: readonly string[],
  root: string,
): HookDecision {
  if (typeof payload !== "object" || payload === null) return block("payload is not an object");
  const p = payload as Record<string, unknown>;
  if (p.schema_version !== 2) return block("unknown hook payload schema_version");
  if (p.hook_event_name !== "PreToolUse") return block("not a PreToolUse payload");
  const tool = p.tool_name;
  const input = p.tool_input;
  if (typeof tool !== "string" || typeof input !== "object" || input === null) {
    return block("payload has no tool_name or tool_input");
  }
  const cwd = typeof p.cwd === "string" ? p.cwd : root;
  const frozen = new Set<string>();
  for (const f of frozenList) {
    const n = normalizePath(f, root);
    if (n !== null && n !== "") frozen.add(n);
  }
  const check = (paths: readonly string[]): HookDecision => {
    if (paths.length === 0) return block(`${tool} names no file`);
    for (const path of paths) {
      const n = normalizePath(path, root, cwd);
      if (n === null) return block(`${tool} writes outside the worktree: ${path}`);
      if (inLocalRepo(n)) continue;
      const hit = touchesFrozen(n, frozen);
      if (hit !== undefined) return block(`${tool} would change the frozen test ${hit}`);
    }
    return ALLOW;
  };
  if (tool === "write_file" || tool === "Write" || tool === "Edit") {
    const record = input as Record<string, unknown>;
    const path = record.path ?? record.file_path;
    return typeof path === "string" ? check([path]) : block(`${tool} input has no path`);
  }
  if (tool === "apply_patch") {
    const paths: string[] = [];
    collectPaths(input, paths);
    return check(paths);
  }
  if (tool === "shell" || tool === "Bash") {
    const command = (input as Record<string, unknown>).command;
    if (typeof command !== "string") return block(`${tool} input has no command`);
    const words = shellWords(command);
    if (!shellWrites(command, words)) return ALLOW;
    for (const word of words) {
      const n = normalizePath(word, root, cwd);
      if (n !== null && inLocalRepo(n)) continue;
      const hit = n === null ? undefined : touchesFrozen(n, frozen);
      if (hit !== undefined) return block(`a writing shell command names the frozen test ${hit}`);
    }
    for (const f of frozen) {
      if (command.includes(f)) return block(`a writing shell command names the frozen test ${f}`);
    }
    return ALLOW;
  }
  return block(`unknown tool ${tool}`);
}

/** Reads the frozen list: one path per line, blank lines ignored. */
export function readFrozenList(file: string): string[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/** The hook as a process: stdin payload, exit 0 or 2. Any error blocks. */
export function main(argv: readonly string[], stdin: string, root: string): number {
  try {
    const listFile = argv[0];
    if (listFile === undefined)
      throw new Error("usage: frozen-paths <frozen-list-file> <worktree>");
    const decision = decide(JSON.parse(stdin), readFrozenList(listFile), root);
    if (decision.allow) return 0;
    process.stderr.write(`${decision.reason}\n`);
    return 2;
  } catch (error) {
    process.stderr.write(`frozen-path guard failed closed: ${(error as Error).message}\n`);
    return 2;
  }
}

function isEntry(): boolean {
  const script = process.argv[1];
  if (script === undefined) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  // The worktree is the second argument; else Tirion's workspace of the call; else the cwd.
  const root = process.argv[3] ?? process.env.TIRION_PROJECT_DIR ?? process.cwd();
  process.exitCode = main(process.argv.slice(2), readFileSync(0, "utf8"), root);
}
