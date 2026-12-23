/**
 * The Migrator hands what the Codemod left (the residue) to Tirion, one attempt at a time, and asks
 * the Challenger after each attempt. A refusal becomes evidence in the next task file. A run that
 * failed or hit its cost cap but left a new patch nobody judged yet is judged too.
 *
 * Attempt state is durable: `migrator-attempts.jsonl` in the run directory records each attempt's
 * start, Tirion's outcome, the patch hash and the verdict, and `runTirion`'s own session journal
 * answers a finished Tirion task from its record. A restart continues where it stopped and never
 * runs Tirion again for an attempt whose outcome is recorded.
 *
 * The worktree is a disposable local copy below SUNSET_HOME: restoring frozen tests and writing
 * task files are local and repeatable, so none of them goes through `effect()`.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ChallengeOptions,
  challenge as challengeModule,
  groupFailures,
  leavesBase,
  type Manifest,
  type MavenRunner,
  MISSING_PROGRAM_TEXT,
  NO_MESSAGE,
  packagingOnlyMachineFault,
  resolveModuleDir,
  runMaven,
} from "@sunset-shift/challenger";
import {
  type AccountRefusal,
  appendJsonLine,
  attemptCapUsd,
  type CrewEvent,
  compareCodeUnits,
  type EnvSource,
  type JsonObject,
  type JsonValue,
  type Refusal,
  readJsonLines,
  redact,
  sunsetPath,
  type Verdict,
} from "@sunset-shift/core";
import {
  type Admission,
  aiEvaluationClient,
  dataBlock,
  frozenHookScript,
  frozenHooksDocument,
  frozenListText,
  headCommit,
  type InjectionHit,
  isTaskTooLarge,
  MAX_TASK_BYTES,
  type PromptInjectionClient,
  type RepoText,
  requireAdmitted,
  runGit,
  runTirion,
  scanUntrusted,
  type TirionTask,
  type TirionWorkerContext,
  type WorkerGit,
  type WorkerOutcome,
} from "@sunset-shift/tools";
import type { RecipePack } from "../recipes/pack.js";
import {
  type BuildInstructions,
  buildInstructions,
  permissionResumeNote,
  refusalEventData,
  refusedCommandKind,
  refusedCommandNote,
  runCrewBuild,
  streamBrokenNote,
} from "./build-text.js";
import {
  firstErrorLine,
  isPermissionRefusal,
  MAX_PERMISSION_RESUMES,
  PERMISSION_REFUSED,
} from "./characterizer.js";
import {
  baseTreeFiles,
  changedFromBase,
  diffSnapshots,
  isWorkflowPath,
  keepBaseLineEndings,
  literalPathspec,
  patchHashOf,
  RESTORED_TESTS_REASON,
  type Residue,
  type RestoredTestFile,
  restoreWorkflowFiles,
  snapshotTree,
} from "./codemod.js";
import { noSessionRetry } from "./no-session.js";
import {
  clearStreamRow,
  isStreamBroken,
  MAX_STREAM_BREAK_ROW,
  MAX_STREAM_BREAKS,
  noteStreamEnd,
} from "./stream-broken.js";

/** A lesson of the failure memory (task 015). Only `active` lessons reach a task file. */
export interface Lesson {
  id: string;
  text: string;
  active: boolean;
}

export type LessonSource = (signature: string) => Promise<Lesson[]>;

export interface MigratorModule {
  repo: string;
  module: string;
  /** Worktree of the module, below SUNSET_HOME. */
  dir: string;
  /** Folder of the module from the repository root (`.` for the root); the Challenger judges it. */
  modulePath: string;
  /**
   * The base commit recorded for the worktree (`prepareWorktree`): every attempt's patch is measured
   * against it, never against `HEAD`, which Tirion may move. Unused in a directory without a commit.
   */
  baseCommit: string;
  goal: string;
  pack: Pick<RecipePack, "name" | "guide">;
  residue: Residue;
  /** Frozen test paths, relative to the worktree. */
  frozenTests: readonly string[];
  /** Locked manifest of the module, for the Challenger. */
  manifest: Manifest;
  /** Text from the repository (README, comments, commit messages) for the task file. */
  repoTexts: readonly RepoText[];
  /**
   * Set when the module is sent back after the Gatekeeper refused a patch this module already
   * passed. `round` (1, 2, ...) keeps its journal and task files apart from the earlier round;
   * `attempts` earlier attempts count against the limit, and `evidence` reaches the next task file.
   */
  retryFrom?: { round: number; attempts: number; patchHash: string; evidence: AttemptEvidence[] };
  /**
   * Refusals of the Challenger run after the codemod (attempt 0), such as `package_failed` with
   * its error lines: they reach every task file of this round, like an attempt's own refusals.
   */
  codemodEvidence?: readonly AttemptEvidence[];
  /**
   * The Challenger's refusals of earlier attempts that still hold, as `reason: first line`. Shown in
   * every task file of a round sent back, apart from the reviewer's findings.
   */
  standingRefusals?: readonly string[];
  /**
   * What people wrote when they refused earlier patches of this module in the approval inbox (never
   * GitHub comments), newest first. Every task file names them; they loosen no rule of the task.
   */
  personRefusals?: readonly string[];
  /** A lower attempt limit of the repository's `.sunset.yml`; never raises the context's limit. */
  maxAttempts?: number;
  /**
   * Modules of this repository not finished yet, this one included, asked when an attempt starts:
   * the repository's budget left is shared among them. Default 1.
   */
  openModules?: () => number;
}

/** Why an earlier attempt of the module did not pass. */
export interface AttemptEvidence {
  attempt: number;
  kind: "refused" | "tirion_failed";
  reason: string;
  /** First line as logs show it; further lines are detail (compiler errors, `[ERROR]` lines). */
  evidence: string;
  file?: string;
  line?: number;
  /** The failing test of a refusal; such refusals are grouped by `cause` in the task file. */
  test?: string;
  /** Root cause of that test's failure: repository text, redacted. */
  cause?: string;
}

export interface TaskAttempt {
  number: number;
  limit: number;
  /** Body of `.tirion/agents/migrator.md`, without its front matter. */
  agentBody: string;
  lessons: readonly Lesson[];
  evidence: readonly AttemptEvidence[];
  /** How to build offline; absent when the context has no JDK. */
  build?: BuildInstructions;
}

export type MigratorState = "passed" | "parked" | "retry";

export interface MigratorResult {
  state: MigratorState;
  reason: string;
  /** Attempts counted against the limit. */
  attempts: number;
  environmentRetries: number;
  patchHash?: string;
  verdict?: Verdict;
  injection?: InjectionHit;
  /** The Omega subagent session of the Tirion run that wrote the passed patch (the release gate's input). */
  workerSessionId?: string;
  /** Workflow files Tirion changed or added this run, put back as in the base commit. */
  restoredWorkflowFiles?: string[];
  /**
   * Tirion's worker failed before a session started: the crew's own machine, not the module (task
   * 067). Not journaled as final, so the module runs again after a restart.
   */
  machineFault?: boolean;
  /** The provider refused the account (task 104); state `retry`, nothing counted. */
  accountRefused?: AccountRefusal;
  /**
   * Tirion's own last answer (its outcome's plain words, redacted), on a passed patch or one that
   * repeats a judged patch. The pipeline hands it back as data when the patch did not change.
   */
  answer?: string;
  /**
   * The Challenger's refusals of this run's own attempts (kind `refused`, redacted), oldest first; the
   * pipeline keeps them for later rounds. Absent when there are none.
   */
  attemptRefusals?: AttemptEvidence[];
}

export interface MigratorContext {
  epoch: string;
  emit: (event: CrewEvent) => void;
  /** Context of `runTirion`; its `runDir` also holds the migrator's journal and task files. */
  worker: TirionWorkerContext;
  admission: Pick<Admission, "kit">;
  lessons: LessonSource;
  /** `maxAttemptsPerModule` of `config/nightly.json`. */
  maxAttemptsPerModule: number;
  /** `maxEnvironmentRetries` of `config/nightly.json`, shared with the Codemod. */
  maxEnvironmentRetries: number;
  /** Tirion's `--timeout` per attempt, in seconds. */
  timeoutS: number;
  /**
   * The fixed cap of one attempt (`sessionCapUsd`). With `shareBudget`, the floor of the cap worked out
   * at each attempt's start from what is left of the budget.
   */
  maxUsd: number;
  /**
   * Each attempt's cap comes from what is left of the repository's and the night's budget in
   * `worker.budget` (`attemptCapUsd`); without it every attempt gets `maxUsd`.
   */
  shareBudget?: boolean;
  configSet?: string;
  env?: EnvSource;
  challenge?: (manifest: Manifest, dir: string, options: ChallengeOptions) => Promise<Verdict>;
  challengeOptions?: Omit<ChallengeOptions, "emit">;
  /** Default: the `@future-agi/ai-evaluation` client when both FI keys are set. */
  injectionClient?: PromptInjectionClient;
  /** The agent file; default `.tirion/agents/migrator.md` of this repository. */
  agentFile?: string;
  git?: WorkerGit;
  /** The frozen-path hook script; `null` runs without the hook. Default: the built guard. */
  hookScript?: string | null;
  /** The JDK of the pack's target: Tirion's build command and the dependency resolution use it. */
  javaHome?: string;
  /** Maven local repository shared with the Challenger; default `<SUNSET_HOME>/m2`. */
  localRepo?: string;
  /** Default `runMaven`; tests pass a fake. */
  maven?: MavenRunner;
  /** Longest `dependency:go-offline`; default {@link DEFAULT_RESOLVE_TIMEOUT_MS}. */
  resolveTimeoutMs?: number;
}

