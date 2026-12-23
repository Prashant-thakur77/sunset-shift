/**
 * The Codemod agent runs the steps of a recipe pack in a module's worktree, undoes what they did
 * to test files, then compiles and tests on the new JDK. What is left is returned as data (the
 * residue), never as a block of log text. A module with no residue that the Challenger accepts is
 * `codemod-only` and never reaches a model.
 *
 * The worktree is a disposable local copy below SUNSET_HOME: the steps, the build and the
 * restoring of test files are local and repeatable, so none of them goes through `effect()`.
 */
import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, posix, relative, resolve } from "node:path";
import {
  type ChallengeOptions,
  challenge as challengeModule,
  challengeTestMigration,
  collectReports,
  errorEnvironmentCause,
  findTargetDirs,
  firstMavenErrors,
  isMissingProgram,
  loadReportFiles,
  type Manifest,
  type MavenResult,
  type MavenRunner,
  type MigrationSnapshot,
  type PackageBaseline,
  packagingOnlyMachineFault,
  type ReportFile,
  readCompilerErrors,
  readReactor,
  readReportFailures,
  resolveModuleDir,
  runMaven,
  scanClassVersions,
  snapshotForMigration,
  type TestMigrationOptions,
  toPosix,
  UnreadableReportError,
} from "@sunset-shift/challenger";
import {
  assertWorktreeInHome,
  buildLogFindings,
  type CrewEvent,
  compareCodeUnits,
  type EnvSource,
  redact,
  sunsetPath,
  type Verdict,
} from "@sunset-shift/core";
import {
  createGitRunner,
  resetWorktreeToBase,
  type Untrusted,
  untrusted,
} from "@sunset-shift/tools";
import {
  expandPackPlaceholders,
  jdkForClassMajor,
  jdkHome,
  type RecipePack,
} from "../recipes/pack.js";
import { latin1Git, restoreLineEndings } from "./line-endings.js";
import { isInSkippedDir, isSkippedDirName, SKIP_DIRS, SOURCE_ROOT } from "./skip-dirs.js";

export interface CompileError {
  file: string;
  line: number;
  message: Untrusted;
}

export interface FailingTest {
  /** `binaryClassName#method`, as Surefire reports it. */
  id: string;
  message: Untrusted;
}

export interface DependencyConflict {
  kind: "unresolved" | "convergence" | "upper-bound";
  message: Untrusted;
}

export interface ForbiddenImport {
  file: string;
  line: number;
  import: string;
}

export interface Residue {
  compileErrors: CompileError[];
  failingTests: FailingTest[];
  dependencyConflicts: DependencyConflict[];
  /** Imports named in the pack's `checks.forbiddenImports`. */
  forbiddenImports: ForbiddenImport[];
  /** Set when the build failed and none of the lists above explains why. */
  unexplainedFailure?: Untrusted;
}

export interface RestoredTestFile {
  file: string;
  change: "modified" | "added" | "deleted";
}

/** `retry`: the machine failed (disk, memory), not the module; the caller may run it again later. */
export type CodemodState = "codemod-only" | "awaiting_approval" | "migrator" | "parked" | "retry";

/** Reason prefix of a module handed to the Migrator because its restored test files do not compile. */
export const RESTORED_TESTS_REASON = "restored_tests_do_not_compile";

/** Reason prefix of a module handed to the Migrator because a codemod step failed and was undone. */
export const CODEMOD_SKIPPED_REASON = "codemod_skipped";

/** The sentence that ends the note for the worker's first session. */
export const CODEMOD_SKIPPED_SENTENCE =
  "The codemods left no change. Make the whole migration yourself.";

export interface CodemodResult {
  /** SHA-256 of the sorted list of changed paths and their new content hashes. */
  patchHash: string;
  changedFiles: string[];
  residue: Residue;
  /** Test files the codemod changed, restored before anything was compared. */
  restoredTestFiles: RestoredTestFile[];
  /**
   * Files below `.github/workflows/` the codemod changed or added, put back as in the base commit: the
   * crew may not write them, so a person updates them to the new JDK.
   */
  restoredWorkflowFiles: string[];
  /**
   * Binary files and Gradle build files a recipe changed that the crew cannot or need not deliver, put
   * back as in the base commit (`recipe_files_restored`).
   */
  restoredRecipeFiles?: string[];
  /** One-line notes for the pull request's text, in a fixed order. */
  bodyNotes?: string[];
  /**
   * Set when a codemod step failed for a reason of the module or the recipe: the worktree is the base
   * commit again and `note` is evidence for the worker's first session.
   */
  skippedStep?: { step: string; reason: string; note: string };
  /** Class major versions the build produced. */
  classMajors: number[];
  state: CodemodState;
  reason: string;
  verdict?: Verdict;
  /**
   * Environment retries of this module this night, this run included when it ended in `retry`.
   * The caller keeps it with the module's state and passes it back as `environmentRetries`.
   */
  environmentRetries: number;
  /** Maven is not on this machine: the crew's own fault, not the module's (task 086). */
  machineFault?: true;
}

export interface CodemodInput {
  repo: string;
  module: string;
  /** Worktree of the module, below SUNSET_HOME. */
  dir: string;
  /** Folder of the module from the repository root (`.` for the root); the Challenger judges it. */
  modulePath: string;
  /**
   * The base commit recorded for the worktree (`prepareWorktree`): the patch is measured against it,
   * never against `HEAD`, which may have moved. Unused in a directory without a commit.
   */
  baseCommit: string;
  pack: RecipePack;
  /** Locked manifest of the module, for the Challenger. */
  manifest: Manifest;
  attempt?: number;
  /** Environment retries of this module already made this night; default 0. */
  environmentRetries?: number;
}

