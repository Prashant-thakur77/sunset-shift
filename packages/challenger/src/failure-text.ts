/**
 * Why a build failed, as short lines for the Migrator: the root cause of each failing test (from
 * the Surefire reports), failures grouped by equal cause, the compiler's errors and the first
 * `[ERROR]` lines of Maven. All of it is repository text: the caller redacts, scans and fences it.
 * Shared by the Challenger and the crew's Codemod, so there is one parser of each kind.
 */
import { isAbsolute, relative } from "node:path";
import { compareCodeUnits } from "@sunset-shift/core";
import { toPosix } from "./inventory.js";
import { leavesBase } from "./sandbox.js";
import { asArray, attr, methodName, parseXml, type XmlValue } from "./surefire.js";

/** Each part of a cause (exception and innermost cause) is cut to this many characters. */
export const MAX_CAUSE_PART = 300;
/** At most this many groups of failing tests, then one line with the rest. */
export const MAX_GROUPS = 15;
/** Test names shown per group. */
export const NAMES_PER_GROUP = 3;
/** At most this many compiler errors or `[ERROR]` lines in a refusal. */
export const MAX_ERROR_LINES = 15;
/** The cause of a failing test whose report holds neither a type nor a message. */
export const NO_MESSAGE = "failed without a message";

/** One line, whitespace runs folded, cut to `max` characters with an ellipsis. */
export function oneLine(text: string, max = MAX_CAUSE_PART): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

const CAUSED_BY = "Caused by:";

/** The last (innermost) `Caused by:` line of a stack trace, without the prefix. */
export function innermostCause(trace: string): string | undefined {
  let found: string | undefined;
  for (const raw of trace.split("\n")) {
    const line = raw.trim();
    if (line.startsWith(CAUSED_BY)) found = line.slice(CAUSED_BY.length).trim();
  }
  return found === undefined || found === "" ? undefined : found;
}

/**
 * `<type>: <message>; caused by <type>: <message>`, the second part only when the innermost cause
 * of the stack trace differs from the exception itself. Each part one line of at most
 * {@link MAX_CAUSE_PART} characters.
 */
export function rootCause(
  type: string | undefined,
  message: string | undefined,
  trace: string | undefined,
): string {
  const firstTraceLine = (trace ?? "").trim().split("\n", 1)[0]?.trim() ?? "";
  const headText = [type, message].filter((t) => t !== undefined && t.trim() !== "").join(": ");
  const head = oneLine(headText === "" ? firstTraceLine : headText);
  const inner = innermostCause(trace ?? "");
  const cause = inner === undefined ? undefined : oneLine(inner);
  if (head === "") return cause ?? NO_MESSAGE;
  return cause === undefined || cause === head ? head : `${head}; caused by ${cause}`;
}

/** The root cause of one Surefire `failure` or `error` element. */
export function problemCause(problem: XmlValue): string {
  if (typeof problem === "string") return rootCause(undefined, undefined, problem);
  if (Array.isArray(problem)) return NO_MESSAGE;
  const text = problem["#text"];
  return rootCause(
    attr(problem, "type"),
    attr(problem, "message"),
    typeof text === "string" ? text : undefined,
  );
}

export interface SurefireFailure {
  className: string;
  /** The test case name as reported, parameters included. */
  name: string;
  cause: string;
}

/**
 * Failed and errored test cases of Surefire reports, in report order. A malformed report is
 * skipped when `skipMalformed` is set, else it throws.
 */
export function readSurefireFailures(
  xmls: readonly string[],
  skipMalformed = false,
): SurefireFailure[] {
  const out: SurefireFailure[] = [];
  for (const xml of xmls) {
    let root: ReturnType<typeof parseXml>;
    try {
      root = parseXml(xml);
    } catch (error) {
      if (skipMalformed) continue;
      throw error;
    }
    const suites = [...asArray(root.testsuite)];
    for (const group of asArray(root.testsuites))
      if (typeof group === "object" && !Array.isArray(group))
        suites.push(...asArray(group.testsuite));
    for (const suite of suites) {
      if (typeof suite !== "object" || Array.isArray(suite)) continue;
      for (const testcase of asArray(suite.testcase)) {
        if (typeof testcase !== "object" || Array.isArray(testcase)) continue;
        const problem = asArray(testcase.failure)[0] ?? asArray(testcase.error)[0];
        if (problem === undefined) continue;
        out.push({
          className: attr(testcase, "classname") ?? attr(suite, "name") ?? "(unknown)",
          name: attr(testcase, "name") ?? "(unknown)",
          cause: problemCause(problem),
        });
      }
    }
  }
  return out;
}