// The permission resume constants live with the characterizer, which uses them too (task 074).
export { MAX_PERMISSION_RESUMES, PERMISSION_REFUSED };
/** Downloading the dependencies of a real module takes minutes; the Challenger's builds get 30. */
export const DEFAULT_RESOLVE_TIMEOUT_MS = 30 * 60_000;
/** Console tail kept to name the first error of a failed resolution. */
const RESOLVE_TAIL_CHARS = 20_000;

const isPomPath = (path: string): boolean => path === "pom.xml" || path.endsWith("/pom.xml");

function localRepoOf(ctx: Pick<MigratorContext, "localRepo">, env: EnvSource): string {
  return ctx.localRepo ?? sunsetPath(["m2"], env);
}

/**
 * Jar files below `root` created at or after `since` (ms): the artifacts a resolution fetched.
 * Maven sets a downloaded jar's `mtime` to the server's date, so the change time `ctimeMs` is
 * used: setting `mtime` updates it (see the test). Only `.jar` files are stat'ed, those of one
 * directory together; the walk is one `readdir` per directory.
 */
export async function countArtifacts(root: string, since: number): Promise<number> {
  let count = 0;
  const visit = async (dir: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const jars = entries.filter((e) => e.isFile() && e.name.endsWith(".jar"));
    const times = await Promise.all(
      jars.map((e) =>
        stat(join(dir, e.name)).then(
          (s) => s.ctimeMs,
          () => 0,
        ),
      ),
    );
    count += times.filter((t) => t + 2000 >= since).length;
    for (const entry of entries) if (entry.isDirectory()) await visit(join(dir, entry.name));
  };
  await visit(root);
  return count;
}

/**
 * Fetches the dependencies and plugins of the worktree with network, outside Tirion: through
 * `runMaven` (allow-listed environment, time limit, the shared local repository), under the target
 * JDK. Emits `dependencies_resolved` or `dependencies_unresolved`; never throws.
 */
export async function resolveDependencies(
  input: Pick<MigratorModule, "dir">,
  ctx: Pick<MigratorContext, "javaHome" | "localRepo" | "maven" | "resolveTimeoutMs">,
  emit: (kind: string, data?: JsonObject) => void,
  env: EnvSource,
): Promise<boolean> {
  if (ctx.javaHome === undefined) {
    emit("dependencies_unresolved", { artifacts: 0, reason: "no JDK is configured" });
    return false;
  }
  const localRepo = localRepoOf(ctx, env);
  const started = Date.now();
  try {
    const result = await (ctx.maven ?? runMaven)({
      cwd: input.dir,
      args: ["dependency:go-offline"],
      javaHome: ctx.javaHome,
      timeoutMs: ctx.resolveTimeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS,
      localRepo,
      tailChars: RESOLVE_TAIL_CHARS,
    });
    const artifacts = await countArtifacts(localRepo, started);
    if (result.exitCode === 0 && !result.timedOut) {
      emit("dependencies_resolved", { artifacts });
      return true;
    }
    const reason = result.timedOut
      ? "Maven timed out while resolving dependencies"
      : firstErrorLine(result.outputTail, result.exitCode);
    emit("dependencies_unresolved", { artifacts, reason: redact(reason, env) });
  } catch (error) {
    emit("dependencies_unresolved", { artifacts: 0, reason: redact(errorText(error), env) });
  }
  return false;
}

export const DEFAULT_MAX_ATTEMPTS = 3;
export const MAX_LESSONS = 3;
export const AGENT_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../.tirion/agents/migrator.md",
);

/** The agent file's body: what follows the closing `---` of its front matter. */
export function agentBody(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return text.trim();
  const end = lines.indexOf("---", 1);
  return (end < 0 ? text : lines.slice(end + 1).join("\n")).trim();
}

/** The failure signature lessons are looked up by: the pack and the kinds of residue. */
export function failureSignature(pack: string, residue: Residue): string {
  const kinds: string[] = [];
  if (residue.compileErrors.length > 0) kinds.push("compile");
  if (residue.failingTests.length > 0) kinds.push("tests");
  if (residue.dependencyConflicts.length > 0) kinds.push("dependencies");
  if (residue.forbiddenImports.length > 0) kinds.push("forbidden-imports");
  if (residue.unexplainedFailure !== undefined) kinds.push("unexplained");
  return `${pack}:${kinds.join(",")}`;
}

/** Test files and compile errors named in {@link restoredTestsEvidence}, each at most. */
export const RESTORED_TESTS_SHOWN = 20;

/**
 * Attempt-0 evidence for a module whose recipes also changed test files: they are restored and frozen,
 * and with them the module does not compile. Names the files and the first compile errors (at most
 * {@link RESTORED_TESTS_SHOWN} each, every line cut by `evidenceText`), and says the build must work
 * with the tests as they were, by changing only main code and build files.
 */
export function restoredTestsEvidence(
  files: readonly RestoredTestFile[],
  residue: Residue,
): AttemptEvidence {
  const named = [...files]
    .sort((a, b) => compareCodeUnits(a.file, b.file))
    .map((f) => `- ${f.file} (${f.change} by the recipes)`);
  const errors = residue.compileErrors
    .map((e) => `- ${e.file}:${e.line}: ${firstLine(e.message.text)}`)
    .sort(compareCodeUnits);
  const capped = (lines: string[], what: string): string[] =>
    lines.length > RESTORED_TESTS_SHOWN
      ? [
          ...lines.slice(0, RESTORED_TESTS_SHOWN),
          `- … ${lines.length - RESTORED_TESTS_SHOWN} more ${what}`,
        ]
      : lines;
  return {
    attempt: 0,
    kind: "refused",
    reason: RESTORED_TESTS_REASON,
    evidence: [
      `the recipes changed ${files.length} test file(s); they are restored as in the base commit and frozen, and with them the module does not compile`,
      "Make the build work with these tests as they were, by changing only main code and build files (pom.xml): for example another version of a library, a dependency the recipes removed, or an API the recipes renamed in main code. Never edit the tests.",
      "Restored test files:",
      ...capped(named, "files"),
      "Compile errors:",
      ...capped(errors, "errors"),
    ].join("\n"),
  };
}

/** Residue as lines of text, in a fixed order. */
export function residueLines(residue: Residue): string[] {
  const out: string[] = [];
  const sorted = (items: string[]) => items.sort(compareCodeUnits);
  out.push(
    ...sorted(
      residue.compileErrors.map((e) => `compile error ${e.file}:${e.line}: ${e.message.text}`),
    ),
    ...groupFailures(residue.failingTests.map((t) => ({ test: t.id, cause: t.message.text }))).map(
      (g) => `failing ${g}`,
    ),
    ...sorted(residue.dependencyConflicts.map((d) => `dependency ${d.kind}: ${d.message.text}`)),
    ...sorted(
      residue.forbiddenImports.map((f) => `forbidden import ${f.file}:${f.line}: ${f.import}`),
    ),
  );
  if (residue.unexplainedFailure !== undefined) {
    out.push(`unexplained failure: ${residue.unexplainedFailure.text}`);
  }
  return out;
}

const byCode = (a: RepoText, b: RepoText): number =>
  compareCodeUnits(a.source, b.source) ||
  (a.line ?? 0) - (b.line ?? 0) ||
  compareCodeUnits(a.text, b.text);

function evidenceLine(e: AttemptEvidence): string {
  const at = e.file === undefined ? "" : ` (${e.file}${e.line === undefined ? "" : `:${e.line}`})`;
  return `attempt ${e.attempt}: ${e.kind} ${e.reason}${at}: ${e.evidence}`;
}

function sortEvidence(items: readonly AttemptEvidence[]): AttemptEvidence[] {
  return [...items].sort(
    (a, b) => a.attempt - b.attempt || compareCodeUnits(evidenceLine(a), evidenceLine(b)),
  );
}

/** The first line of an evidence text: what logs, reports and Night Control show. */
export function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

/**
 * Evidence as lines for the task file, per attempt in a fixed order: refusals with detail lines
 * first (why the build stopped, detail indented below), then failing tests grouped by equal
 * cause (`groupFailures`), then the rest, each sorted by code unit.
 */