export interface CodemodContext {
  epoch: string;
  emit: (event: CrewEvent) => void;
  env?: Readonly<Record<string, string | undefined>>;
  runner?: MavenRunner;
  challenge?: (manifest: Manifest, dir: string, options: ChallengeOptions) => Promise<Verdict>;
  /** The Challenger's `test-migration` mode, used when the pack sets `challengeMode`. */
  challengeTestMigration?: (
    before: MigrationSnapshot,
    manifest: Manifest,
    dir: string,
    options: TestMigrationOptions,
  ) => Promise<Verdict>;
  /**
   * The `test-migration` "before" snapshot. Default: the worktree as it is now; the real wiring
   * gives the base commit's, read through git, so a dirty worktree cannot change it.
   */
  migrationBefore?: (input: {
    repo: string;
    module: string;
    dir: string;
    /** Folder of the module from the repository root. */
    modulePath: string;
  }) => Promise<MigrationSnapshot>;
  /**
   * The old JDK's packaging of the module's base commit, shared with the Migrator's and the
   * Gatekeeper's Challenger runs. Given, the default Challenger runs the check `package` before any
   * pull request; a `test-migration` pack never asks for it.
   */
  packageBefore?: (input: { repo: string; module: string }) => Promise<PackageBaseline>;
  /** Git in the worktree, for the base commit's files and workflow restores. Default: the real git. */
  git?: TreeGit;
  /**
   * Puts the worktree back to the base commit, also what earlier steps changed and new files. Default:
   * the crew's `resetWorktreeToBase`.
   */
  resetWorktree?: (dir: string, baseCommit: string) => Promise<void>;
  localRepo?: string;
  offline?: boolean;
  /** Time limit of each Maven run. Default 30 minutes: a first OpenRewrite run with an empty repository took 78 s, a large module's tests take longer. */
  timeoutMs?: number;
  now?: () => Date;
  /**
   * `maxEnvironmentRetries` of `config/nightly.json`: past this many environment retries in one
   * night the module is `parked` with reason `environment`, so it cannot loop on `retry`.
   */
  maxEnvironmentRetries: number;
}

/** Console output kept from the build: enough for some hundred compiler messages. */
export const BUILD_TAIL_CHARS = 64_000;
/** Console output kept from a codemod step: only the end is evidence of a failure. */
export const STEP_TAIL_CHARS = 8_000;
/** Findings of a failed step's output shown in its reason, and the characters kept of each. */
const STEP_FINDING_LINES = 2;
const STEP_FINDING_CHARS = 200;
export const DEFAULT_TIMEOUT_MS = 30 * 60_000;
/** Each residue text is cut to this length. */
export const MAX_TEXT = 500;
/** Each residue list is cut to this many entries. */
export const MAX_ITEMS = 50;

export { SKIP_DIRS };

const isTestPath = (path: string): boolean =>
  path.startsWith("src/test/") || path.includes("/src/test/");

const sha256 = (data: string | Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

/** Path to content hash of every file below `root`, build output and VCS data excluded. */
export async function snapshotTree(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const visit = async (dir: string, inSource: boolean): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!isSkippedDirName(entry.name, inSource))
          await visit(full, inSource || entry.name === SOURCE_ROOT);
      } else if (entry.isFile()) {
        out.set(toPosix(relative(root, full)), sha256(await readFile(full)));
      }
    }
  };
  await visit(root, false);
  return out;
}

/** Paths whose content differs between two snapshots, sorted by code unit. */
export function diffSnapshots(before: Map<string, string>, after: Map<string, string>): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((p) => before.get(p) !== after.get(p)).sort(compareCodeUnits);
}

export function patchHashOf(changed: readonly string[], after: Map<string, string>): string {
  return sha256(changed.map((p) => `${p}\t${after.get(p) ?? "deleted"}\n`).join(""));
}

/** The hash of a patch with no changed file: the SHA-256 of nothing. */
export const EMPTY_PATCH_HASH = patchHashOf([], new Map());

function shorten(text: string): string {
  const flat = text.trim();
  return flat.length <= MAX_TEXT ? flat : `${flat.slice(0, MAX_TEXT - 1)}…`;
}

type Clean = (text: string) => Untrusted;

/** Why a build failed that no residue list explains: the first `[ERROR]` lines, not Maven's help. */
export function unexplainedText(output: string): string {
  const errors = firstMavenErrors(output);
  return shorten(errors.length > 0 ? errors.join("; ") : output.slice(-MAX_TEXT));
}

/**
 * Compiler messages of the form `[ERROR] <file>.java:[line,col] message`, with the indented
 * `symbol:` and `location:` lines that follow joined to the message. Repeats are dropped. The
 * parser is the Challenger's `readCompilerErrors`, shared with its refusals.
 */
export function parseCompileErrors(output: string, dir: string, clean: Clean): CompileError[] {
  return readCompilerErrors(output, dir)
    .slice(0, MAX_ITEMS)
    .map((e) => ({
      file: e.file,
      line: e.line,
      message: clean([e.message, ...e.details].join("; ")),
    }));
}

const CONFLICTS: readonly { marker: string; kind: DependencyConflict["kind"] }[] = [
  { marker: "Could not resolve dependencies", kind: "unresolved" },
  { marker: "Failed to collect dependencies", kind: "unresolved" },
  { marker: "could not be resolved", kind: "unresolved" },
  { marker: "Failed to download", kind: "unresolved" },
  { marker: "Dependency convergence error", kind: "convergence" },
  { marker: "Require upper bound dependencies error", kind: "upper-bound" },
];

export function parseDependencyConflicts(output: string, clean: Clean): DependencyConflict[] {
  const out: DependencyConflict[] = [];
  const seen = new Set<string>();
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    const hit = CONFLICTS.find((c) => line.includes(c.marker));
    if (hit === undefined) continue;
    const text =
      line.startsWith("[ERROR]") || line.startsWith("[WARNING]")
        ? line.slice(line.indexOf("]") + 1).trim()
        : line;
    if (seen.has(text)) continue;
    seen.add(text);
    out.push({ kind: hit.kind, message: clean(text) });
  }
  return out.slice(0, MAX_ITEMS);
}

/**
 * Failed and errored test cases of the Surefire reports below `dir`, each with its root cause:
 * the exception and the innermost `Caused by:` of its stack trace (`rootCause`). A report that
 * cannot be parsed gives one entry with its test class (from `TEST-<class>.xml`) as the id and what
 * can still be read as its cause; those come first.
 */
export function parseFailingTests(
  reports: readonly (string | ReportFile)[],
  clean: Clean,
): FailingTest[] {
  const byId = new Map<string, string>();
  const cut = new Set<string>();
  const files = reports.map((r) => (typeof r === "string" ? { file: "", xml: r } : r));
  for (const f of readReportFailures(files)) {
    const id = f.unreadable === true ? f.className : `${f.className}#${f.name}`;
    if (f.unreadable === true) cut.add(id);
    if (!byId.has(id)) byId.set(id, f.cause);
  }
  const rank = (id: string): number => (cut.has(id) ? 0 : 1);
  return [...byId.entries()]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || compareCodeUnits(a[0], b[0]))
    .slice(0, MAX_ITEMS)
    .map(([id, text]) => ({ id, message: clean(text) }));
}

