/**
 * The check `program_start`: a program of the old build that started on the old JDK must still start
 * after the patch. The old side starts the programs of the base commit (`measureBaselinePrograms`,
 * called by the caller that builds the old code); the new side (`checkPrograms`) starts the matching
 * programs of the migrated module and compares with `compareStarts`. Starting is injected, so a test
 * starts nothing. Both sides emit events with the detail of each program; nothing here runs a
 * child process itself.
 */
import { type Check, compareCodeUnits, type JsonObject, type Refusal } from "@sunset-shift/core";
import type { BaselineProgram } from "./packaging.js";
import {
  compareStarts,
  findPrograms,
  type ProgramFile,
  type ProgramStart,
  type StartComparison,
  type StartOptions,
  startProgram,
} from "./program-start.js";

export const PROGRAM_START_CHECK = "program_start";

/** Starts one program; default {@link startProgram}. */
export type ProgramStarter = (options: StartOptions) => Promise<ProgramStart>;

type Emit = (kind: string, data: JsonObject) => void;

/** The hint for the next attempt, the last line of the evidence of a refusal. */
export const PROGRAM_HINT =
  "Next attempt: raise the library the message names to a version that supports Java 17; if the program needs `--add-opens`, put `Add-Opens` into the archive's manifest, because a flag in Surefire's `argLine` does not reach the program.";

/** The folder of a relative path, `.` for none. */
function folderOf(relative: string): string {
  const cut = relative.lastIndexOf("/");
  return cut < 0 ? "." : relative.slice(0, cut);
}

/** The name a program is matched by: `Start-Class` for a Spring Boot archive, else `Main-Class`. */
function keyOf(p: { mainClass: string; startClass?: string }): string {
  return p.startClass ?? p.mainClass;
}

/** One sentence for a start, for the events. */
function startWords(start: ProgramStart): string {
  switch (start.status) {
    case "started":
      return "started";
    case "running":
      return "still running at the end of the watch";
    case "exited":
      return `ended with exit code ${start.exitCode}${start.cause === undefined ? "" : ` (${start.cause})`}`;
    case "not_run":
      return `not run: ${start.reason}`;
  }
}

export interface MeasureProgramsOptions {
  moduleDir: string;
  javaHome: string;
  module: string;
  start?: ProgramStarter;
  emit: Emit;
}

/** The old side starts at most this many programs. */
export const OLD_PROGRAM_LIMIT = 2;

/** What the old side measured: the kept programs and how many the limit left unstarted. */
export interface MeasuredPrograms {
  programs: BaselineProgram[];
  notStarted: number;
}

/**
 * Finds the programs of the old build in `moduleDir` and starts each on the old JDK, at most
 * {@link OLD_PROGRAM_LIMIT}; the rest are counted in `notStarted`. A start the
 * machine caused (`not_run` with `cause: "environment"`) leaves that program out, with an event, so
 * it cannot make the baseline unusable. Emits `program_start_before`.
 */
export async function measureBaselinePrograms(
  options: MeasureProgramsOptions,
): Promise<MeasuredPrograms> {
  const start = options.start ?? startProgram;
  const kept: BaselineProgram[] = [];
  const said: string[] = [];
  const all = await findPrograms(options.moduleDir, Number.POSITIVE_INFINITY);
  const notStarted = Math.max(0, all.length - OLD_PROGRAM_LIMIT);
  for (const file of all.slice(0, OLD_PROGRAM_LIMIT)) {
    const result = await start({
      javaHome: options.javaHome,
      archive: file.path,
      moduleDir: options.moduleDir,
    });
    if (result.status === "not_run" && result.cause === "environment") {
      said.push(`${file.relative}: left out, the machine could not start it (${result.reason})`);
      options.emit("program_start_left_out", {
        module: options.module,
        relative: file.relative,
        reason: result.reason,
      });
      continue;
    }
    kept.push({
      relative: file.relative,
      mainClass: file.mainClass,
      ...(file.startClass === undefined ? {} : { startClass: file.startClass }),
      start: result,
    });
    said.push(`${file.relative}: ${startWords(result)}`);
  }
  options.emit("program_start_before", {
    module: options.module,
    status: "measured",
    count: kept.length,
    notStarted,
    detail:
      (said.length === 0 ? "the module has no program" : said.join("; ")) +
      (notStarted > 0 ? `; ${notStarted} more not started, the limit is ${OLD_PROGRAM_LIMIT}` : ""),
  });
  return { programs: kept, notStarted };
}

/** The program of `now` that belongs to `old`, not taken yet: same name, same folder first. */
function match(
  old: BaselineProgram,
  now: ProgramFile[],
  taken: Set<ProgramFile>,
): ProgramFile | undefined {
  const same = now.filter((p) => !taken.has(p) && keyOf(p) === keyOf(old));
  // Without `Start-Class` a Spring Boot archive has only the loader as name: the folder decides.
  const generic =
    old.startClass === undefined && old.mainClass.startsWith("org.springframework.boot.loader");
  const inFolder = same.filter((p) => folderOf(p.relative) === folderOf(old.relative));
  if (generic) return inFolder[0];
  return inFolder[0] ?? same[0];
}