export function evidenceLines(items: readonly AttemptEvidence[]): string[] {
  const out: string[] = [];
  const attempts = [...new Set(items.map((e) => e.attempt))].sort((a, b) => a - b);
  for (const attempt of attempts) {
    const mine = sortEvidence(items.filter((e) => e.attempt === attempt));
    for (const e of mine.filter((x) => x.test === undefined && x.evidence.includes("\n"))) {
      const [head = "", ...rest] = e.evidence.split("\n");
      out.push(evidenceLine({ ...e, evidence: head }), ...rest.map((r) => `  ${r}`));
    }
    const tests = mine.filter((x) => x.test !== undefined);
    const kinds = [...new Set(tests.map((x) => `${x.kind} ${x.reason}`))].sort(compareCodeUnits);
    for (const kind of kinds) {
      const group = tests.filter((x) => `${x.kind} ${x.reason}` === kind);
      const lines = groupFailures(
        group.map((x) => ({ test: x.test ?? "", cause: firstLine(x.cause ?? NO_MESSAGE) })),
      );
      out.push(...lines.map((l) => `attempt ${attempt}: ${kind}: failing ${l}`));
    }
    out.push(
      ...singleLines(mine.filter((x) => x.test === undefined && !x.evidence.includes("\n"))),
    );
  }
  return out;
}

/** How many files a grouped evidence line names. */
export const GROUP_FILES_SHOWN = 5;
const FILE_MARK = "<file>";

/** The evidence text with its own file name replaced by a mark: equal for refusals that differ by file. */
function withoutFile(e: AttemptEvidence): string {
  return e.file === undefined || e.file === ""
    ? e.evidence
    : e.evidence.split(e.file).join(FILE_MARK);
}

/**
 * One-line evidence of one attempt, in the order given. Refusals with a file, the same kind and reason
 * and the same text apart from the file name are one line: the reason, the text once, how many there
 * are and the first {@link GROUP_FILES_SHOWN} files.
 */
function singleLines(items: readonly AttemptEvidence[]): string[] {
  const groups = new Map<string, AttemptEvidence[]>();
  const order: (AttemptEvidence | string)[] = [];
  for (const e of items) {
    if (e.file === undefined) {
      order.push(e);
      continue;
    }
    const key = JSON.stringify([e.kind, e.reason, withoutFile(e)]);
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [e]);
      order.push(key);
    } else group.push(e);
  }
  return order.map((entry) => {
    if (typeof entry !== "string") return evidenceLine(entry);
    const group = groups.get(entry) ?? [];
    const [first] = group;
    if (first === undefined) return "";
    if (group.length === 1) return evidenceLine(first);
    const files = [...new Set(group.map((e) => e.file ?? ""))].sort(compareCodeUnits);
    const shown = files.slice(0, GROUP_FILES_SHOWN).join(", ");
    const more = files.length > GROUP_FILES_SHOWN ? ", …" : "";
    return `attempt ${first.attempt}: ${first.kind} ${first.reason}: ${withoutFile(first)} (${group.length} files: ${shown}${more})`;
  });
}

/** The refusal evidence of a task is at most this many UTF-8 bytes (see {@link evidenceText}). */
export const MAX_EVIDENCE_BYTES = 32 * 1024;
/** One evidence line is at most this many UTF-8 bytes. */
export const MAX_EVIDENCE_LINE_BYTES = 4 * 1024;
const CUT_MARK = " …(cut)";

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/** `text` cut to at most `max` UTF-8 bytes, at a code point and marked; unchanged when it fits. */
export function clipLine(text: string, max: number = MAX_EVIDENCE_LINE_BYTES): string {
  if (utf8Bytes(text) <= max) return text;
  const room = max - utf8Bytes(CUT_MARK);
  let used = 0;
  let out = "";
  for (const ch of text) {
    const size = utf8Bytes(ch);
    if (used + size > room) break;
    used += size;
    out += ch;
  }
  return `${out}${CUT_MARK}`;
}

function omittedLine(count: number, max: number): string {
  return `… ${count} ${count === 1 ? "line" : "lines"} of evidence left out to stay within ${max} bytes`;
}

/**
 * The evidence lines of {@link evidenceLines} as text of at most `max` UTF-8 bytes, each line at most
 * {@link MAX_EVIDENCE_LINE_BYTES}. When it is over, the latest attempt keeps the most: older attempts
 * are cut to their first line first (oldest first), then lines of the latest are left out from the
 * end, then what is left of the older ones; never part of a line. One last line says how many lines
 * were left out. The same evidence always gives the same text.
 */
export function evidenceText(
  items: readonly AttemptEvidence[],
  max: number = MAX_EVIDENCE_BYTES,
): string {
  const sorted = sortEvidence(items);
  const attempts = [...new Set(sorted.map((e) => e.attempt))].sort((a, b) => a - b);
  const blocks = attempts.map((attempt) =>
    evidenceLines(sorted.filter((e) => e.attempt === attempt)).map((l) => clipLine(l)),
  );
  // Bytes of the kept lines, each with its newline.
  let size = blocks.flat().reduce((sum, line) => sum + utf8Bytes(line) + 1, 0);
  let omitted = 0;
  const over = () =>
    size - 1 + (omitted === 0 ? 0 : utf8Bytes(omittedLine(omitted, max)) + 1) > max;
  const drop = (block: string[], keep: number) => {
    while (over() && block.length > keep) {
      const line = block.pop() ?? "";
      size -= utf8Bytes(line) + 1;
      omitted++;
    }
  };
  const older = blocks.slice(0, -1);
  const latest = blocks.at(-1) ?? [];
  for (const block of older) drop(block, 1);
  drop(latest, 0);
  for (const block of older) drop(block, 0);
  const lines = blocks.flat();
  if (omitted > 0) lines.push(omittedLine(omitted, max));
  return lines.join("\n");
}

/** Lessons for a task: active only, sorted by id, at most {@link MAX_LESSONS}. */
export function pickLessons(lessons: readonly Lesson[]): Lesson[] {
  return lessons
    .filter((l) => l.active)
    .sort((a, b) => compareCodeUnits(a.id, b.id))
    .slice(0, MAX_LESSONS);
}

/** The refusal reason of a Gitar finding, as the Gatekeeper gives it. */
export const GITAR_FINDING_REASON = "gitar_blocking";
/** The heading of the section of Tirion's answer that the crew posts to Gitar (task 106b). */
export const REVIEWER_ANSWER_HEADING = "Answer to the reviewer";
/** The heading of the standing refusals in a task file. */
export const STANDING_HEADING = "Refusals of the crew's own checks on earlier attempts";
/** What a task file tells Tirion about {@link STANDING_HEADING}. */
export const STANDING_NOTE = `${STANDING_HEADING}. They still hold: a patch that goes back to that state is refused again. When a reviewer asks for the opposite, keep the change and answer the reviewer with the reason.`;
/** What a task file tells Tirion about the refusals people wrote in the approval inbox. */
export const PERSON_REFUSALS_NOTE =
  "People who review this project refused earlier patches for this module and wrote why. Follow each point. When one cannot be met, say which and why in your result.";
/** Each person's refusal is cut to this many characters in a task file. */
export const PERSON_REFUSAL_CHARS = 1500;

/**
 * Each whitespace run that holds a line break becomes one space; other runs stay. One pass over the
 * text, so untrusted input cannot cost more than linear time.
 */
function flattenLineBreaks(text: string): string {
  let out = "";
  let run = "";
  let broken = false;
  const flush = () => {
    out += broken ? " " : run;
    run = "";
    broken = false;
  };
  for (const ch of text) {
    if (/\s/.test(ch)) {
      run += ch;
      if (ch === "\r" || ch === "\n") broken = true;
    } else {
      flush();
      out += ch;
    }
  }
  flush();
  return out;
}

/** One person's refusal as a list item: redacted, line breaks as spaces, cut to the limit. */
export function personRefusalItem(text: string): string {
  const flat = flattenLineBreaks(redact(text)).trim();
  return `- ${Array.from(flat).slice(0, PERSON_REFUSAL_CHARS).join("")}`;
}

/** What a task file with a Gitar finding tells Tirion; the crew posts only that section. */
export const GITAR_ANSWER_NOTE = `A Gitar finding is in the evidence. If it does not hold at this commit, leave the code as it is for that finding and end your answer with a section headed exactly \`${REVIEWER_ANSWER_HEADING}\`: the file, the line and what it says now, in at most five sentences, with no promise of later work.`;

/**
 * The Tirion task file of one attempt: the agent body, then goal, module, residue, guide, frozen
 * tests, lessons, refusal evidence and repository text, in that order. No timestamps; every list
 * sorted; a trailing newline. Repository text must have passed the injection guard.
 */