/** Imports of `.java` files below `root` that match one of `forbidden` (a name or its prefix). */
export async function findForbiddenImports(
  root: string,
  forbidden: readonly string[],
): Promise<ForbiddenImport[]> {
  if (forbidden.length === 0) return [];
  const prefixes = forbidden.map((f) => (f.endsWith(".*") ? f.slice(0, -2) : f));
  const out: ForbiddenImport[] = [];
  const snapshot = await snapshotTree(root);
  for (const file of [...snapshot.keys()].sort(compareCodeUnits)) {
    if (!file.endsWith(".java")) continue;
    const lines = (await readFile(join(root, file), "utf8")).split("\n");
    lines.forEach((text, i) => {
      const trimmed = text.trim();
      if (!trimmed.startsWith("import ")) return;
      let name = trimmed.slice("import ".length).trim();
      if (name.startsWith("static ")) name = name.slice("static ".length).trim();
      const semi = name.indexOf(";");
      if (semi !== -1) name = name.slice(0, semi).trim();
      if (prefixes.some((p) => name === p || name.startsWith(`${p}.`)))
        out.push({ file, line: i + 1, import: name });
    });
  }
  return out.slice(0, MAX_ITEMS);
}

export const residueIsEmpty = (r: Residue): boolean =>
  r.compileErrors.length === 0 &&
  r.failingTests.length === 0 &&
  r.dependencyConflicts.length === 0 &&
  r.forbiddenImports.length === 0 &&
  r.unexplainedFailure === undefined;

/** Restores the files `select` picks to `before`; returns what was undone. */
async function restoreFiles(
  dir: string,
  before: Map<string, Buffer>,
  after: Map<string, string>,
  beforeHashes: Map<string, string>,
  select: (path: string) => boolean,
): Promise<RestoredTestFile[]> {
  const restored: RestoredTestFile[] = [];
  const paths = new Set([...beforeHashes.keys(), ...after.keys()]);
  for (const path of [...paths].filter(select).sort(compareCodeUnits)) {
    const was = beforeHashes.get(path);
    const now = after.get(path);
    if (was === now) continue;
    const full = join(dir, path);
    const bytes = before.get(path);
    if (bytes === undefined) {
      await rm(full, { force: true });
      restored.push({ file: path, change: "added" });
    } else {
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, bytes);
      restored.push({ file: path, change: now === undefined ? "deleted" : "modified" });
    }
  }
  return restored;
}

/** The folder of GitHub Actions workflows; the crew's token may not write below it. */
export const WORKFLOW_DIR = ".github/workflows/";

/** Whether a worktree path is a GitHub Actions workflow file. */
export const isWorkflowPath = (path: string): boolean => path.startsWith(WORKFLOW_DIR);

/** A git call in a worktree that answers its standard output. */
export type TreeGit = (cwd: string, args: readonly string[]) => Promise<string>;

/** A pathspec that git takes as the path itself, never as a pattern. */
export const literalPathspec = (path: string): string => `:(literal)${path}`;

/** A full commit id: anything else, an option or a ref that may move, is never passed to git. */
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Throws unless `baseCommit` is a full commit id. */
export function assertBaseCommit(baseCommit: string): void {
  if (!FULL_COMMIT.test(baseCommit)) throw new Error("baseCommit must be a full commit id");
}

/**
 * The paths of the base commit, the one recorded for the worktree; never `HEAD`, which moves when
 * work is committed on top of it. Throws when git cannot read that commit.
 */
export async function baseTreeFiles(
  dir: string,
  git: TreeGit,
  baseCommit: string,
): Promise<Set<string>> {
  assertBaseCommit(baseCommit);
  const out = await git(dir, ["ls-tree", "-r", "--name-only", "-z", baseCommit]);
  return new Set(out.split("\0").filter((path) => path !== ""));
}

/**
 * Removes the files `select` picks that are on disk but absent from the base commit; returns them.
 * Build output and the crew's folders are not looked at (`snapshotTree` skips them).
 */
export async function removeAddedFiles(
  dir: string,
  base: ReadonlySet<string>,
  select: (path: string) => boolean,
): Promise<string[]> {
  const added = [...(await snapshotTree(dir)).keys()]
    .filter((path) => select(path) && !base.has(path))
    .sort(compareCodeUnits);
  for (const path of added) await rm(join(dir, path), { force: true });
  return added;
}

/** NUL-separated git output as paths; the last field is empty. */
const nulFields = (text: string): string[] => text.split("\0").filter((f) => f !== "");

/**
 * The paths where the worktree differs from its base commit, whatever it held before and whatever was
 * committed on top of the base: files changed, added or deleted since `baseCommit`, committed or not,
 * and untracked files git does not ignore, none below a `SKIP_DIRS` directory, in code unit order.
 * The Gatekeeper reads the pushed patch by the same rule. Throws when git cannot read the commit.
 */