/**
 * Root cause per `binaryClassName#method`, the key of `TestResults`. Parameterized invocations
 * share a key; the first cause is kept. Malformed reports are skipped: `readSurefireReports`
 * already refuses them.
 */
export function readFailureCauses(xmls: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readSurefireFailures(xmls, true)) {
    const id = `${f.className}#${methodName(f.name)}`;
    if (!(id in out)) out[id] = f.cause;
  }
  return out;
}

export interface FailureItem {
  test: string;
  cause: string;
}

const INITIALIZER = "java.lang.ExceptionInInitializerError";
const COULD_NOT_INITIALIZE = "java.lang.NoClassDefFoundError: Could not initialize class";

/**
 * Failing tests grouped by equal cause: `<n> tests: <cause> (a, b, c, …)`. Most tests first, then
 * by text; a group of `ExceptionInInitializerError` goes first when another group is a
 * `NoClassDefFoundError: Could not initialize class`, whose cause it holds. At most
 * {@link MAX_GROUPS} groups, then a line with the number of the rest. Linear in the items, apart
 * from sorting the groups.
 */
export function groupFailures(items: readonly FailureItem[], maxGroups = MAX_GROUPS): string[] {
  const groups = new Map<string, string[]>();
  for (const item of items) {
    const tests = groups.get(item.cause);
    if (tests === undefined) groups.set(item.cause, [item.test]);
    else tests.push(item.test);
  }
  const causes = [...groups.keys()];
  const hasNoClassDef = causes.some((c) => c.includes(COULD_NOT_INITIALIZE));
  const first = (cause: string): number => (hasNoClassDef && cause.includes(INITIALIZER) ? 0 : 1);
  const sorted = [...groups.entries()].sort(
    ([a, ta], [b, tb]) => first(a) - first(b) || tb.length - ta.length || compareCodeUnits(a, b),
  );
  const lines = sorted.slice(0, maxGroups).map(([cause, tests]) => {
    const names = [...new Set(tests)].sort(compareCodeUnits);
    const shown = names.slice(0, NAMES_PER_GROUP).join(", ");
    const more = names.length > NAMES_PER_GROUP ? ", …" : "";
    return `${tests.length} ${tests.length === 1 ? "test" : "tests"}: ${cause} (${shown}${more})`;
  });
  const rest = sorted.slice(maxGroups);
  if (rest.length > 0) {
    const tests = rest.reduce((n, [, t]) => n + t.length, 0);
    lines.push(
      `${rest.length} more ${rest.length === 1 ? "group" : "groups"} of failing tests (${tests} tests)`,
    );
  }
  return lines;
}

export interface CompilerError {
  /** Relative to `dir` when inside it, with `/`. */
  file: string;
  line: number;
  message: string;
  /** Indented lines that follow (`symbol: ...`, `location: ...`), trimmed. */
  details: string[];
}

/** A path from the compiler, relative to `dir` when it lies inside. */
function pathBelow(dir: string, file: string): string {
  if (dir === "") return toPosix(file);
  const rel = isAbsolute(file) ? relative(dir, file) : file;
  return toPosix(leavesBase(rel) ? file : rel);
}

/**
 * Compiler messages of the form `[ERROR] <file>.java:[line,col] message`, with the indented lines
 * that follow as details. Repeats (Maven prints the list twice) are dropped.
 */