export function buildTask(module: MigratorModule, attempt: TaskAttempt): string {
  const parts: string[] = [attempt.agentBody.trim(), ""];
  const section = (title: string, body: string) =>
    parts.push(`## ${title}`, "", body.trimEnd(), "");
  section("Goal", module.goal);
  section(
    "Inputs",
    [
      `- module_path: ${module.modulePath}`,
      `- module: ${module.module}`,
      `- pack: ${module.pack.name}`,
      `- attempt: ${attempt.number} of ${attempt.limit}`,
    ].join("\n"),
  );
  const residue = residueLines(module.residue);
  if (attempt.build !== undefined)
    section("Building", buildInstructions(attempt.build, module.modulePath));
  section(
    "Residue",
    residue.length === 0 ? "None." : dataBlock("build output", residue.join("\n")),
  );
  const guide = module.pack.guide.text.trim();
  section(`Guide (${module.pack.guide.path || "none"})`, guide === "" ? "None." : guide);
  const frozen = [...new Set(module.frozenTests)].sort(compareCodeUnits);
  section("Frozen tests", frozen.length === 0 ? "None." : frozen.map((p) => `- ${p}`).join("\n"));
  const lessons = pickLessons(attempt.lessons);
  section(
    "Lessons",
    lessons.length === 0 ? "None." : lessons.map((l) => `- ${l.text.trim()}`).join("\n"),
  );
  const head = parts.join("\n");
  const evidence = sortEvidence(attempt.evidence);
  const texts = [...module.repoTexts].sort(byCode);
  const blocks = texts.map((t) =>
    dataBlock(t.line === undefined ? t.source : `${t.source}:${t.line}`, t.text),
  );
  // The task never passes MAX_TASK_BYTES: repository text goes first (from the end), then more of
  // the evidence, each with a line that says so. What is left over is for `invocationProblem`.
  const render = (evidenceMax: number, keptTexts: number): string => {
    const tail: string[] = [];
    const add = (title: string, body: string) => tail.push(`## ${title}`, "", body.trimEnd(), "");
    // People's refusals come first, above the standing refusals, in every attempt of every round.
    const people = (module.personRefusals ?? []).filter((t) => t.trim() !== "");
    if (people.length > 0) {
      add(
        "person_refusals",
        `${PERSON_REFUSALS_NOTE}\n${people.map(personRefusalItem).join("\n")}`,
      );
    }
    let evidenceBody = "None.";
    // The standing refusals are part of the evidence limit: the earlier attempts get what is left.
    const standing = (module.standingRefusals ?? []).map((l) => `- ${clipLine(l)}`);
    const standingBody =
      standing.length === 0 ? "" : `\n\n${STANDING_NOTE}\n${standing.join("\n")}`;
    const room = Math.max(0, evidenceMax - utf8Bytes(standingBody));
    if (evidence.length > 0) {
      const text = evidenceText(evidence, room);
      evidenceBody = dataBlock("earlier attempts", text);
      if (evidenceMax < MAX_EVIDENCE_BYTES) {
        evidenceBody += `\n\nThe evidence was cut to ${evidenceMax} bytes so that the task stays within ${MAX_TASK_BYTES} bytes.`;
      }
      if (evidence.some((e) => e.reason === GITAR_FINDING_REASON)) {
        evidenceBody += `\n\n${GITAR_ANSWER_NOTE}`;
      }
    }
    if (standingBody !== "") {
      evidenceBody = evidence.length === 0 ? standingBody.trimStart() : evidenceBody + standingBody;
    }
    add("refusal_evidence", evidenceBody);
    let textBody = blocks.length === 0 ? "None." : blocks.slice(0, keptTexts).join("\n");
    if (keptTexts < blocks.length) {
      const left = blocks.length - keptTexts;
      const note = `${left} of ${blocks.length} repository texts left out so that the task stays within ${MAX_TASK_BYTES} bytes.`;
      textBody = keptTexts === 0 ? note : `${textBody}\n\n${note}`;
    }
    add("Repository text", textBody);
    return `${[head, ...tail].join("\n").trimEnd()}\n`;
  };
  const fits = (text: string) => Buffer.byteLength(text, "utf8") <= MAX_TASK_BYTES;
  let kept = blocks.length;
  let task = render(MAX_EVIDENCE_BYTES, kept);
  while (!fits(task) && kept > 0) {
    kept--;
    task = render(MAX_EVIDENCE_BYTES, kept);
  }
  for (let max = MAX_EVIDENCE_BYTES / 2; !fits(task) && max >= 256; max /= 2) {
    task = render(max, 0);
  }
  return task;
}

// ---------------------------------------------------------------------------------------------
// Journal

export function attemptJournalFile(runDir: string): string {
  return join(runDir, "migrator-attempts.jsonl");
}