export async function changedFromBase(
  dir: string,
  git: TreeGit,
  baseCommit: string,
): Promise<string[]> {
  assertBaseCommit(baseCommit);
  const tracked = await git(dir, ["diff", "--name-only", "--no-renames", "-z", baseCommit, "--"]);
  const untracked = await git(dir, ["ls-files", "--others", "--exclude-standard", "-z"]);
  const paths = new Set([...nulFields(tracked), ...nulFields(untracked)]);
  return [...paths].filter((path) => !isInSkippedDir(path)).sort(compareCodeUnits);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Puts the files `select` picks back as they are in the base commit: added ones are removed, changed
 * and deleted ones are checked out. Returns what differed, in code unit order. Local and repeatable.
 */
export async function restoreBaseFiles(
  dir: string,
  base: ReadonlySet<string>,
  git: TreeGit,
  select: (path: string) => boolean,
  baseCommit: string,
): Promise<RestoredTestFile[]> {
  const restored: RestoredTestFile[] = (await removeAddedFiles(dir, base, select)).map((file) => ({
    file,
    change: "added",
  }));
  const changed = (await changedFromBase(dir, git, baseCommit)).filter(
    (p) => select(p) && base.has(p),
  );
  for (const file of changed)
    restored.push({ file, change: (await exists(join(dir, file))) ? "modified" : "deleted" });
  if (changed.length > 0)
    await git(dir, ["checkout", baseCommit, "--", ...changed.map(literalPathspec)]);
  return restored.sort((a, b) => compareCodeUnits(a.file, b.file));
}

/**
 * Puts every file below `.github/workflows/` back as it is in the base commit and removes the added
 * ones; returns the paths that differed, in code unit order. Local and repeatable.
 */
export async function restoreWorkflowFiles(
  dir: string,
  base: ReadonlySet<string>,
  git: TreeGit,
  baseCommit: string,
): Promise<string[]> {
  assertBaseCommit(baseCommit);
  const before = await snapshotTree(dir);
  const added = await removeAddedFiles(dir, base, isWorkflowPath);
  const tracked = [...base].filter(isWorkflowPath).sort(compareCodeUnits);
  if (tracked.length === 0) return added;
  await git(dir, ["checkout", baseCommit, "--", ...tracked.map(literalPathspec)]);
  const after = await snapshotTree(dir);
  const changed = tracked.filter((path) => before.get(path) !== after.get(path));
  return [...added, ...changed].sort(compareCodeUnits);
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Bytes of a file looked at for a NUL byte, as git does to tell a binary file. */
const BINARY_PROBE_BYTES = 8000;

/** Whether the first bytes of an existing file hold a NUL byte. */
async function looksBinary(path: string): Promise<boolean> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(BINARY_PROBE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, BINARY_PROBE_BYTES, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

/** Most paths named in the note about restored files. */
const RESTORED_NOTE_FILES = 10;

/** The `gradle-wrapper.jar` path suffix of a Gradle wrapper. */
const WRAPPER_JAR = "gradle/wrapper/gradle-wrapper.jar";

const folderLabel = (path: string): string => {
  const folder = posix.dirname(path);
  return folder === "." ? "." : folder;
};

/**
 * Puts back, as in the base commit, what the crew cannot push or need not deliver: every binary file a
 * recipe changed or added, the other files of the Gradle wrapper beside a changed `gradle-wrapper.jar`
 * (a wrapper changes as a whole or not at all), and `build.gradle` and `settings.gradle` files beside a
 * `pom.xml`, which nothing the crew runs checks. Answers the paths that differed and the notes for the
 * pull request's text. Local and repeatable.
 */
export async function restoreRecipeFiles(
  dir: string,
  base: ReadonlySet<string>,
  git: TreeGit,
  baseCommit: string,
): Promise<{ files: string[]; notes: string[] }> {
  assertBaseCommit(baseCommit);
  const changed = await changedFromBase(dir, git, baseCommit);
  const numstat = nulFields(
    await git(dir, ["diff", "--numstat", "--no-renames", "-z", baseCommit, "--"]),
  );
  const binary = new Set<string>();
  for (const entry of numstat) {
    const [added, deleted, ...rest] = entry.split("\t");
    if (added === "-" && deleted === "-") binary.add(rest.join("\t"));
  }
  for (const path of changed) {
    if (base.has(path) || binary.has(path) || !(await exists(join(dir, path)))) continue;
    if (await looksBinary(join(dir, path))) binary.add(path);
  }
  const picked = new Set<string>(binary);
  for (const jar of binary) {
    if (!jar.endsWith(WRAPPER_JAR) && jar !== WRAPPER_JAR) continue;
    const wrapperDir = posix.dirname(jar);
    const root = posix.dirname(posix.dirname(wrapperDir));
    const at = (name: string): string => (root === "." ? name : posix.join(root, name));
    for (const path of [
      posix.join(wrapperDir, "gradle-wrapper.properties"),
      at("gradlew"),
      at("gradlew.bat"),
    ])
      picked.add(path);
  }
  const gradleNotes = new Map<string, string>();
  for (const path of changed) {
    const name = basename(path);
    if (name !== "build.gradle" && name !== "settings.gradle") continue;
    const folder = posix.dirname(path);
    const pom = folder === "." ? "pom.xml" : posix.join(folder, "pom.xml");
    if (!base.has(pom) && !(await exists(join(dir, pom)))) continue;
    picked.add(path);
    gradleNotes.set(
      path,
      `${name} in ${folderLabel(path)} still names the old Java version; the crew builds with Maven and did not change it.`,
    );
  }
  const restored = await restoreBaseFiles(dir, base, git, (p) => picked.has(p), baseCommit);
  const files = restored.map((r) => r.file);
  const notes = files
    .map((file) => gradleNotes.get(file))
    .filter((note): note is string => note !== undefined);
  const others = files.filter((file) => !gradleNotes.has(file)).sort(compareCodeUnits);
  if (others.length > 0) {
    const shown = others.slice(0, RESTORED_NOTE_FILES).join(", ");
    const more =
      others.length > RESTORED_NOTE_FILES ? ` and ${others.length - RESTORED_NOTE_FILES} more` : "";
    notes.push(
      `The recipe also changed ${shown}${more}; the crew cannot push such files, so they are as before.`,
    );
  }
  return { files, notes };
}

/** `git status`, `reset` and `clean` of a worktree take seconds; two minutes is a generous limit. */
const RESET_GIT_TIMEOUT_MS = 120_000;
/** `git status --porcelain` of a worktree with 100,000 changed files fits in 32 MiB. */
const RESET_GIT_MAX_BUFFER = 32 * 1024 * 1024;
const resetRunner = createGitRunner({
  timeoutMs: RESET_GIT_TIMEOUT_MS,
  maxBuffer: RESET_GIT_MAX_BUFFER,
});

/**
 * Gives the changed files the line endings of their base version (`restoreLineEndings`) and emits
 * `line_endings_kept` when it wrote one. A failure is emitted as `line_endings_failed` and does not
 * stop the module: the patch is then measured as it is.
 */
export async function keepBaseLineEndings(
  dir: string,
  files: readonly string[],
  baseCommit: string,
  emit: (kind: string, data?: CrewEvent["data"]) => void,
  env: EnvSource,
  git: TreeGit = latin1Git,
): Promise<string[]> {
  try {
    const written = await restoreLineEndings(dir, git, baseCommit, files);
    if (written.length > 0) emit("line_endings_kept", { files: written.length });
    return written;
  } catch (error) {
    emit("line_endings_failed", { reason: redact(errorText(error), env) });
    return [];
  }
}

/** `git init` of an empty directory takes milliseconds; 30 s is a generous limit. */
const GIT_INIT_TIMEOUT_MS = 30_000;
/** `git init --quiet` prints nothing on success; 64 KiB holds any error message. */
const GIT_INIT_MAX_BUFFER = 64 * 1024;
/** Reads the same limits as the shared runner uses for its other calls. */
const gitRunner = createGitRunner({
  timeoutMs: GIT_INIT_TIMEOUT_MS,
  maxBuffer: GIT_INIT_MAX_BUFFER,
});
/** `ls-tree` of a large repository and `checkout` of its workflow files are local and take seconds. */
const GIT_TREE_TIMEOUT_MS = 60_000;
/** `ls-tree -r --name-only` of a repository with some 100,000 files fits in 32 MiB. */
const GIT_TREE_MAX_BUFFER = 32 * 1024 * 1024;
const treeRunner = createGitRunner({
  timeoutMs: GIT_TREE_TIMEOUT_MS,
  maxBuffer: GIT_TREE_MAX_BUFFER,
});
const treeGit: TreeGit = async (cwd, args) => (await treeRunner({ cwd, args })).stdout;

/**
 * OpenRewrite finds the Git repository of a project by walking up from it and skips every file that
 * repository ignores. A worktree below SUNSET_HOME that has no `.git` of its own, inside a checkout
 * that ignores SUNSET_HOME, would then have all its sources skipped and the recipe would change
 * nothing, with a successful exit. A repository of its own in the worktree stops the walk. Returns
 * true when one was created.
 */
export async function ensureOwnGitRoot(
  dir: string,
  env: EnvSource = process.env,
): Promise<boolean> {
  assertWorktreeInHome(dir, env);
  try {
    await stat(join(dir, ".git"));
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await gitRunner({
    args: ["init", "--quiet", "--initial-branch=main", dir],
    env: { GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  return true;
}

const REWRITE_PLUGIN = "org.openrewrite.maven:rewrite-maven-plugin:";

/**
 * Arguments of a step after the executable. For the OpenRewrite plugin these properties are added,
 * and `scripts/prime-maven.sh` adds the same:
 * - `rewrite.pomCacheDirectory`: the plugin's own cache of POMs and version lists, below SUNSET_HOME.
 *   By default it lives in the user's home, which a sandbox may not allow it to write, and an
 *   offline run then cannot find the versions it needs (for example the JAXB API) and silently
 *   adds nothing.
 * - `user.home`: recipes such as the Spring Security one unpack type tables into
 *   `$HOME/.rewrite/classpath` while they run. That folder is outside SUNSET_HOME and a sandbox
 *   may keep it read-only; the run then fails with a read-only file system error. The Maven
 *   process gets a home below SUNSET_HOME instead (the local repository is passed explicitly).
 * - `maven.main.skip` and `maven.test.skip`, only when the module's Java level is already above
 *   the JDK of the step (the project was migrated before, and would not compile on that JDK).
 *   Otherwise the run compiles, because in a project with several modules the plugin needs the
 *   compiled classes of the other modules to know their types.
 */
export function stepArgs(
  command: readonly string[],
  context?: { jdk: number; javaLevel?: number | undefined },
  packDir?: string,
): string[] {
  const rest = command.slice(1);
  const args = packDir === undefined ? rest : expandPackPlaceholders(rest, packDir);
  if (!args.some((a) => a.startsWith(REWRITE_PLUGIN))) return args;
  const migrated = context?.javaLevel !== undefined && context.javaLevel > context.jdk;
  return [
    ...args,
    `-Drewrite.pomCacheDirectory=${sunsetPath(["rewrite-cache"])}`,
    `-Duser.home=${sunsetPath(["rewrite-home"])}`,
    ...(migrated ? ["-Dmaven.main.skip=true", "-Dmaven.test.skip=true"] : []),
  ];
}

/**
 * The lowest Java level of the modules under `dir`, or undefined when none is known or the POMs
 * cannot be read. The lowest is the safe one: skipping compilation needs every module migrated.
 */
export async function moduleJavaLevel(dir: string): Promise<number | undefined> {
  try {
    const levels = (await readReactor(dir)).modules.flatMap((m) =>
      m.java === undefined ? [] : [m.java.level],
    );
    return levels.length === 0 ? undefined : Math.min(...levels);
  } catch {
    return undefined;
  }
}

/** Marker lines of a Maven run that is no success even with exit code 0: a plugin that could not resolve something. */
export function resolutionProblem(
  output: string,
  reactorIds: ReadonlySet<string> = new Set(),
): boolean {
  const markers = CONFLICTS.filter((c) => c.kind === "unresolved").map((c) => c.marker);
  return output.split("\n").some((line) => {
    if (!markers.some((m) => line.includes(m))) return false;
    // A module of the reactor itself is no missing artifact: offline, the plugin warns about its
    // siblings and still works. The line is excused only when it names no other coordinate.
    let rest = line;
    let namesReactor = false;
    for (const id of reactorIds) {
      // Whole coordinates only: no coordinate character before the id, and a `:` right after it.
      const whole = new RegExp(`(?<![\\w.-])${escapeRegExp(id)}(?=:)`, "g");
      const next = rest.replace(whole, " ");
      if (next !== rest) {
        namesReactor = true;
        rest = next;
      }
    }
    return !(namesReactor && !hasForeignCoordinate(rest));
  });
}

/** Escapes every regular-expression metacharacter of a literal string. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NAME_CHAR = /^[\w-]$/;
const GROUP_CHAR = /^[\w.-]$/;

/**
 * True when the text holds a `group.id:artifact` coordinate: a token that starts with a letter, has at
 * least one `.` (never doubled, never last) among letters, digits, `_`, `-` and `.` before a `:`, and
 * at least one of letters, digits, `_` or `-` right after the `:`. One pass over the text, no regular
 * expression with repetition, so the time is linear in the length of the line.
 */
function hasForeignCoordinate(text: string): boolean {
  let runStart = 0; // start of the current run of group characters
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (GROUP_CHAR.test(ch)) continue;
    if (ch === ":" && i > runStart && NAME_CHAR.test(text.charAt(i + 1))) {
      if (groupBeforeColon(text.slice(runStart, i))) return true;
    }
    runStart = i + 1;
  }
  return false;
}

/** Whether a run of `[\w.-]` characters ends in `letter...dot...name`, with no empty dotted part. */
function groupBeforeColon(run: string): boolean {
  if (run.endsWith(".")) return false;
  // Only the part after the last `..` can belong to a coordinate.
  const tail = run.slice(run.lastIndexOf("..") + 1 || 0);
  const start = tail.search(/[A-Za-z]/);
  return start >= 0 && tail.indexOf(".", start) >= 0;
}

/** The `groupId:artifactId` of every module of the reactor under `dir`; empty when the POMs cannot be read. */
async function reactorModuleIds(dir: string): Promise<Set<string>> {
  try {
    return new Set((await readReactor(dir)).modules.map((m) => m.id));
  } catch {
    return new Set();
  }
}

export async function codemod(input: CodemodInput, ctx: CodemodContext): Promise<CodemodResult> {
  const env = ctx.env ?? process.env;
  const clean: Clean = (text) => untrusted(shorten(redact(text, env)));
  const emit = (kind: string, data?: CrewEvent["data"]): void =>
    ctx.emit({
      ts: (ctx.now?.() ?? new Date()).toISOString(),
      epoch: ctx.epoch,
      agent: "codemod",
      kind,
      repo: input.repo,
      module: input.module,
      ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
      ...(data === undefined ? {} : { data }),
    });
  const runner = ctx.runner ?? runMaven;
  const maven = {
    cwd: input.dir,
    timeoutMs: ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ...(ctx.localRepo === undefined ? {} : { localRepo: ctx.localRepo }),
    ...(ctx.offline === undefined ? {} : { offline: ctx.offline }),
  };
  const retriedBefore = input.environmentRetries ?? 0;
  /** The crew's reset of a worktree; its events join the codemod's own. */
  const defaultReset = async (dir: string, baseCommit: string): Promise<void> => {
    await resetWorktreeToBase(
      dir,
      baseCommit,
      {
        run: resetRunner,
        emit: (e) =>
          ctx.emit({
            ts: (ctx.now?.() ?? new Date()).toISOString(),
            epoch: ctx.epoch,
            agent: "codemod",
            ...e,
          }),
        env,
      },
      { repo: input.repo, module: input.module },
    );
  };
  /** `retry` for a machine failure, or `parked` with reason `environment` past the limit. */
  const machineFailure = (
    reason: string,
    data: CrewEvent["data"],
  ): { state: CodemodState; reason: string; environmentRetries: number } => {
    const environmentRetries = retriedBefore + 1;
    if (environmentRetries > ctx.maxEnvironmentRetries) {
      const parked = `environment: the machine failed again after ${retriedBefore} environment retries this night (limit ${ctx.maxEnvironmentRetries}); ${reason}`;
      emit("module_parked", {
        ...data,
        reason: parked,
        cause: "environment",
        environmentRetries: retriedBefore,
      });
      return { state: "parked", reason: parked, environmentRetries: retriedBefore };
    }
    emit("module_retry", { ...data, reason, cause: "environment", environmentRetries });
    return { state: "retry", reason, environmentRetries };
  };
  emit("codemod_started", { pack: input.pack.name, steps: input.pack.codemod.length });
  try {
    assertWorktreeInHome(input.dir, env);
  } catch (error) {
    const reason = redact(errorText(error), env);
    emit("module_parked", { reason });
    return {
      patchHash: patchHashOf([], new Map()),
      changedFiles: [],
      residue: {
        compileErrors: [],
        failingTests: [],
        dependencyConflicts: [],
        forbiddenImports: [],
      },
      restoredTestFiles: [],
      restoredWorkflowFiles: [],
      classMajors: [],
      state: "parked",
      reason,
      environmentRetries: retriedBefore,
    };
  }
  try {
    const beforeHashes = await snapshotTree(input.dir);
    const testBytes = new Map<string, Buffer>();
    const workflowBytes = new Map<string, Buffer>();
    for (const path of beforeHashes.keys()) {
      if (isTestPath(path)) testBytes.set(path, await readFile(join(input.dir, path)));
      if (isWorkflowPath(path)) workflowBytes.set(path, await readFile(join(input.dir, path)));
    }
    // The junit5 pack changes test files: they are compared method by method, not restored.
    const testMigration = input.pack.challengeMode === "test-migration";
    const migrationBefore = testMigration
      ? await (
          ctx.migrationBefore ??
          ((i) => snapshotForMigration(resolveModuleDir(i.dir, i.modulePath)))
        )({
          repo: input.repo,
          module: input.module,
          dir: input.dir,
          modulePath: input.modulePath,
        })
      : undefined;
    if (testMigration) emit("test_migration_mode", { pack: input.pack.name });

    const empty: Residue = {
      compileErrors: [],
      failingTests: [],
      dependencyConflicts: [],
      forbiddenImports: [],
    };
    const initialised = await ensureOwnGitRoot(input.dir, env);
    if (initialised) emit("worktree_git_initialised", { dir: input.dir });
    for (const step of input.pack.codemod) {
      const javaLevel = await moduleJavaLevel(input.dir);
      emit("codemod_step_started", { step: step.id, jdk: step.jdk });
      let run: MavenResult | undefined;
      let failure: string | undefined;
      let missingProgram = false;
      let thrownMachine: string | undefined;
      try {
        run = await runner({
          ...maven,
          args: stepArgs(step.command, { jdk: step.jdk, javaLevel }, resolve(input.pack.dir)),
          // The pack folder alone, and only for a step that names it; never the repository root.
          ...(step.command.some((a) => a.includes("{packDir}"))
            ? { readable: [resolve(input.pack.dir)] }
            : {}),
          javaHome: jdkHome(step.jdk, env),
          tailChars: STEP_TAIL_CHARS,
        });
        if (run.timedOut) failure = `timed out after ${maven.timeoutMs} ms`;
        else if (run.exitCode !== 0) failure = `exited with ${String(run.exitCode)}`;
        else if (resolutionProblem(run.outputTail, await reactorModuleIds(input.dir)))
          failure = "the plugin reported a resolution problem";
      } catch (error) {
        failure = errorText(error);
        missingProgram = isMissingProgram(error);
        // A report the machine cut off (full disk, killed process) is the machine's, as is an errno.
        thrownMachine = missingProgram ? undefined : errorEnvironmentCause(error);
      }
      if (failure !== undefined) {
        // The error lines of the whole kept tail, not its last characters, which are Maven's help text.
        const found =
          run === undefined
            ? []
            : buildLogFindings(run.outputTail, {
                maxLines: STEP_FINDING_LINES,
                maxChars: STEP_FINDING_CHARS,
                env,
                root: input.dir,
              }).slice(0, STEP_FINDING_LINES);
        const tail =
          found.length > 0
            ? found.join("; ")
            : run === undefined
              ? ""
              : run.outputTail.slice(-MAX_TEXT).trim();
        const marker = found.length > 0 ? "; " : "; end of Maven's output: ";
        const reason = `codemod step ${step.id} failed: ${failure}${tail === "" ? "" : `${marker}${tail}`}`;
        emit("codemod_step_failed", {
          step: step.id,
          reason: redact(failure, env),
          ...(run === undefined ? {} : { output: { ...clean(run.outputTail.slice(-MAX_TEXT)) } }),
        });
        const machine = run?.environmentCause ?? thrownMachine;
        const failed = {
          patchHash: patchHashOf([], beforeHashes),
          changedFiles: [],
          residue: empty,
          restoredTestFiles: [],
          restoredWorkflowFiles: [],
          classMajors: [],
        };
        if (machine === undefined && !missingProgram && !initialised) {
          // The codemods only give the worker a head start: a fault of the module or the recipe does
          // not end the module. The worktree is the base commit again, the worker does all of it.
          let undone = false;
          try {
            await (ctx.resetWorktree ?? defaultReset)(input.dir, input.baseCommit);
            undone = true;
          } catch (error) {
            emit("codemod_reset_failed", { step: step.id, reason: redact(errorText(error), env) });
          }
          if (undone) {
            const shown = redact(reason, env);
            const note = `${shown}\n${CODEMOD_SKIPPED_SENTENCE}`;
            const handed = `${CODEMOD_SKIPPED_REASON}: the codemods failed in step ${step.id}, so the worker starts from the original code`;
            emit("codemod_skipped", { step: step.id, reason: shown });
            emit("handed_to_migrator", { reason: handed });
            return {
              ...failed,
              patchHash: EMPTY_PATCH_HASH,
              state: "migrator",
              reason: handed,
              environmentRetries: retriedBefore,
              bodyNotes: [
                `The codemods failed in step ${step.id}, so the worker started from the original code.`,
              ],
              skippedStep: { step: step.id, reason: shown, note },
            };
          }
        }
        if (machine === undefined) {
          // Without Maven no step can run on this machine; a retry would not find it either.
          emit("module_parked", {
            reason: redact(reason, env),
            ...(missingProgram ? { cause: "machine" } : {}),
          });
          return {
            ...failed,
            state: "parked",
            reason: redact(reason, env),
            environmentRetries: retriedBefore,
            ...(missingProgram ? { machineFault: true as const } : {}),
          };
        }
        return {
          ...failed,
          ...machineFailure(redact(`${machine}: ${reason}`, env), { machine }),
        };
      }
      emit("codemod_step_done", { step: step.id, durationMs: run?.durationMs ?? 0 });
    }

    // Build output of the steps is not a change; removing it is local and repeatable.
    for (const target of await findTargetDirs(input.dir))
      await rm(target, { recursive: true, force: true });
    // The base commit's files: a worktree kept from an earlier run may hold files a recipe added then,
    // which the snapshot taken before the steps already counts. A repository just made has none.
    let baseFiles: Set<string> | undefined;
    if (!initialised) {
      try {
        baseFiles = await baseTreeFiles(input.dir, ctx.git ?? treeGit, input.baseCommit);
      } catch (error) {
        emit("base_tree_unavailable", { reason: redact(errorText(error), env) });
      }
    }
    // With a base commit, test files go back to it: a kept worktree may hold test files an earlier
    // run changed or added, which the snapshot taken before the steps would keep.
    const restored: RestoredTestFile[] = testMigration
      ? []
      : baseFiles === undefined
        ? await restoreFiles(
            input.dir,
            testBytes,
            await snapshotTree(input.dir),
            beforeHashes,
            isTestPath,
          )
        : await restoreBaseFiles(
            input.dir,
            baseFiles,
            ctx.git ?? treeGit,
            isTestPath,
            input.baseCommit,
          );
    for (const r of restored) emit("test_file_restored", { file: r.file, change: r.change });
    // The crew's token may not write workflow files: they are put back, a person updates them.
    const restoredWorkflowFiles =
      baseFiles === undefined
        ? (
            await restoreFiles(
              input.dir,
              workflowBytes,
              await snapshotTree(input.dir),
              beforeHashes,
              isWorkflowPath,
            )
          ).map((r) => r.file)
        : await restoreWorkflowFiles(input.dir, baseFiles, ctx.git ?? treeGit, input.baseCommit);
    if (restoredWorkflowFiles.length > 0)
      emit("workflow_files_restored", { files: restoredWorkflowFiles });
    // Binary files and Gradle files of a Maven module: not the crew's to push, nothing it runs checks them.
    let restoredRecipeFiles: string[] = [];
    let bodyNotes: string[] = [];
    if (baseFiles !== undefined) {
      const recipe = await restoreRecipeFiles(
        input.dir,
        baseFiles,
        ctx.git ?? treeGit,
        input.baseCommit,
      );
      restoredRecipeFiles = recipe.files;
      bodyNotes = recipe.notes;
      if (recipe.files.length > 0) emit("recipe_files_restored", { files: recipe.files });
    }
    // OpenRewrite writes the project's line ending, not the file's: lines whose text did not change
    // must not come back with another ending. Before the changed files and the patch hash are read.
    if (baseFiles !== undefined)
      await keepBaseLineEndings(
        input.dir,
        await changedFromBase(input.dir, ctx.git ?? treeGit, input.baseCommit),
        input.baseCommit,
        emit,
        env,
      );

    const after = await snapshotTree(input.dir);
    // The patch is measured against the base commit, never against what the worktree held when the
    // step began: a worktree kept from an earlier night may already hold the migrated files. Only a
    // directory without a base commit (a repository just made) is measured from the snapshot.
    const changedFiles =
      baseFiles === undefined
        ? diffSnapshots(beforeHashes, after)
        : await changedFromBase(input.dir, ctx.git ?? treeGit, input.baseCommit);
    const patchHash = patchHashOf(changedFiles, after);
    emit("codemod_patch", {
      patchHash,
      changedFiles,
      measuredAgainst: baseFiles === undefined ? "snapshot" : "base",
    });

    const jdk = jdkForClassMajor(input.pack.checks.classMajor);
    emit("build_started", { jdk });
    let build: MavenResult | Error;
    try {
      build = await runner({
        ...maven,
        args: ["--fail-at-end", "test"],
        javaHome: jdkHome(jdk, env),
        tailChars: BUILD_TAIL_CHARS,
      });
    } catch (error) {
      // The machine, not the module, failed: also a report cut off by a full disk or a killed run.
      const machine = isMissingProgram(error) ? undefined : errorEnvironmentCause(error);
      if (machine !== undefined) {
        const reason = `the machine failed during the build, not the module; retry later: ${redact(`${machine}: ${errorText(error)}`, env)}`;
        emit("build_failed", { reason, cause: "environment" });
        return {
          patchHash,
          changedFiles,
          residue: { ...empty },
          restoredTestFiles: restored,
          restoredWorkflowFiles,
          ...(restoredRecipeFiles.length === 0 ? {} : { restoredRecipeFiles }),
          ...(bodyNotes.length === 0 ? {} : { bodyNotes }),
          classMajors: [],
          ...machineFailure(reason, { machine: redact(machine, env) }),
        };
      }
      if (error instanceof UnreadableReportError) {
        // Maven ran; a cut-off report is named below with what can still be read of it.
        build = { ...error.build, results: {} };
        emit("build_report_unreadable", {
          classes: error.failures.filter((f) => f.unreadable === true).map((f) => f.className),
        });
      } else build = error instanceof Error ? error : new Error(String(error));
    }
    const residue: Residue = { ...empty };
    if (build instanceof Error) {
      residue.unexplainedFailure = clean(`the build could not start: ${build.message}`);
      emit("build_failed", { reason: redact(build.message, env) });
    } else {
      residue.compileErrors = parseCompileErrors(build.outputTail, input.dir, clean);
      residue.dependencyConflicts = parseDependencyConflicts(build.outputTail, clean);
      const reports = await collectReports(input.dir);
      residue.failingTests = parseFailingTests(await loadReportFiles(input.dir, reports), clean);
      emit("build_done", {
        exitCode: build.exitCode,
        timedOut: build.timedOut,
        durationMs: build.durationMs,
      });
      const explained =
        residue.compileErrors.length +
          residue.failingTests.length +
          residue.dependencyConflicts.length >
        0;
      if ((build.timedOut || build.exitCode !== 0) && !explained) {
        residue.unexplainedFailure = clean(
          build.timedOut
            ? `the build timed out after ${maven.timeoutMs} ms`
            : unexplainedText(build.outputTail),
        );
        emit("build_failed", { exitCode: build.exitCode, timedOut: build.timedOut });
      }
    }
    residue.forbiddenImports = await findForbiddenImports(
      input.dir,
      input.pack.checks.forbiddenImports,
    );
    const classMajors = [...new Set((await scanClassVersions(input.dir)).map((c) => c.major))].sort(
      (a, b) => a - b,
    );
    const counts = {
      compileErrors: residue.compileErrors.length,
      failingTests: residue.failingTests.length,
      dependencyConflicts: residue.dependencyConflicts.length,
      forbiddenImports: residue.forbiddenImports.length,
      unexplained: residue.unexplainedFailure !== undefined,
    };
    emit("residue", { ...counts, classMajors });

    const base = {
      patchHash,
      changedFiles,
      residue,
      restoredTestFiles: restored,
      restoredWorkflowFiles,
      ...(restoredRecipeFiles.length === 0 ? {} : { restoredRecipeFiles }),
      ...(bodyNotes.length === 0 ? {} : { bodyNotes }),
      classMajors,
      environmentRetries: retriedBefore,
    };
    if (restored.length > 0 && residue.compileErrors.length > 0) {
      // The frozen tests stay as they are; main code or the POM may still keep what they need.
      const reason = `${RESTORED_TESTS_REASON}: the codemod changed ${restored.length} test file(s); with them restored the module does not compile`;
      emit("handed_to_migrator", { reason, ...counts, restored: restored.map((r) => r.file) });
      return { ...base, state: "migrator", reason };
    }
    if (!residueIsEmpty(residue)) {
      const reason = "the codemod left a residue";
      emit("handed_to_migrator", { reason, ...counts });
      return { ...base, state: "migrator", reason };
    }
    emit("challenge_started");
    const packageBefore = ctx.packageBefore;
    let verdict: Verdict;
    try {
      const moduleDir = resolveModuleDir(input.dir, input.modulePath);
      verdict =
        migrationBefore === undefined
          ? await (ctx.challenge ?? challengeModule)(input.manifest, moduleDir, {
              ...maven,
              repoGuard: {
                repoRoot: input.dir,
                baseCommit: input.baseCommit,
                modulePath: input.modulePath,
              },
              javaHome: jdkHome(jdk, env),
              ...(packageBefore === undefined
                ? {}
                : {
                    packageBefore: () => packageBefore({ repo: input.repo, module: input.module }),
                  }),
              emit: (kind, data) => emit(kind, data),
            })
          : await (ctx.challengeTestMigration ?? challengeTestMigration)(
              migrationBefore,
              input.manifest,
              moduleDir,
              {
                ...maven,
                ...(ctx.runner === undefined ? {} : { runner: ctx.runner }),
                javaHome: jdkHome(jdk, env),
                emit: (kind, data) => emit(kind, data),
              },
            );
    } catch (error) {
      const reason = `the Challenger failed: ${redact(errorText(error), env)}`;
      emit("challenge_failed", { reason });
      return { ...base, state: "migrator", reason };
    }
    // A refusal is the module's fault whatever else failed; only a verdict without one can be retried.
    const refused = !verdict.ok && verdict.refusals.length > 0;
    // Packaging the machine could not check, alone, after a retry: go on with it reported not_run.
    const packagingOnly = retriedBefore >= 1 ? packagingOnlyMachineFault(verdict) : undefined;
    if (packagingOnly !== undefined)
      emit("package_not_checked", {
        detail: redact(packagingOnly.detail, env),
        environmentRetries: retriedBefore,
      });
    const machineCheck =
      refused || packagingOnly !== undefined
        ? undefined
        : verdict.checks.find((c) => c.cause === "environment");
    if (machineCheck !== undefined) {
      const reason = `the machine failed during the check ${machineCheck.name}, not the module; retry later: ${redact(machineCheck.detail, env)}`;
      return { ...base, ...machineFailure(reason, { check: machineCheck.name }), verdict };
    }
    if (verdict.ok && verdict.requiresApproval === true) {
      // test-migration mode: never merged without a person's approval.
      const reason = "no residue and the Challenger passed; a person must approve the merge";
      emit("approval_required", { reason, patchHash });
      emit("module_awaiting_approval", { reason, patchHash });
      return { ...base, state: "awaiting_approval", reason, verdict };
    }
    if (verdict.ok) {
      const reason = "no residue and the Challenger passed";
      emit("module_codemod_only", { reason, patchHash });
      return { ...base, state: "codemod-only", reason, verdict };
    }
    const reason = "the Challenger refused the codemod's output";
    emit("challenge_refused", {
      reasons: [...new Set(verdict.refusals.map((r) => r.reason))].sort(compareCodeUnits),
    });
    emit("handed_to_migrator", { reason });
    return { ...base, state: "migrator", reason, verdict };
  } catch (error) {
    emit("codemod_failed", { reason: redact(errorText(error), env) });
    throw error;
  }
}