export interface CheckProgramsOptions {
  moduleDir: string;
  javaHome: string;
  /** Java versions of the old and new run, for the details. */
  versions: { before: number; after: number };
  before: readonly BaselineProgram[];
  /** How many programs of the old build the limit left unstarted; absent in stored baselines. */
  notStarted?: number;
  start?: ProgramStarter;
  emit: Emit;
}

/** Details of one program and whether it counts as judged. */
interface Judged {
  relative: string;
  verdict: StartComparison["verdict"];
  detail: string;
  lines: string[];
  environment: boolean;
}

/**
 * Starts the programs of the migrated module that match the old ones and compares. `worse` is
 * started once more and refuses only when it is `worse` again. Emits `program_start_check`.
 */
export async function checkPrograms(
  options: CheckProgramsOptions,
): Promise<{ check: Check; refusals: Refusal[] }> {
  const start = options.start ?? startProgram;
  const run = (file: ProgramFile): Promise<ProgramStart> =>
    start({ javaHome: options.javaHome, archive: file.path, moduleDir: options.moduleDir });
  const now = await findPrograms(options.moduleDir, Number.POSITIVE_INFINITY);
  const taken = new Set<ProgramFile>();
  const judged: Judged[] = [];
  const refusals: Refusal[] = [];
  for (const old of options.before) {
    const file = match(old, now, taken);
    if (file === undefined) {
      judged.push({
        relative: old.relative,
        verdict: "not_judged",
        detail: `the old build had the program ${old.relative} (${keyOf(old)}) and the new build no longer has it, so it is not judged`,
        lines: [],
        environment: false,
      });
      continue;
    }
    taken.add(file);
    let after = await run(file);
    let comparison = compareStarts(old.start, after, options.versions);
    if (comparison.verdict === "worse") {
      options.emit("program_start_retry", { relative: file.relative, detail: comparison.detail });
      after = await run(file);
      comparison = compareStarts(old.start, after, options.versions);
    }
    judged.push({
      relative: file.relative,
      verdict: comparison.verdict,
      detail: comparison.detail,
      lines: after.status === "exited" ? after.lines : [],
      environment: after.status === "not_run" && after.cause === "environment",
    });
    if (comparison.verdict === "worse")
      refusals.push({
        reason: "program_does_not_start",
        evidence: [
          `${file.relative}: ${comparison.detail}`,
          ...(after.status === "exited" ? after.lines : []),
          PROGRAM_HINT,
        ].join("\n"),
      });
  }
  const sorted = judged.toSorted((a, b) => compareCodeUnits(a.relative, b.relative));
  const notStarted = options.notStarted ?? 0;
  const base =
    sorted.length === 0
      ? "the module has no program"
      : sorted.map((j) => `${j.relative}: ${j.detail}`).join("\n");
  const detail =
    notStarted > 0
      ? `${base}\n${notStarted} program(s) of the old build were not started because of the limit, so they are not judged`
      : base;
  const anyJudged = sorted.some((j) => j.verdict !== "not_judged");
  const unjudged = sorted.filter((j) => j.verdict === "not_judged");
  const judgedNames = sorted.filter((j) => j.verdict !== "not_judged").map((j) => j.relative);
  const mixed = anyJudged && unjudged.length > 0 && refusals.length === 0;
  const mixedDetail = mixed
    ? `${detail}\njudged: ${judgedNames.join(", ")}; not judged: ${unjudged.map((j) => j.relative).join(", ")}`
    : detail;
  const check: Check =
    refusals.length > 0
      ? { name: PROGRAM_START_CHECK, status: "failed", detail }
      : anyJudged
        ? { name: PROGRAM_START_CHECK, status: "passed", detail: mixedDetail }
        : {
            name: PROGRAM_START_CHECK,
            status: "not_run",
            detail:
              sorted.length === 0 && notStarted === 0
                ? detail
                : `nothing could be judged: ${detail}`,
            ...(sorted.length === 0 && notStarted === 0 ? { applies: false as const } : {}),
            ...(sorted.some((j) => j.environment) ? { cause: "environment" as const } : {}),
          };
  options.emit("program_start_check", {
    check: PROGRAM_START_CHECK,
    status: check.status,
    detail: check.detail,
    programs: sorted.map((j) => ({ relative: j.relative, verdict: j.verdict, detail: j.detail })),
  });
  return { check, refusals };
}

/** The check when it cannot run: no program, or the `package` check did not pass. */
export function notRunCheck(detail: string, applies?: false): Check {
  return {
    name: PROGRAM_START_CHECK,
    status: "not_run",
    detail,
    ...(applies === undefined ? {} : { applies }),
  };
}