/** A directory name for a module: readable part plus a short hash, so two keys never share one. */
export function moduleSlug(repo: string, module: string): string {
  const key = `${repo}:${module}`;
  const readable = key.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
  return `${readable}-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
}

interface CountedAttempt {
  attempt: number;
  patchHash: string;
  evidence: AttemptEvidence[];
  /**
   * The Challenger judged (refused) this attempt's patch. Only such a patch makes a later equal patch
   * `same_patch`. A failed or cost-capped run is challenged only when it left a new patch.
   */
  judged: boolean;
}

interface ModuleJournal {
  counted: CountedAttempt[];
  /** Attempts whose Tirion run was started; the worktree then holds that attempt's work. */
  started: Set<number>;
  /** Per attempt, how often Tirion's sandbox refused a permission; each retry has its own Tirion key. */
  sandboxRetries: Map<number, number>;
  /** The cap each started attempt reserved with, so a restart reserves the same. */
  caps: Map<number, number>;
  environmentRetries: number;
  final: MigratorResult | null;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEvidence(value: JsonValue | undefined): AttemptEvidence[] {
  if (!Array.isArray(value)) return [];
  const out: AttemptEvidence[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const { attempt, kind, reason, evidence, file, line, test, cause } = item;
    if (typeof attempt !== "number" || typeof reason !== "string" || typeof evidence !== "string")
      continue;
    if (kind !== "refused" && kind !== "tirion_failed") continue;
    out.push({
      attempt,
      kind,
      reason,
      evidence,
      ...(typeof file === "string" ? { file } : {}),
      ...(typeof line === "number" ? { line } : {}),
      ...(typeof test === "string" ? { test } : {}),
      ...(typeof cause === "string" ? { cause } : {}),
    });
  }
  return out;
}

/**
 * The evidence of a session stopped at its cost cap with no patch: that it ran out of money, then what
 * it had done when its outcome text says anything.
 */
export function costCapEvidence(capUsd: number, outcomeText: string): string {
  const head = `the last session ran out of money at its cap of $${capUsd.toFixed(2)} and left no patch`;
  const done = outcomeText.trim();
  return done === "" ? head : `${head}; what it had done:\n${done}`;
}

/**
 * The cap of an attempt that starts with `attemptsLeft` attempts left, itself included: with
 * `ctx.shareBudget`, from what is left of the repository's and the night's budget (`attemptCapUsd`);
 * otherwise the fixed `ctx.maxUsd`. `data` is the `attempt_started` event's: the cap and how it was
 * reached.
 */
export function attemptCap(
  input: Pick<MigratorModule, "repo" | "openModules">,
  ctx: Pick<MigratorContext, "maxUsd" | "shareBudget" | "worker">,
  attemptsLeft: number,
): { capUsd: number; data: JsonObject } {
  if (ctx.shareBudget !== true) {
    return {
      capUsd: ctx.maxUsd,
      data: { capUsd: ctx.maxUsd, fixedUsd: ctx.maxUsd, rule: "fixed" },
    };
  }
  const budget = ctx.worker.budget;
  const night = budget.status();
  const nightLeftUsd = night.capUsd - night.spentUsd - night.reservedUsd;
  const repo = budget.repoStatus?.(input.repo);
  const repoLeftUsd = repo === undefined ? nightLeftUsd : repo.capUsd - repo.committedUsd;
  const openModules = Math.max(1, input.openModules?.() ?? 1);
  const cap = attemptCapUsd({
    fixedUsd: ctx.maxUsd,
    attemptsLeft,
    openModules,
    repoLeftUsd,
    nightLeftUsd,
  });
  // Nothing left: the fixed cap is asked for, and the ledger refuses it (the attempt is not counted).
  // A session never starts without a reservation of its full cap.
  const capUsd = cap.capUsd > 0 ? cap.capUsd : ctx.maxUsd;
  return {
    capUsd,
    data: {
      capUsd,
      fixedUsd: cap.fixedUsd,
      rule: cap.capUsd > 0 ? cap.rule : "fixed",
      shareUsd: cap.shareUsd,
      leftUsd: cap.leftUsd,
      repoLeftUsd,
      nightLeftUsd,
      openModules,
      attemptsLeft,
    },
  };
}

/**
 * The journal of module `key`. With `baseCommit`, records of another base commit are left out: the
 * attempts and their evidence belong to the commit they were made on (a record written before the
 * journal named its commit counts for any).
 */
export function readModuleJournal(runDir: string, key: string, baseCommit?: string): ModuleJournal {
  const state: ModuleJournal = {
    counted: [],
    started: new Set(),
    sandboxRetries: new Map(),
    caps: new Map(),
    environmentRetries: 0,
    final: null,
  };
  for (const record of readJsonLines(attemptJournalFile(runDir))) {
    if (record.key !== key) continue;
    if (
      baseCommit !== undefined &&
      typeof record.baseCommit === "string" &&
      record.baseCommit !== baseCommit
    )
      continue;
    if (record.state === "attempt_started" && typeof record.attempt === "number") {
      state.started.add(record.attempt);
      if (typeof record.capUsd === "number") state.caps.set(record.attempt, record.capUsd);
    }
    if (record.state === "attempt_counted" && typeof record.attempt === "number") {
      if (state.counted.some((c) => c.attempt === record.attempt)) continue;
      const evidence = parseEvidence(record.evidence);
      state.counted.push({
        attempt: record.attempt,
        patchHash: typeof record.patchHash === "string" ? record.patchHash : "",
        evidence,
        judged: record.outcome === "refused" || evidence.some((e) => e.kind === "refused"),
      });
    }
    if (record.state === "environment_retry") state.environmentRetries++;
    if (record.state === "sandbox_retry" && typeof record.attempt === "number") {
      state.sandboxRetries.set(record.attempt, (state.sandboxRetries.get(record.attempt) ?? 0) + 1);
    }
    if (record.state === "final" && (record.result === "passed" || record.result === "parked")) {
      state.final = {
        state: record.result,
        reason: typeof record.reason === "string" ? record.reason : "",
        attempts: typeof record.attempts === "number" ? record.attempts : 0,
        environmentRetries: state.environmentRetries,
        ...(typeof record.patchHash === "string" ? { patchHash: record.patchHash } : {}),
      };
    }
  }
  return state;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Evidence as the Migrator takes it in: `evidence`, `cause`, `test` and `file` come from Maven,
 * test output or the repository and may hold a credential, so each is redacted.
 */
function redactEvidence(e: AttemptEvidence, env: EnvSource): AttemptEvidence {
  return {
    ...e,
    evidence: redact(e.evidence, env),
    ...(e.file === undefined ? {} : { file: redact(e.file, env) }),
    ...(e.test === undefined ? {} : { test: redact(e.test, env) }),
    ...(e.cause === undefined ? {} : { cause: redact(e.cause, env) }),
  };
}

function evidenceRecord(e: AttemptEvidence): JsonObject {
  return {
    attempt: e.attempt,
    kind: e.kind,
    reason: e.reason,
    evidence: e.evidence,
    ...(e.file === undefined ? {} : { file: e.file }),
    ...(e.line === undefined ? {} : { line: e.line }),
    ...(e.test === undefined ? {} : { test: e.test }),
    ...(e.cause === undefined ? {} : { cause: e.cause }),
  };
}

/** The Challenger's refusals as evidence; `takeIn` of `migrate` redacts them. */
function refusalEvidence(attempt: number, refusals: readonly Refusal[]): AttemptEvidence[] {
  return refusals.map((r) => ({
    attempt,
    kind: "refused" as const,
    reason: r.reason,
    evidence: r.evidence,
    ...(r.file === undefined ? {} : { file: r.file }),
    ...(r.line === undefined ? {} : { line: r.line }),
    ...(r.test === undefined ? {} : { test: r.test }),
    ...(r.cause === undefined ? {} : { cause: r.cause }),
  }));
}

/** Writes `text` to `file` unless it already holds exactly that. Local and repeatable. */
function writeIfChanged(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file) && readFileSync(file, "utf8") === text) return;
  writeFileSync(file, text);
}

// ---------------------------------------------------------------------------------------------
// The agent

/**
 * Runs attempts until the Challenger passes the module, the limit is reached, two attempts give the
 * same patch, or something parks it. `retry` means: call again later with the same input (Tirion
 * asked for a retry, the budget refused, or the machine failed the check); it counts no attempt.
 */
export async function migrate(
  input: MigratorModule,
  ctx: MigratorContext,
): Promise<MigratorResult> {
  const env = ctx.env ?? ctx.worker.env ?? process.env;
  const runDir = ctx.worker.runDir;
  const journalModule =
    input.retryFrom === undefined ? input.module : `${input.module}#r${input.retryFrom.round}`;
  const key = `${input.repo}:${journalModule}`;
  const slug = moduleSlug(input.repo, journalModule);
  const moduleDir = join(runDir, "migrator", slug);
  const ctxLimit = ctx.maxAttemptsPerModule > 0 ? ctx.maxAttemptsPerModule : DEFAULT_MAX_ATTEMPTS;
  const limit = Math.min(ctxLimit, input.maxAttempts ?? ctxLimit);
  // Every evidence item enters here: the codemod's refusals, an earlier round's, this round's
  // refusals and failed runs. Redacted once, before the journal, the injection scan and the task file.
  const takeIn = (items: readonly AttemptEvidence[]): AttemptEvidence[] =>
    items.map((e) => redactEvidence(e, env));
  const codemodEvidence = takeIn(input.codemodEvidence ?? []);
  let currentAttempt: number | undefined;
  const emit = (kind: string, data: JsonObject = {}) =>
    ctx.emit({
      ts: new Date().toISOString(),
      epoch: ctx.epoch,
      agent: "migrator",
      kind,
      repo: input.repo,
      module: input.module,
      ...(currentAttempt === undefined ? {} : { attempt: currentAttempt }),
      data,
    });
  const journal = (state: string, data: JsonObject = {}) =>
    appendJsonLine(attemptJournalFile(runDir), {
      ...data,
      key,
      baseCommit: input.baseCommit,
      state,
      ts: new Date().toISOString(),
    });
  // Set when the module ends because its provider stream broke for good (task 123).
  let streamEnded = false;
  // The counted attempts of this run, set once the journal and an earlier round are read.
  let ownCounted: readonly CountedAttempt[] = [];
  const finish = (given: MigratorResult): MigratorResult => {
    const first = (input.retryFrom?.attempts ?? 0) + 1;
    const refusals = ownCounted
      .filter((c) => c.judged && c.attempt >= first)
      .flatMap((c) => c.evidence)
      .filter((e) => e.kind === "refused");
    const result: MigratorResult =
      refusals.length === 0 ? given : { ...given, attemptRefusals: refusals };
    // Any other end of a module breaks the row of modules whose stream broke.
    if (!streamEnded) clearStreamRow(ctx.worker);
    if (result.state !== "retry" && result.machineFault !== true) {
      journal("final", {
        result: result.state,
        reason: result.reason,
        attempts: result.attempts,
        ...(result.patchHash === undefined ? {} : { patchHash: result.patchHash }),
      });
    }
    emit(`module_${result.state}`, {
      reason: result.reason,
      attempts: result.attempts,
      environmentRetries: result.environmentRetries,
      ...(result.patchHash === undefined ? {} : { patchHash: result.patchHash }),
    });
    return result;
  };

  emit("migrator_started", { limit });
  try {
    const state = readModuleJournal(runDir, key, input.baseCommit);
    if (state.final !== null) {
      emit("migrator_reused", { state: state.final.state, reason: state.final.reason });
      return state.final;
    }
    try {
      requireAdmitted(ctx.admission);
    } catch (error) {
      emit("admission_refused", { reason: redact(errorText(error), env) });
      throw error;
    }

    const agentText = readFileSync(ctx.agentFile ?? AGENT_FILE, "utf8");
    const signature = failureSignature(input.pack.name, input.residue);
    let lessons: Lesson[] = [];
    try {
      lessons = pickLessons(await ctx.lessons(signature));
      emit("lessons_loaded", { signature, lessons: lessons.map((l) => l.id) });
    } catch (error) {
      emit("lessons_unavailable", { signature, reason: redact(errorText(error), env) });
    }

    const injectionClient = ctx.injectionClient ?? aiEvaluationClient(env);
    const hooksConfig = prepareHook(input, ctx, moduleDir, emit);
    const git = ctx.git ?? runGit;
    const base = await patchBase(input, moduleDir, git, emit, env);
    const residueText: RepoText = {
      source: "build output",
      text: residueLines(input.residue).join("\n"),
    };
    let environmentRetries = state.environmentRetries;
    const workflowFiles = new Set<string>();
    let zeroth: CountedAttempt | undefined;
    if (input.retryFrom !== undefined) {
      // Earlier rounds' attempts: the last one carries the refused patch and its evidence.
      const { attempts: before, patchHash } = input.retryFrom;
      const earlier = takeIn(input.retryFrom.evidence);
      const seed: CountedAttempt[] = [];
      for (let n = 1; n <= before; n++) {
        seed.push(
          n === before
            ? {
                attempt: n,
                patchHash,
                // Gate findings are written by other systems from repository content: redacted
                // here like the Challenger's, then scanned and fenced with the rest.
                evidence: earlier.map((e) => ({ ...e, evidence: redact(e.evidence, env) })),
                judged: true,
              }
            : { attempt: n, patchHash: "", evidence: [], judged: false },
        );
      }
      state.counted = [...seed, ...state.counted];
      // The refused patch is the codemod's: no attempt of the Migrator made it. It is kept as attempt
      // 0, outside `counted`, so it counts for no limit, budget or number, but its evidence is sent
      // and a first attempt that leaves it unchanged is `same_patch`.
      if (before === 0) {
        zeroth = {
          attempt: 0,
          patchHash,
          evidence: earlier.map((e) => ({ ...e, evidence: redact(e.evidence, env) })),
          judged: true,
        };
      }
    }

    ownCounted = state.counted;
    for (;;) {
      const counted = state.counted;
      const attempts = counted.length;
      if (attempts >= limit) {
        return finish({
          state: "parked",
          reason: `attempt_limit: ${attempts} of ${limit} attempts made`,
          attempts,
          environmentRetries,
        });
      }
      const number = attempts + 1;
      currentAttempt = number;
      const evidence = [
        ...codemodEvidence,
        ...(zeroth?.evidence ?? []),
        ...counted.flatMap((c) => c.evidence),
      ];
      const scan = await scanUntrusted(
        [
          ...input.repoTexts,
          residueText,
          { source: "challenger evidence", text: evidenceLines(evidence).join("\n") },
        ],
        {
          emit,
          env,
          ...(injectionClient === undefined ? {} : { client: injectionClient }),
        },
      );
      if (!scan.ok) {
        return {
          ...finish({
            state: "parked",
            reason: `prompt_injection: ${scan.hit.rule} at ${scan.hit.where}: ${scan.hit.excerpt}`,
            attempts,
            environmentRetries,
          }),
          injection: scan.hit,
        };
      }
      const prompt = buildTask(input, {
        number,
        limit,
        agentBody: agentBody(agentText),
        lessons,
        evidence,
        ...(ctx.javaHome === undefined
          ? {}
          : {
              build: {
                localRepo: localRepoOf(ctx, env),
                javaHome: ctx.javaHome,
                worktree: input.dir,
                ...(input.manifest.buildSeconds === undefined
                  ? {}
                  : { measuredBuildSeconds: input.manifest.buildSeconds }),
              },
            }),
      });
      const taskFile = join(moduleDir, `attempt-${number}.md`);
      writeIfChanged(taskFile, prompt);
      emit("task_written", { file: taskFile, bytes: Buffer.byteLength(prompt, "utf8") });

      // Only before a fresh attempt: after a restart the worktree holds the started attempt's work,
      // which the Challenger must see as it is.
      let capUsd: number;
      if (state.started.has(number)) {
        // The started attempt reserved with its recorded cap; one recorded before caps were, the fixed.
        capUsd = state.caps.get(number) ?? ctx.maxUsd;
        emit("attempt_resumed", { capUsd });
      } else {
        if (number > 1) await restoreFrozen(input, base, git, emit, env);
        const cap = attemptCap(input, ctx, limit - attempts);
        capUsd = cap.capUsd;
        journal("attempt_started", { attempt: number, capUsd });
        state.started.add(number);
        state.caps.set(number, capUsd);
        emit("attempt_started", cap.data);
        // The plain log names the cap only when it is above the fixed value.
        if (capUsd > ctx.maxUsd) emit("attempt_cap_raised", cap.data);
      }
      // A new key after a refused permission: a recorded final outcome would be replayed otherwise.
      const sandboxRuns = state.sandboxRetries.get(number) ?? 0;
      // The base commit is in the key: a session of an older base is never resumed or replayed.
      const based = `${key}@${input.baseCommit.slice(0, 12)}`;
      const runKey =
        sandboxRuns === 0 ? `${based}:${number}` : `${based}:${number}:s${sandboxRuns}`;
      const tirionTask = (taskKey: string, text: string): TirionTask => ({
        repo: input.repo,
        module: input.module,
        attempt: number,
        key: taskKey,
        prompt: text,
        worktree: input.dir,
        timeoutS: ctx.timeoutS,
        maxUsd: capUsd,
        ...(ctx.configSet === undefined ? {} : { configSet: ctx.configSet }),
        ...(hooksConfig === undefined ? {} : { hooksConfig }),
      });
      let outcome = await runTirion(ctx.worker, tirionTask(runKey, prompt));
      // A refused command is told to the same session, at most three times, each time with the result
      // of the build the crew ran itself in the worktree. Each resume has its own key, so
      // a restart replays the finished ones from the journal and continues the unfinished one.
      // An estimate (no cost reported) is the whole reservation, not what was spent: the resume has
      // a reservation of its own, so only reported costs reduce its cap.
      let sessionSpentUsd = outcome.costEstimated ? 0 : outcome.costUsd;
      let anyEstimated = outcome.costEstimated;
      let permissionResumes = 0;
      let inputTokens = outcome.inputTokens;
      let outputTokens = outcome.outputTokens;
      // A broken provider stream is not the module's failure (task 123): the crew builds, then the same
      // session is resumed once, then one new session starts with the same task and the build result.
      // Each run has its own key, so a restart replays the finished ones from the journal.
      let streamBreaks = 0;
      while (isStreamBroken(outcome) && streamBreaks < MAX_STREAM_BREAKS - 1) {
        streamBreaks++;
        const brokenSession = outcome.sessionId ?? "";
        emit("tirion_stream_broken", {
          attempt: number,
          module: input.module,
          sessionId: brokenSession,
          broken: streamBreaks,
          costUsd: outcome.costUsd,
        });
        journal("stream_broken", { attempt: number, broken: streamBreaks });
        const note = streamBrokenNote(
          await runCrewBuild({
            build: {
              localRepo: localRepoOf(ctx, env),
              javaHome: ctx.javaHome,
              worktree: input.dir,
            },
            maven: ctx.maven ?? runMaven,
            emit,
            env,
          }),
        );
        const key = `${runKey}:b${streamBreaks}`;
        outcome =
          streamBreaks === 1
            ? await runTirion(ctx.worker, {
                ...tirionTask(key, note),
                resumeSession: { id: brokenSession, spentUsd: sessionSpentUsd },
              })
            : await runTirion(ctx.worker, tirionTask(key, `${prompt}\n\n${note}`));
        if (outcome.costEstimated) anyEstimated = true;
        else sessionSpentUsd += outcome.costUsd;
        if (outcome.inputTokens !== undefined)
          inputTokens = Math.max(inputTokens ?? 0, outcome.inputTokens);
        if (outcome.outputTokens !== undefined)
          outputTokens = Math.max(outputTokens ?? 0, outcome.outputTokens);
      }
      while (
        isPermissionRefusal(outcome) &&
        outcome.sessionId !== null &&
        permissionResumes < MAX_PERMISSION_RESUMES
      ) {
        permissionResumes++;
        // Only the build Tirion was told to run is run by the crew; any other refused command is
        // compared, never run, and the session goes on without it.
        const refusedCommand = outcome.refusedCommand;
        const refusal = refusedCommandKind(refusedCommand, input.dir);
        emit("tirion_permission_resume", {
          attempt: number,
          resume: permissionResumes,
          maxResumes: MAX_PERMISSION_RESUMES,
          ...refusalEventData(refusal, refusedCommand, env),
        });
        journal("permission_resume", { attempt: number, resume: permissionResumes });
        if (refusal !== "other" && (await pomChangedFromBase(input, base, git))) {
          // A library Tirion just added to a build file must be in the local repository before the
          // crew's own offline build, or that build fails on the download it may not make.
          await resolveDependencies(input, ctx, emit, env);
        }
        const note =
          refusal === "other"
            ? refusedCommandNote()
            : permissionResumeNote(
                await runCrewBuild({
                  build: {
                    localRepo: localRepoOf(ctx, env),
                    javaHome: ctx.javaHome,
                    worktree: input.dir,
                  },
                  maven: ctx.maven ?? runMaven,
                  emit,
                  env,
                  refusedCommand,
                }),
              );
        outcome = await runTirion(ctx.worker, {
          ...tirionTask(`${runKey}:r${permissionResumes}`, note),
          resumeSession: { id: outcome.sessionId, spentUsd: sessionSpentUsd },
        });
        if (outcome.costEstimated) anyEstimated = true;
        else sessionSpentUsd += outcome.costUsd;
        // A resumed session reports the usage of the whole session, so the largest count is kept.
        if (outcome.inputTokens !== undefined)
          inputTokens = Math.max(inputTokens ?? 0, outcome.inputTokens);
        if (outcome.outputTokens !== undefined)
          outputTokens = Math.max(outputTokens ?? 0, outcome.outputTokens);
      }
      journal("tirion_finished", { attempt: number, outcome: outcome.kind });
      emit("tirion_outcome", {
        outcome: outcome.kind,
        evidence: redact(outcome.evidence, env),
        // An estimate is the whole reservation, not a spend: when any call of the session was one, the
        // cost is partial and left out, so the report says "not recorded".
        ...(anyEstimated ? {} : { costUsd: sessionSpentUsd }),
        ...(inputTokens === undefined ? {} : { inputTokens }),
        ...(outputTokens === undefined ? {} : { outputTokens }),
      });
      if (outcome.kind === "cost_cap") {
        // Not a quiet kind: the plain log names it.
        emit("tirion_cost_cap", {
          attempt: number,
          maxUsd: capUsd,
          costUsd: outcome.costUsd,
          costEstimated: outcome.costEstimated,
        });
      }

      if (outcome.accountRefused !== undefined) {
        // The provider refused the account (task 104): no attempt and no environment retry is
        // counted; the controller holds the night and the module keeps its place.
        emit("tirion_account_refused", {
          attempt: number,
          cause: outcome.accountRefused.cause,
          detail: outcome.accountRefused.detail,
        });
        return finish({
          state: "retry",
          reason: `account_refused: the provider refused the account (${outcome.accountRefused.cause})`,
          attempts,
          environmentRetries,
          accountRefused: outcome.accountRefused,
        });
      }
      if (noSessionRetry(outcome)) {
        // The worker itself failed before Tirion started a session (`tirion.no_session`, task 063): no
        // attempt was made. Run again under the environment limit; once that is spent the fault is the
        // crew's own, and the night controller counts it in a row (task 067).
        environmentRetries++;
        journal("environment_retry", { attempt: number, check: "tirion.no_session" });
        const detail = firstReasonLine(redact(outcome.evidence, env));
        emit("tirion_environment", { detail });
        if (environmentRetries > ctx.maxEnvironmentRetries) {
          return finish({
            state: "parked",
            reason: `environment: ${environmentRetries} environment retries, more than ${ctx.maxEnvironmentRetries}; the worker failed before a session: ${detail}`,
            attempts,
            environmentRetries,
            machineFault: true,
          });
        }
        return finish({
          state: "retry",
          reason: "the worker failed before a session, not the module; retry later",
          attempts,
          environmentRetries,
        });
      }
      if (isStreamBroken(outcome)) {
        // The stream broke in every run of this attempt: the machine's or the provider's fault, not the
        // module's. No attempt is counted; the module is tried again later under the environment limit.
        // A new run key keeps the broken outcomes from being replayed. Three different modules in a row
        // are a machine fault (the rule of task 067).
        environmentRetries++;
        streamEnded = true;
        state.sandboxRetries.set(number, sandboxRuns + 1);
        journal("environment_retry", { attempt: number, check: "tirion_stream" });
        journal("sandbox_retry", { attempt: number });
        const detail = firstReasonLine(redact(outcome.evidence, env));
        emit("tirion_environment", { detail });
        const inRow = noteStreamEnd(ctx.worker, `${input.repo}/${input.module}`);
        if (inRow >= MAX_STREAM_BREAK_ROW) {
          emit("tirion_stream_machine_fault", { modules: inRow, limit: MAX_STREAM_BREAK_ROW });
          return finish({
            state: "parked",
            reason: `provider stream broke in ${inRow} modules in a row; the machine or the provider is at fault: ${detail}`,
            attempts,
            environmentRetries,
            machineFault: true,
          });
        }
        if (environmentRetries > ctx.maxEnvironmentRetries) {
          return finish({
            state: "parked",
            reason: `environment: ${environmentRetries} environment retries, more than ${ctx.maxEnvironmentRetries}; the provider stream broke: ${detail}`,
            attempts,
            environmentRetries,
          });
        }
        return finish({
          state: "retry",
          reason: "the provider stream broke, not the module; retry later",
          attempts,
          environmentRetries,
        });
      }
      const stop = notCounted(outcome);
      if (stop !== undefined) {
        return finish({ ...stop, attempts, environmentRetries });
      }
      if (isPermissionRefusal(outcome)) {
        // Tirion's sandbox refused a permission: the machine's setup, not the module. The same
        // outcome must not count as an attempt, and must not look like a repeated patch.
        environmentRetries++;
        state.sandboxRetries.set(number, sandboxRuns + 1);
        journal("environment_retry", { attempt: number, check: "tirion_sandbox" });
        journal("sandbox_retry", { attempt: number });
        emit("tirion_environment", { detail: redact(outcome.evidence, env) });
        await resolveDependencies(input, ctx, emit, env);
        if (environmentRetries > ctx.maxEnvironmentRetries) {
          return finish({
            state: "parked",
            reason: `environment: ${environmentRetries} environment retries, more than ${ctx.maxEnvironmentRetries}; Tirion's sandbox refused a permission`,
            attempts,
            environmentRetries,
          });
        }
        return finish({
          state: "retry",
          reason: "Tirion's sandbox refused a permission, not the module; retry later",
          attempts,
          environmentRetries,
        });
      }
      // The crew's token may not write workflow files: what Tirion did to them never reaches the patch.
      for (const file of await restoreWorkflows(input, base, git, emit, env))
        workflowFiles.add(file);
      // Tirion, or the recipe before it, may write lines with another ending than the file's: they go
      // back to the base version's endings before the changed files and the patch hash are read.
      if (base.kind === "commit")
        await keepBaseLineEndings(
          input.dir,
          await changedFromBase(input.dir, git, base.commit),
          base.commit,
          emit,
          env,
        );
      // Measured against the base commit, as the codemod's patch and the pushed one: the worktree may
      // hold the codemod's changes or an earlier night's, which a snapshot taken here would hide.
      // Only a directory without a base commit is measured from the snapshot of `patchBase`.
      const after = await snapshotTree(input.dir);
      const changed =
        base.kind === "commit"
          ? await changedFromBase(input.dir, git, base.commit)
          : diffSnapshots(base.hashes, after);
      const patchHash = patchHashOf(changed, after);
      emit("attempt_patch", {
        patchHash,
        outcome: outcome.kind,
        files: changed.length,
        measuredAgainst: base.kind === "commit" ? "base" : "snapshot",
      });
      if (base.kind === "snapshot") {
        // The crew's token may not write workflow files, and without a base commit their earlier
        // content is unknown, so they cannot be put back: the module is parked before any push.
        const workflows = changed.filter(isWorkflowPath);
        if (workflows.length > 0) {
          emit("workflow_change_refused", {
            files: workflows,
            reason: "the worktree has no base commit to restore them from",
          });
          return finish({
            state: "parked",
            reason: `workflow_files: Tirion changed ${workflows.join(", ")}, which the crew may not push and cannot restore without a base commit`,
            attempts,
            environmentRetries,
            patchHash,
          });
        }
      }

      // A patched run repeats only a patch the Challenger already refused, never one of a run that
      // was not challenged. A failed or cost-capped run that left a new patch, one that is not empty,
      // differs from the state before this attempt and was never judged, is judged as a patched one
      // (its own check may have failed only on a library the crew had not fetched yet). Any other
      // failed or cost-capped run counts as a failed attempt whatever its hash.
      const runFailed = outcome.kind === "failed" || outcome.kind === "cost_cap";
      const judgedBefore = (zeroth === undefined ? counted : [zeroth, ...counted]).find(
        (c) => c.judged && c.patchHash === patchHash,
      );
      const previousHash = counted.at(-1)?.patchHash ?? zeroth?.patchHash;
      const judgeFailedRun =
        runFailed && changed.length > 0 && patchHash !== previousHash && judgedBefore === undefined;
      const repeated = runFailed ? undefined : judgedBefore;
      const failedItem: AttemptEvidence[] = runFailed
        ? takeIn([
            {
              attempt: number,
              kind: "tirion_failed",
              reason: outcome.kind === "cost_cap" ? "cost_cap" : "tirion",
              // A cost-capped run that left no patch: the next task says the money ran out, and what
              // the session had done when its outcome text says so.
              evidence:
                outcome.kind === "cost_cap" && !judgeFailedRun
                  ? costCapEvidence(capUsd, outcome.evidence)
                  : outcome.evidence,
            },
          ])
        : [];
      if ((runFailed && !judgeFailedRun) || repeated !== undefined) {
        journal("attempt_counted", {
          attempt: number,
          patchHash,
          outcome: outcome.kind,
          evidence: failedItem.map(evidenceRecord),
        });
        counted.push({ attempt: number, patchHash, evidence: failedItem, judged: false });
        if (repeated !== undefined) {
          return finish({
            state: "parked",
            reason: `same_patch: attempt ${number} gave the patch of attempt ${repeated.attempt}`,
            attempts: counted.length,
            environmentRetries,
            patchHash,
            answer: redact(outcome.evidence, env),
          });
        }
        emit("attempt_failed", { reason: "tirion failed" });
        continue;
      }

      if (judgeFailedRun) emit("failed_run_judged", { outcome: outcome.kind, patchHash });
      // The build file changed: the crew, not Tirion, fetches what it now needs, once per attempt.
      if (changed.some(isPomPath)) await resolveDependencies(input, ctx, emit, env);

      emit("challenge_started", { patchHash });
      let verdict: Verdict;
      try {
        const moduleDir = resolveModuleDir(input.dir, input.modulePath);
        verdict = await (ctx.challenge ?? challengeModule)(input.manifest, moduleDir, {
          ...(ctx.challengeOptions ?? {}),
          repoGuard: {
            repoRoot: input.dir,
            baseCommit: input.baseCommit,
            modulePath: input.modulePath,
          },
          emit: (kind, data) => emit(kind, data ?? {}),
        });
      } catch (error) {
        const reason = `the Challenger failed: ${redact(errorText(error), env)}`;
        emit("challenge_failed", { reason });
        verdict = {
          ok: false,
          refusals: [],
          checks: [{ name: "challenger", status: "not_run", detail: reason, cause: "environment" }],
        };
      }
      const refused = !verdict.ok && verdict.refusals.length > 0;
      // Packaging the machine could not check, alone, after a retry: go on with it reported not_run.
      const packagingOnly =
        environmentRetries >= 1 ? packagingOnlyMachineFault(verdict) : undefined;
      if (packagingOnly !== undefined)
        emit("package_not_checked", {
          detail: redact(packagingOnly.detail, env),
          environmentRetries,
        });
      const machine =
        refused || packagingOnly !== undefined
          ? undefined
          : verdict.checks.find((c) => c.cause === "environment");
      if (machine !== undefined) {
        environmentRetries++;
        journal("environment_retry", { attempt: number, check: machine.name });
        emit("challenge_environment", { check: machine.name, detail: redact(machine.detail, env) });
        if (machine.detail.includes(MISSING_PROGRAM_TEXT)) {
          // Maven is not on this machine: another attempt would not find it. The crew's own fault.
          return finish({
            state: "parked",
            reason: `environment: ${redact(firstReasonLine(machine.detail), env)}`,
            attempts,
            environmentRetries,
            patchHash,
            machineFault: true,
          });
        }
        if (environmentRetries > ctx.maxEnvironmentRetries) {
          return finish({
            state: "parked",
            reason: `environment: ${environmentRetries} environment retries, more than ${ctx.maxEnvironmentRetries}`,
            attempts,
            environmentRetries,
            patchHash,
          });
        }
        return finish({
          state: "retry",
          reason: `the machine failed during the check ${machine.name}, not the module; retry later`,
          attempts,
          environmentRetries,
          patchHash,
        });
      }
      if (verdict.ok) {
        journal("attempt_counted", { attempt: number, patchHash, outcome: "passed", evidence: [] });
        return {
          ...finish({
            state: "passed",
            reason: "the Challenger passed the patch",
            attempts: attempts + 1,
            environmentRetries,
            patchHash,
            answer: redact(outcome.evidence, env),
          }),
          verdict,
          ...(outcome.subagentSessionId === undefined
            ? {}
            : { workerSessionId: outcome.subagentSessionId }),
          ...(workflowFiles.size === 0
            ? {}
            : { restoredWorkflowFiles: [...workflowFiles].sort(compareCodeUnits) }),
        };
      }
      // A judged failed run also hands on Tirion's own evidence of why its run failed.
      const items = [
        ...takeIn(refusalEvidence(number, verdict.ok ? [] : verdict.refusals)),
        ...failedItem,
      ];
      journal("attempt_counted", {
        attempt: number,
        patchHash,
        outcome: "refused",
        ...(runFailed ? { run: outcome.kind } : {}),
        evidence: items.map(evidenceRecord),
      });
      counted.push({ attempt: number, patchHash, evidence: items, judged: true });
      emit("challenge_refused", {
        reasons: [...new Set(items.filter((i) => i.kind === "refused").map((i) => i.reason))].sort(
          compareCodeUnits,
        ),
        ...(runFailed ? { run: outcome.kind } : {}),
      });
    }
  } catch (error) {
    emit("migrator_failed", { reason: redact(errorText(error), env) });
    throw error;
  }
}