export function readCompilerErrors(output: string, dir: string): CompilerError[] {
  const found: CompilerError[] = [];
  const seen = new Map<string, CompilerError>();
  let current: CompilerError | undefined;
  for (const raw of output.split("\n")) {
    const line = raw.trimEnd();
    if (!line.startsWith("[ERROR] ")) {
      // javac's `symbol:` and `location:` lines come without a prefix in the first listing.
      if (current !== undefined && line.startsWith("  ") && line.trim() !== "")
        current.details.push(line.trim());
      else current = undefined;
      continue;
    }
    const body = line.slice("[ERROR] ".length);
    const at = body.indexOf(".java:[");
    if (at > 0) {
      const close = body.indexOf("]", at);
      const position = body.slice(at + ".java:[".length, close === -1 ? undefined : close);
      const lineNo = Number(position.split(",")[0]);
      if (close !== -1 && Number.isInteger(lineNo) && lineNo > 0) {
        const file = pathBelow(dir, body.slice(0, at + ".java".length));
        const message = body.slice(close + 1).trim();
        const key = `${file}\t${lineNo}\t${message}`;
        const known = seen.get(key);
        if (known !== undefined) current = known.details.length === 0 ? known : undefined;
        else {
          current = { file, line: lineNo, message, details: [] };
          seen.set(key, current);
          found.push(current);
        }
        continue;
      }
    }
    if (current !== undefined && body.startsWith("  ")) current.details.push(body.trim());
    else current = undefined;
  }
  return found;
}

/** `file:line: message`, plus `; symbol: ...` when the compiler named one. */
export function compilerErrorLine(e: CompilerError): string {
  const symbol = e.details.find((d) => d.startsWith("symbol:"));
  return oneLine(`${e.file}:${e.line}: ${e.message}${symbol === undefined ? "" : `; ${symbol}`}`);
}

const FAILED_GOAL = "Failed to execute goal ";

/** The goal Maven stopped at (`testCompile`, `enforce`, ...), from `Failed to execute goal`. */
export function failedGoal(output: string): string | undefined {
  for (const raw of output.split("\n")) {
    const at = raw.indexOf(FAILED_GOAL);
    if (at === -1) continue;
    const coordinate = raw.slice(at + FAILED_GOAL.length).split(" ", 1)[0] ?? "";
    const goal = coordinate.slice(coordinate.lastIndexOf(":") + 1);
    if (goal !== "") return goal;
  }
  return undefined;
}

/** True when the build stopped at compiling the main or the test sources. */
export function stoppedAtCompile(output: string): boolean {
  const goal = failedGoal(output);
  return goal === "compile" || goal === "testCompile" || output.includes("COMPILATION ERROR");
}

const HELP_TEXT: readonly string[] = [
  "-> [Help",
  "[Help ",
  "To see the full stack trace",
  "Re-run Maven",
  "For more information about the errors",
  "After correcting the problems",
  "mvn <args> -rf",
];

/** The first distinct `[ERROR]` lines of a Maven console, without Maven's help text. */
export function firstMavenErrors(output: string, max = MAX_ERROR_LINES): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of output.split("\n")) {
    if (out.length >= max) break;
    const line = raw.trim();
    if (!line.startsWith("[ERROR]")) continue;
    const body = line.slice("[ERROR]".length).trim();
    if (body === "" || HELP_TEXT.some((h) => body.startsWith(h))) continue;
    const text = oneLine(body);
    if (seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/**
 * Why a Maven run stopped, as a first line and detail lines: the compiler's errors when it stopped
 * at `compile` or `testCompile`, else the first `[ERROR]` lines. `undefined` when the console
 * names nothing.
 */
export function buildStop(
  output: string,
  dir: string,
): { summary: string; details: string[] } | undefined {
  if (stoppedAtCompile(output)) {
    const errors = readCompilerErrors(output, dir).map(compilerErrorLine);
    const unique = [...new Set(errors)];
    const goal = failedGoal(output) ?? "compile";
    if (unique.length > 0) {
      const shown = unique.slice(0, MAX_ERROR_LINES);
      const more = unique.length - shown.length;
      return {
        summary: `the build stopped at ${goal} with ${unique.length} compiler ${unique.length === 1 ? "error" : "errors"}`,
        details: more > 0 ? [...shown, `${more} more compiler errors`] : shown,
      };
    }
  }
  const errors = firstMavenErrors(output);
  if (errors.length === 0) return undefined;
  const goal = failedGoal(output);
  return {
    summary: goal === undefined ? "the build failed" : `the build stopped at ${goal}`,
    details: errors,
  };
}
