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
import {
  asArray,
  attr,
  decodeEntities,
  methodName,
  parseXml,
  readSurefireXml,
  type XmlValue,
} from "./surefire.js";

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
  /** Set for a report that cannot be parsed: `name` is empty, `className` comes from the file. */
  unreadable?: true;
}

/** A Surefire XML report, its path, and the plain text report beside it when one was read. */
export interface ReportFile {
  /** Path of the XML report; only its file name (`TEST-<class>.xml`) is used. */
  file: string;
  xml: string;
  /** The `<class>.txt` report of the same folder, read only for an unreadable XML report. */
  txt?: string;
}

/** The cause of an unreadable report when neither it nor its text report names one. */
export const CUT_OFF = "its report is cut off: the test process ended before it was written";
/** The summary of unreadable reports is cut to this many characters. */
export const MAX_UNREADABLE_SUMMARY = 1000;

/** The test class of `TEST-<class>.xml`; `(unknown)` without a file name. */
export function reportClass(file: string): string {
  const base = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1);
  const name = base.startsWith("TEST-") ? base.slice("TEST-".length) : base;
  const cls = name.endsWith(".xml") ? name.slice(0, -".xml".length) : name;
  return cls === "" ? "(unknown)" : cls;
}

/** Whether a report parses as a Surefire report; a cut-off or empty one does not. */
export function isReadableReport(xml: string): boolean {
  try {
    readSurefireXml(xml);
    return true;
  } catch {
    return false;
  }
}

const decodeOrKeep = (text: string): string => {
  try {
    return decodeEntities(text);
  } catch {
    return text;
  }
};

/** Index of the last `<tag` that opens that element (not `<tagName`), or -1. */
function lastOpening(xml: string, tag: string): number {
  let at = xml.lastIndexOf(`<${tag}`);
  while (at !== -1) {
    const next = xml[at + tag.length + 1];
    if (next === undefined || next === ">" || next === "/" || next.trim() === "") return at;
    if (at === 0) return -1;
    at = xml.lastIndexOf(`<${tag}`, at - 1);
  }
  return -1;
}

/** The value of `name="..."` in an opening tag that may itself be cut off. */
function tagAttribute(tag: string, name: string): string | undefined {
  for (const quote of ['"', "'"]) {
    const key = ` ${name}=${quote}`;
    let at = tag.indexOf(key);
    if (at === -1) at = tag.indexOf(`\n${name}=${quote}`);
    if (at === -1) continue;
    const start = at + key.length;
    const end = tag.indexOf(quote, start);
    const value = decodeOrKeep(tag.slice(start, end === -1 ? undefined : end)).trim();
    return value === "" ? undefined : value;
  }
  return undefined;
}

/** The first `Caused by:` line of `text`, without the prefix. */
function firstCause(text: string): string | undefined {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith(CAUSED_BY)) {
      const found = line.slice(CAUSED_BY.length).trim();
      if (found !== "") return found;
    }
  }
  return undefined;
}

function withCause(head: string | undefined, cause: string | undefined): string | undefined {
  const h = head === undefined ? "" : oneLine(head);
  const c = cause === undefined ? "" : oneLine(cause);
  if (h === "") return c === "" ? undefined : c;
  return c === "" || c === h ? h : `${h}; caused by ${c}`;
}

/**
 * What the last `<error>` or `<failure>` of a cut-off report still tells: its `type` and `message`
 * (or the first line of its text) and the first `Caused by:`.
 */
export function cutProblemCause(xml: string): string | undefined {
  const at = Math.max(lastOpening(xml, "error"), lastOpening(xml, "failure"));
  if (at === -1) return undefined;
  const close = xml.indexOf(">", at);
  const tag = xml.slice(at, close === -1 ? undefined : close);
  const headText = [tagAttribute(tag, "type"), tagAttribute(tag, "message")]
    .filter((t) => t !== undefined)
    .join(": ");
  const body = close === -1 ? "" : decodeOrKeep(xml.slice(close + 1).replace("<![CDATA[", ""));
  const firstLine = body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "" && !l.startsWith("<"));
  return withCause(headText === "" ? firstLine : headText, firstCause(body));
}

/** The exception and first `Caused by:` of Surefire's plain text report, after `<<< ERROR!`. */
export function textReportCause(txt: string): string | undefined {
  const lines = txt.split("\n");
  // The `Tests run: ... <<< FAILURE!` line of the class comes first; the test's own line follows.
  const marker = lines.findIndex(
    (l) =>
      !l.trim().startsWith("Tests run:") &&
      (l.includes("<<< ERROR!") || l.includes("<<< FAILURE!")),
  );
  if (marker === -1) return undefined;
  const rest = lines.slice(marker + 1);
  const head = rest.map((l) => l.trim()).find((l) => l !== "");
  return withCause(head, firstCause(rest.join("\n")));
}

/** The cause of an unreadable report: its cut element, else its text report, else {@link CUT_OFF}. */
export function unreadableCause(xml: string, txt?: string): string {
  return cutProblemCause(xml) ?? (txt === undefined ? undefined : textReportCause(txt)) ?? CUT_OFF;
}

/**
 * Failed and errored test cases of every readable report, in report order, plus one entry per
 * unreadable report: its test class and what can still be read of its cause. An unreadable report
 * is never a pass; this only says why the build failed.
 */
export function readReportFailures(reports: readonly ReportFile[]): SurefireFailure[] {
  const out: SurefireFailure[] = [];
  for (const report of reports) {
    if (isReadableReport(report.xml)) out.push(...readSurefireFailures([report.xml]));
    else
      out.push({
        className: reportClass(report.file),
        name: "",
        cause: unreadableCause(report.xml, report.txt),
        unreadable: true,
      });
  }
  return out;
}

/** One line naming the unreadable reports and their causes, or `undefined` when there are none. */
export function unreadableSummary(
  exitCode: number | null,
  failures: readonly SurefireFailure[],
  timedOut = false,
): string | undefined {
  const cut = failures.filter((f) => f.unreadable === true);
  if (cut.length === 0) return undefined;
  const exit = timedOut
    ? "was stopped at its time limit"
    : exitCode === null
      ? "was stopped"
      : `exited ${exitCode}`;
  const what = cut.length === 1 ? "1 test report" : `${cut.length} test reports`;
  return oneLine(
    `Maven ran and ${exit}, but ${what} cannot be read: ${cut.map((f) => `${f.className}: ${f.cause}`).join("; ")}`,
    MAX_UNREADABLE_SUMMARY,
  );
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