/**
 * What an attempt's patch is measured from: the recorded base commit and its files, or, in a
 * directory without any commit (a repository `ensureOwnGitRoot` just made), a snapshot of the worktree.
 */
type PatchBase =
  | { kind: "commit"; commit: string; files: ReadonlySet<string> }
  | { kind: "snapshot"; hashes: Map<string, string> };

/**
 * The base of every attempt's patch, read once before the first attempt: the base commit recorded for
 * the module, whatever `HEAD` names now. Only when `HEAD` has no commit yet is the worktree
 * snapshotted, as the codemod does (`base_tree_unavailable`), and the snapshot kept in `base.json`,
 * so a restart measures from the same one. Any other git failure is thrown: a snapshot then could
 * already hold the migration and hide it from the patch, so nothing is recorded and the module is
 * tried again on a working machine.
 */
async function patchBase(
  input: MigratorModule,
  moduleDir: string,
  git: WorkerGit,
  emit: (kind: string, data?: JsonObject) => void,
  env: EnvSource,
): Promise<PatchBase> {
  const file = join(moduleDir, "base.json");
  try {
    // A snapshot already recorded stays the base, even once Tirion committed in that repository.
    if (!existsSync(file) && (await headCommit(git, input.dir)) !== null) {
      const files = await baseTreeFiles(input.dir, git, input.baseCommit);
      return { kind: "commit", commit: input.baseCommit, files };
    }
  } catch (error) {
    emit("base_tree_failed", { reason: redact(errorText(error), env) });
    throw error;
  }
  const dir = input.dir;
  if (!existsSync(file)) {
    // Only here is the snapshot taken because `HEAD` has no commit; a later read of the recorded one
    // says nothing about `HEAD` now.
    emit("base_tree_unavailable", { reason: "the worktree had no commit when the base was read" });
    const snapshot = await snapshotTree(dir);
    writeIfChanged(file, `${JSON.stringify(Object.fromEntries(snapshot))}\n`);
    emit("base_recorded", { files: snapshot.size });
  }
  const recorded = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  return { kind: "snapshot", hashes: new Map(Object.entries(recorded)) };
}

export { NO_SESSION_EVIDENCE, noSessionRetry } from "./no-session.js";

/** Whether a build file of the worktree differs from the base of the patch. */
async function pomChangedFromBase(
  input: MigratorModule,
  base: PatchBase,
  git: WorkerGit,
): Promise<boolean> {
  const changed =
    base.kind === "commit"
      ? await changedFromBase(input.dir, git, base.commit)
      : diffSnapshots(base.hashes, await snapshotTree(input.dir));
  return changed.some(isPomPath);
}

function firstReasonLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

/** A Tirion outcome that does not count as an attempt, as the module's result; else `undefined`. */
function notCounted(outcome: WorkerOutcome): Pick<MigratorResult, "state" | "reason"> | undefined {
  switch (outcome.kind) {
    case "patched":
    case "failed":
    // Stopped at its cap: a failed attempt of the module, not the machine's fault.
    case "cost_cap":
      return undefined;
    case "retry":
    case "cancelled":
    case "budget_refused":
      return { state: "retry", reason: `tirion ${outcome.kind}; not counted as an attempt` };
    case "too_large":
      // A task text over one argument's limit is the module's, never a misconfigured machine.
      if (isTaskTooLarge(outcome.evidence)) {
        return { state: "parked", reason: `task_too_large: ${outcome.evidence}` };
      }
      return { state: "parked", reason: `tirion_${outcome.kind}: ${outcome.evidence}` };
    default:
      return { state: "parked", reason: `tirion_${outcome.kind}: ${outcome.evidence}` };
  }
}

/** Writes the frozen list and hooks document; `undefined` when the hook cannot run. */
function prepareHook(
  input: MigratorModule,
  ctx: MigratorContext,
  moduleDir: string,
  emit: (kind: string, data?: JsonObject) => void,
): string | undefined {
  const script = ctx.hookScript === undefined ? frozenHookScript() : ctx.hookScript;
  if (script === null || script === undefined) {
    // The Challenger's hash check of the frozen tests still refuses a patch that changes one.
    emit("frozen_hook_unavailable", {
      reason: script === null ? "disabled" : "guard script not built",
    });
    return undefined;
  }
  const listFile = join(moduleDir, "frozen-paths.txt");
  writeIfChanged(listFile, frozenListText(input.frozenTests));
  const hooksFile = join(moduleDir, "hooks.json");
  writeIfChanged(
    hooksFile,
    `${JSON.stringify(frozenHooksDocument(script, listFile, input.dir), null, 2)}\n`,
  );
  emit("frozen_hook_ready", { hooksConfig: hooksFile, frozen: input.frozenTests.length });
  return hooksFile;
}

/**
 * Puts the frozen tests back as committed before the next attempt. A frozen path the base commit does
 * not hold (a file a recipe added to a worktree kept from an earlier run) is removed when present and
 * never passed to `git checkout`, which would refuse it. Local and repeatable.
 */
async function restoreFrozen(
  input: MigratorModule,
  patch: PatchBase,
  git: WorkerGit,
  emit: (kind: string, data?: JsonObject) => void,
  env: EnvSource,
): Promise<void> {
  const paths = [...new Set(input.frozenTests)].sort(compareCodeUnits);
  if (paths.length === 0) return;
  if (patch.kind === "snapshot") {
    // No base commit to restore from; the Challenger's hash check of the frozen tests still refuses a
    // patch that changes one.
    emit("frozen_restore_skipped", { reason: "the worktree has no base commit" });
    return;
  }
  try {
    const base = patch.files;
    const committed = paths.filter((path) => base.has(path));
    if (committed.length > 0)
      await git(input.dir, ["checkout", patch.commit, "--", ...committed.map(literalPathspec)]);
    const removed: string[] = [];
    for (const path of paths.filter((p) => !base.has(p))) {
      const full = resolve(input.dir, path);
      const inside = relative(input.dir, full);
      if (inside === "" || leavesBase(inside))
        throw new Error(`frozen path ${path} is outside the worktree`);
      if (!existsSync(full)) continue;
      await rm(full, { force: true });
      removed.push(path);
    }
    emit("frozen_tests_restored", { files: committed.length });
    if (removed.length > 0) emit("frozen_added_removed", { files: removed });
  } catch (error) {
    emit("frozen_restore_failed", { reason: redact(errorText(error), env) });
    throw error;
  }
}

/** Puts the workflow files back as in the base commit after a Tirion run; returns what differed. */
async function restoreWorkflows(
  input: MigratorModule,
  base: PatchBase,
  git: WorkerGit,
  emit: (kind: string, data?: JsonObject) => void,
  env: EnvSource,
): Promise<string[]> {
  // Without a base commit there is nothing to restore to: `migrate` parks a change to them instead.
  if (base.kind === "snapshot") return [];
  try {
    const files = await restoreWorkflowFiles(input.dir, base.files, git, base.commit);
    if (files.length > 0) emit("workflow_files_restored", { files });
    return files;
  } catch (error) {
    emit("workflow_restore_failed", { reason: redact(errorText(error), env) });
    throw error;
  }
}
