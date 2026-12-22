/**
 * The Challenger's `test-migration` mode, for the `junit5` pack only: the one migration that may
 * change test files. The frozen hash check cannot apply, so this mode compares the old and new
 * test sources structurally instead, with the Java parser of `java-source.ts` (never regular
 * expressions over source text):
 *
 * - production code does not change at all; a build file may change only in test-scoped
 *   dependencies and test plugins, compared as parsed POM data;
 * - each old test method has exactly one new method with the same class and name;
 * - per method the count of assertion calls is equal, `expected = X` became `assertThrows(X.class,
 *   ...)` around the old last statement, `timeout = N` became `@Timeout` or `assertTimeout` with an
 *   equal or smaller limit, and `@Ignore` became `@Disabled`;
 * - each method has the same result (passed, failed, skipped counts) in the old and new Surefire
 *   reports, so a parameterized test keeps its count of cases;
 * - the PIT score does not drop at all (see `TEST_MIGRATION_PIT_TOLERANCE`).
 *
 * Every verdict of this mode carries `mode: "test-migration"`, so the Gatekeeper accepts it for a
 * pack whose `challengeMode` is the same, and `requiresApproval: true`, so the crew parks the
 * module as `awaiting_approval`.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  type ChallengeMode,
  type Check,
  compareCodeUnits,
  type Refusal,
  redact,
  sunsetPath,
  type Verdict,
} from "@sunset-shift/core";
import type { EventSink } from "./behaviour.js";
import { readReportFailures } from "./failure-text.js";
import { countDirectAssertions, sha256, toPosix } from "./inventory.js";
import {
  type Annotation,
  type JavaMethod,
  JavaParseError,
  parseJava,
  type Token,
} from "./java-source.js";
import { canonicalJson, type Manifest } from "./manifest.js";
import {
  buildErrorText,
  collectReports,
  loadReportFiles,
  type MavenRunner,
  runMaven,
  UnreadableReportError,
} from "./maven.js";
import { comparePit, type PitBaseline, runPit } from "./pit.js";
import {
  asArray,
  parseXml,
  readSurefireReports,
  type TestResults,
  type XmlNode,
  type XmlValue,
} from "./surefire.js";
import { prepareWorkCopy } from "./workcopy.js";

export const TEST_MIGRATION_MODE: ChallengeMode = "test-migration";
/** The only pack that may turn the mode on. */
export const TEST_MIGRATION_PACK = "junit5";
/**
 * No drop at all. The PIT check of a JDK migration allows 2 points because two compilers emit
 * different byte code. Here the JDK is the same and production code is unchanged, so the mutants
 * are the same; any drop is a weaker test suite.
 */
export const TEST_MIGRATION_PIT_TOLERANCE = 0;

/** Plugins whose configuration only concerns tests. */
export const TEST_PLUGINS: ReadonlySet<string> = new Set([
  "org.apache.maven.plugins:maven-surefire-plugin",
  "org.apache.maven.plugins:maven-failsafe-plugin",
  "org.pitest:pitest-maven",
]);

/** Plugin groups Maven assumes when `groupId` is missing: only for the two Apache plugins. */
const DEFAULT_PLUGIN_GROUP = "org.apache.maven.plugins";

/** Dependencies a test plugin may carry (JUnit 5 providers), by full `groupId:artifactId`. */
export const TEST_PLUGIN_DEPENDENCIES: ReadonlySet<string> = new Set([
  "org.apache.maven.surefire:surefire-junit-platform",
  "org.junit.jupiter:junit-jupiter-engine",
  "org.junit.vintage:junit-vintage-engine",
  "org.junit.platform:junit-platform-launcher",
  "org.junit.platform:junit-platform-engine",
  "org.pitest:pitest-junit5-plugin",
]);

/** Phases in which a test plugin may run without reaching the production build. */
export const TEST_PHASES: ReadonlySet<string> = new Set([
  "test-compile",
  "process-test-classes",
  "test",
  "integration-test",
  "post-integration-test",
  "verify",
]);

export interface MigrationSnapshot {
  /** POSIX path to sha256 of every file, build output and `.git` excluded. */
  hashes: Record<string, string>;
  /** Java sources of the test tree, path to text. */
  testSources: Record<string, string>;
  /** `pom.xml` files, path to text. */
  poms: Record<string, string>;
}

const SKIP = new Set(["target", ".git"]);

/** True for files below a `src/test/` directory of any module. */
export function isTestTreePath(path: string): boolean {
  const parts = path.split("/");
  for (let i = 0; i + 2 < parts.length; i++) {
    if (parts[i] === "src" && parts[i + 1] === "test") return true;
  }
  return false;
}

const isPom = (path: string): boolean => path === "pom.xml" || path.endsWith("/pom.xml");

/** Reads what the mode compares from a module directory. */
export async function snapshotForMigration(root: string): Promise<MigrationSnapshot> {
  const snapshot: MigrationSnapshot = { hashes: {}, testSources: {}, poms: {} };
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) await visit(full);
      else if (e.isFile()) {
        const path = toPosix(relative(root, full));
        const bytes = await readFile(full);
        snapshot.hashes[path] = sha256(bytes);
        if (isTestTreePath(path) && path.endsWith(".java"))
          snapshot.testSources[path] = bytes.toString("utf8");
        if (isPom(path)) snapshot.poms[path] = bytes.toString("utf8");
      }
    }
  };
  await visit(root);
  return snapshot;
}

// ---------------------------------------------------------------------------------------------
// Production files and POMs

const isNode = (v: XmlValue | undefined): v is XmlNode =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const leaf = (node: XmlValue, name: string): string => {
  if (!isNode(node)) return "";
  const v = node[name];
  return typeof v === "string" ? v : "";
};

/** A child element read for an allow-list decision: absent, plain text, or anything else. */
type Field = { kind: "absent" } | { kind: "text"; value: string } | { kind: "other" };

/**
 * `parseXml` keeps attributes and does not parse tag values, so plain text is always a string.
 * A node (attributes or children), a repeated element (array) or any other type is "other",
 * which callers treat as not allowed, never as absent.
 */
function field(node: XmlNode, name: string): Field {
  const v: unknown = node[name];
  if (v === undefined) return { kind: "absent" };
  return typeof v === "string" ? { kind: "text", value: v.trim() } : { kind: "other" };
}

/** Removes `container[key]` entries for which `drop` is true; an empty list goes away. */
function dropEntries(
  parent: XmlValue | undefined,
  container: string,
  key: string,
  drop: (entry: XmlValue) => boolean,
): void {
  if (!isNode(parent)) return;
  const holder = parent[container];
  if (!isNode(holder)) return;
  const kept = asArray(holder[key]).filter((e) => !drop(e));
  if (kept.length === 0) delete parent[container];
  else holder[key] = kept;
}

const testDependency = (d: XmlValue): boolean =>
  leaf(d, "scope") === "test" ||
  (leaf(d, "groupId") === "org.junit" &&
    leaf(d, "artifactId") === "junit-bom" &&
    leaf(d, "scope") === "import");
/**
 * True for an allowed test plugin (by `groupId:artifactId`) whose executions bind only to test
 * phases and whose dependencies are JUnit 5 providers. Any other plugin, including one that is
 * allowed by name but unsafe, stays in the compared POM and so shows up as a production change.
 */
const testPlugin = (p: XmlValue): boolean => {
  if (!isNode(p)) return false;
  const artifactId = field(p, "artifactId");
  const declaredGroup = field(p, "groupId");
  if (artifactId.kind !== "text" || declaredGroup.kind === "other") return false;
  const groupId =
    declaredGroup.kind === "text"
      ? declaredGroup.value
      : artifactId.value === "maven-surefire-plugin" || artifactId.value === "maven-failsafe-plugin"
        ? DEFAULT_PLUGIN_GROUP
        : "";
  if (!TEST_PLUGINS.has(`${groupId}:${artifactId.value}`)) return false;
  const executions = p.executions;
  if (executions !== undefined) {
    if (!isNode(executions) || Object.keys(executions).some((k) => k !== "execution")) return false;
    for (const execution of asArray(executions.execution)) {
      if (!isNode(execution)) return false;
      const phase = field(execution, "phase");
      if (phase.kind === "other") return false;
      if (phase.kind === "text" && !TEST_PHASES.has(phase.value)) return false;
    }
  }
  const dependencies = p.dependencies;
  if (dependencies === undefined) return true;
  if (!isNode(dependencies)) return false;
  return asArray(dependencies.dependency).every((d) => {
    if (!isNode(d)) return false;
    const g = field(d, "groupId");
    const a = field(d, "artifactId");
    return (
      g.kind === "text" &&
      a.kind === "text" &&
      TEST_PLUGIN_DEPENDENCIES.has(`${g.value}:${a.value}`)
    );
  });
};

/** The POM without test-scoped dependencies and test plugins, as canonical JSON. */
export function productionPom(xml: string): string {
  const root = parseXml(xml);
  const project = root.project;
  if (!isNode(project)) throw new Error("not a Maven POM: no project element");
  const scopes: XmlValue[] = [
    project,
    ...asArray(isNode(project.profiles) ? project.profiles.profile : undefined),
  ];
  for (const scope of scopes) {
    if (!isNode(scope)) continue;
    dropEntries(scope, "dependencies", "dependency", testDependency);
    const management = scope.dependencyManagement;
    dropEntries(management, "dependencies", "dependency", testDependency);
    if (isNode(management) && Object.keys(management).length === 0)
      delete scope.dependencyManagement;
    const build = scope.build;
    dropEntries(build, "plugins", "plugin", testPlugin);
    const pm = isNode(build) ? build.pluginManagement : undefined;
    dropEntries(pm, "plugins", "plugin", testPlugin);
    if (isNode(build) && isNode(pm) && Object.keys(pm).length === 0) delete build.pluginManagement;
    if (isNode(build) && Object.keys(build).length === 0) delete scope.build;
  }
  return canonicalJson(root);
}

/** A refusal for every changed file outside the test tree, naming it. */
export function productionRefusals(before: MigrationSnapshot, after: MigrationSnapshot): Refusal[] {
  const refusals: Refusal[] = [];
  const paths = [...new Set([...Object.keys(before.hashes), ...Object.keys(after.hashes)])].sort(
    compareCodeUnits,
  );
  for (const path of paths) {
    if (isTestTreePath(path)) continue;
    const was = before.hashes[path];
    const now = after.hashes[path];
    if (was === now) continue;
    if (was !== undefined && now !== undefined && isPom(path)) {
      let detail: string | undefined;
      try {
        if (productionPom(before.poms[path] ?? "") === productionPom(after.poms[path] ?? ""))
          continue;
        detail = "changed outside test-scoped dependencies and test plugins";
      } catch (error) {
        detail = `cannot be compared: ${error instanceof Error ? error.message : String(error)}`;
      }
      refusals.push({
        reason: "production_file_changed",
        evidence: `${path} ${detail}`,
        file: path,
        line: 1,
      });
      continue;
    }
    refusals.push({
      reason: "production_file_changed",
      evidence:
        was === undefined
          ? `${path} was added outside the test tree`
          : now === undefined
            ? `${path} was deleted outside the test tree`
            : `${path} changed outside the test tree`,
      file: path,
      line: 1,
    });
  }
  return refusals;
}

// ---------------------------------------------------------------------------------------------
// Test methods

const TEST_ANNOTATIONS = new Set([
  "Test",
  "ParameterizedTest",
  "RepeatedTest",
  "TestFactory",
  "TestTemplate",
]);

export interface MigrationMethod {
  file: string;
  className: string;
  name: string;
  line: number;
  annotations: Annotation[];
  classAnnotations: Annotation[];
  body: Token[];
}

/** Test methods of a source file; throws `JavaParseError` when it does not parse completely. */
export function testMethodsOf(path: string, source: string): MigrationMethod[] {
  const file = parseJava(source);
  return file.methods
    .filter((m: JavaMethod) => m.annotations.some((a) => TEST_ANNOTATIONS.has(a.name)))
    .map((m) => {
      const classAnnotations: Annotation[] = [];
      for (let c: typeof m.owner | undefined = m.owner; c; c = c.outer)
        classAnnotations.push(...c.annotations);
      return {
        file: path,
        className: m.owner.name,
        name: m.name,
        line: m.line,
        annotations: m.annotations,
        classAnnotations,
        body: m.body ?? [],
      };
    });
}

/** Value tokens of `name = ...` in annotation arguments, up to the next top-level comma. */
function attribute(a: Annotation, name: string): Token[] | undefined {
  let depth = 0;
  for (let i = 0; i < a.args.length; i++) {
    const t = a.args[i] as Token;
    if (t.image === "(" || t.image === "{" || t.image === "[") depth++;
    else if (t.image === ")" || t.image === "}" || t.image === "]") depth--;
    if (depth === 0 && t.image === name && a.args[i + 1]?.image === "=") {
      const out: Token[] = [];
      let d = 0;
      for (let j = i + 2; j < a.args.length; j++) {
        const u = a.args[j] as Token;
        if (u.image === "(" || u.image === "{" || u.image === "[") d++;
        else if (u.image === ")" || u.image === "}" || u.image === "]") d--;
        if (d === 0 && u.image === ",") break;
        out.push(u);
      }
      return out;
    }
  }
  return undefined;
}

/** `foo.Bar.class` gives `Bar`. */
function classLiteral(tokens: readonly Token[]): string | undefined {
  const n = tokens.length;
  if (n < 3 || tokens[n - 1]?.image !== "class" || tokens[n - 2]?.image !== ".") return undefined;
  return tokens[n - 3]?.image;
}

/** A Java integer literal such as `1_000L`, or undefined. */
function integer(tokens: readonly Token[]): number | undefined {
  if (tokens.length !== 1) return undefined;
  const t = tokens[0] as Token;
  if (t.kind !== "literal") return undefined;
  let digits = t.image.split("_").join("");
  if (digits.endsWith("L") || digits.endsWith("l")) digits = digits.slice(0, -1);
  if (digits === "" || ![...digits].every((c) => c >= "0" && c <= "9")) return undefined;
  return Number(digits);
}

const UNIT_MS: Readonly<Record<string, number>> = {
  NANOSECONDS: 1e-6,
  MICROSECONDS: 1e-3,
  MILLISECONDS: 1,
  SECONDS: 1000,
  MINUTES: 60_000,
  HOURS: 3_600_000,
  DAYS: 86_400_000,
};
const DURATION_MS: Readonly<Record<string, number>> = {
  ofNanos: 1e-6,
  ofMillis: 1,
  ofSeconds: 1000,
  ofMinutes: 60_000,
  ofHours: 3_600_000,
  ofDays: 86_400_000,
};

/** Limit in ms of a JUnit 5 `@Timeout`, or undefined when it cannot be read. */
export function timeoutAnnotationMs(a: Annotation): number | undefined {
  const single = integer(a.args);
  if (single !== undefined) return single * 1000;
  const value = attribute(a, "value");
  const amount = value === undefined ? undefined : integer(value);
  if (amount === undefined) return undefined;
  const unit = attribute(a, "unit");
  const unitName = unit === undefined ? "SECONDS" : unit.at(-1)?.image;
  const factor = unitName === undefined ? undefined : UNIT_MS[unitName];
  return factor === undefined ? undefined : amount * factor;
}

interface Call {
  name: string;
  args: Token[][];
  /** Index of the name token in the body. */
  at: number;
}

function closeOf(tokens: readonly Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    const image = tokens[i]?.image;
    if (image === "(" || image === "[" || image === "{") depth++;
    else if (image === ")" || image === "]" || image === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

function splitArgs(args: readonly Token[]): Token[][] {
  if (args.length === 0) return [];
  const out: Token[][] = [[]];
  let depth = 0;
  for (const t of args) {
    if (t.image === "(" || t.image === "[" || t.image === "{") depth++;
    else if (t.image === ")" || t.image === "]" || t.image === "}") depth--;
    if (t.image === "," && depth === 0) out.push([]);
    else out[out.length - 1]?.push(t);
  }
  return out;
}

/** Calls of methods named in `names` in a body. */
function callsOf(body: readonly Token[], names: ReadonlySet<string>): Call[] {
  const calls: Call[] = [];
  for (let i = 0; i < body.length; i++) {
    const t = body[i] as Token;
    if (t.kind !== "ident" || !names.has(t.image) || body[i + 1]?.image !== "(") continue;
    if (body[i - 1]?.image === "new") continue;
    const close = closeOf(body, i + 1);
    calls.push({ name: t.image, args: splitArgs(body.slice(i + 2, close)), at: i });
  }
  return calls;
}

/** Tokens of the last top-level statement of a body, without its `;`. */
export function lastStatement(body: readonly Token[]): Token[] {
  let depth = 0;
  const boundaries: number[] = [];
  body.forEach((t, i) => {
    if (t.image === "(" || t.image === "[" || t.image === "{") depth++;
    else if (t.image === ")" || t.image === "]" || t.image === "}") {
      depth--;
      if (depth === 0 && t.image === "}") boundaries.push(i);
    } else if (t.image === ";" && depth === 0) boundaries.push(i);
  });
  const last = boundaries.at(-1);
  if (last === undefined) return [];
  const start = (boundaries.at(-2) ?? -1) + 1;
  const end = body[last]?.image === ";" ? last : last + 1;
  return body.slice(start, end);
}

function containsSequence(haystack: readonly Token[], needle: readonly Token[]): boolean {
  if (needle.length === 0) return true;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((t, j) => haystack[i + j]?.image === t.image)) return true;
  }
  return false;
}

const THROWS = new Set(["assertThrows"]);
const TIMEOUTS = new Set(["assertTimeout", "assertTimeoutPreemptively"]);

function durationMs(tokens: readonly Token[]): number | undefined {
  // `Duration . ofMillis ( N )` or `ofMillis ( N )`
  const open = tokens.findIndex((t) => t.image === "(");
  if (open < 1 || tokens.at(-1)?.image !== ")") return undefined;
  const factor = DURATION_MS[tokens[open - 1]?.image ?? ""];
  const amount = integer(tokens.slice(open + 1, -1));
  return factor === undefined || amount === undefined ? undefined : amount * factor;
}

const isDisabling = (a: Annotation): boolean => a.name === "Ignore" || a.name === "Disabled";
const assertionsOf = (body: readonly Token[]): number => {
  const c = countDirectAssertions([...body]);
  return c.effective + c.trivial;
};

/** Refusals for one old method and its one new match. */
export function compareMethod(old: MigrationMethod, now: MigrationMethod): Refusal[] {
  const refusals: Refusal[] = [];
  const id = `${old.className}.${old.name}`;
  const refuse = (reason: Refusal["reason"], evidence: string): void => {
    refusals.push({ reason, evidence, file: now.file, line: now.line });
  };
  const oldTest = old.annotations.find((a) => a.name === "Test");
  let carried = 0;

  const expected = oldTest === undefined ? undefined : attribute(oldTest, "expected");
  if (expected !== undefined) {
    const type = classLiteral(expected);
    const throwsCall = callsOf(now.body, THROWS).find(
      (c) => type !== undefined && classLiteral(c.args[0] ?? []) === type,
    );
    if (throwsCall === undefined) {
      refuse(
        "test_migration_mismatch",
        `${id} lost expected = ${type ?? "?"}.class: no assertThrows(${type ?? "?"}.class, ...)`,
      );
    } else {
      carried++;
      const covered = lastStatement(old.body);
      const inside = throwsCall.args.slice(1).flat();
      if (!containsSequence(inside, covered))
        refuse(
          "test_migration_mismatch",
          `${id}: assertThrows(${type ?? "?"}.class, ...) does not cover the call that was expected to throw`,
        );
    }
  }

  const timeout = oldTest === undefined ? undefined : attribute(oldTest, "timeout");
  const oldLimit = timeout === undefined ? undefined : integer(timeout);
  if (timeout !== undefined) {
    const limits: number[] = [];
    for (const a of [...now.annotations, ...now.classAnnotations]) {
      if (a.name !== "Timeout") continue;
      const ms = timeoutAnnotationMs(a);
      if (ms !== undefined) limits.push(ms);
    }
    for (const c of callsOf(now.body, TIMEOUTS)) {
      const ms = durationMs(c.args[0] ?? []);
      if (ms !== undefined) {
        limits.push(ms);
        carried++;
      }
    }
    if (limits.length === 0)
      refuse(
        "test_migration_mismatch",
        `${id} lost timeout = ${oldLimit ?? "?"}: no @Timeout or assertTimeout`,
      );
    else if (oldLimit === undefined || Math.min(...limits) > oldLimit)
      refuse(
        "test_migration_mismatch",
        `${id}: the new time limit ${Math.min(...limits)} ms is above the old ${oldLimit ?? "?"} ms`,
      );
  }

  const before = assertionsOf(old.body);
  const after = assertionsOf(now.body) - carried;
  if (after !== before)
    refuse(
      after < before ? "assertion_removed" : "test_migration_mismatch",
      `${id} checks ${after} assertions, was ${before}`,
    );

  const oldIgnored = old.annotations.some(isDisabling);
  const nowDisabled = now.annotations.some((a) => a.name === "Disabled");
  if (now.annotations.some((a) => a.name === "Ignore"))
    refuse("test_migration_mismatch", `${id}: @Ignore must become @Disabled`);
  else if (oldIgnored !== nowDisabled)
    refuse(
      oldIgnored ? "test_migration_mismatch" : "test_count_dropped",
      oldIgnored ? `${id}: @Ignore must become @Disabled` : `${id} is now disabled`,
    );
  const oldClassIgnored = old.classAnnotations.some(isDisabling);
  const nowClassDisabled = now.classAnnotations.some((a) => a.name === "Disabled");
  if (oldClassIgnored !== nowClassDisabled)
    refuse(
      "test_migration_mismatch",
      `${id}: the class's @Ignore must become @Disabled, no more, no less`,
    );
  return refusals;
}

/** Old against new test sources: matching, assertions, expected, timeout and @Ignore. */
export function methodRefusals(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
): Refusal[] {
  const refusals: Refusal[] = [];
  const collect = (sources: Readonly<Record<string, string>>): Map<string, MigrationMethod[]> => {
    const byKey = new Map<string, MigrationMethod[]>();
    for (const path of Object.keys(sources).sort(compareCodeUnits)) {
      try {
        for (const m of testMethodsOf(path, sources[path] ?? "")) {
          const key = `${m.className}#${m.name}`;
          byKey.set(key, [...(byKey.get(key) ?? []), m]);
        }
      } catch (error) {
        refusals.push({
          reason: "test_file_changed",
          evidence: `${path} is refused: ${error instanceof Error ? error.message : String(error)}`,
          file: path,
          line: error instanceof JavaParseError ? error.line : 1,
        });
      }
    }
    return byKey;
  };
  const old = collect(before);
  const now = collect(after);
  for (const [key, olds] of [...old].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const matches = now.get(key) ?? [];
    const first = olds[0] as MigrationMethod;
    if (matches.length === 0) {
      refusals.push({
        reason: "test_method_removed",
        evidence: `test ${key} has no new method with the same class and name (removed or renamed)`,
        file: first.file,
        line: first.line,
      });
    } else if (matches.length !== olds.length || matches.length > 1) {
      refusals.push({
        reason: "test_migration_mismatch",
        evidence: `test ${key} has ${matches.length} new methods, expected exactly one`,
        file: matches[0]?.file ?? first.file,
        line: matches[0]?.line ?? first.line,
      });
    } else {
      refusals.push(...compareMethod(first, matches[0] as MigrationMethod));
    }
  }
  for (const [key, news] of [...now].sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (old.has(key)) continue;
    const first = news[0] as MigrationMethod;
    refusals.push({
      reason: "test_migration_mismatch",
      evidence: `new test ${key} has no old method with the same class and name (added or renamed)`,
      file: first.file,
      line: first.line,
    });
  }
  return refusals;
}

/** Same passed, failed and skipped counts per test method in the old and new reports. */
export function resultRefusals(before: TestResults, after: TestResults): Refusal[] {
  const refusals: Refusal[] = [];
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort(compareCodeUnits);
  const zero = { executed: 0, passed: 0, failed: 0, skipped: 0 };
  const show = (o: typeof zero): string =>
    `passed ${o.passed}, failed ${o.failed}, skipped ${o.skipped}`;
  for (const id of ids) {
    const was = before[id] ?? zero;
    const now = after[id] ?? zero;
    if (was.passed === now.passed && was.failed === now.failed && was.skipped === now.skipped)
      continue;
    refusals.push({
      reason: now.failed > was.failed ? "build_failed" : "test_count_dropped",
      evidence: `${id}: ${show(now)}; was ${show(was)}`,
    });
  }
  return refusals;
}

export interface TestMigrationObserved {
  snapshot: MigrationSnapshot;
  results: TestResults | Error;
  pit?: PitBaseline;
}

/** Pure: compares the old snapshot, results and PIT score with the new ones. */
export function evaluateTestMigration(
  before: { snapshot: MigrationSnapshot; results: TestResults; pit?: PitBaseline },
  after: TestMigrationObserved,
): Verdict {
  const checks: Check[] = [];
  const refusals: Refusal[] = [];
  const add = (name: string, found: Refusal[], ok: string): void => {
    refusals.push(...found);
    checks.push({
      name,
      status: found.length === 0 ? "passed" : "failed",
      detail: found.length === 0 ? ok : `${found.length} refusals`,
    });
  };
  add(
    "test_migration_production",
    productionRefusals(before.snapshot, after.snapshot),
    "no production file changed; build files differ only in test scope",
  );
  add(
    "test_migration_methods",
    methodRefusals(before.snapshot.testSources, after.snapshot.testSources),
    "every old test method has one match with the same assertions, exceptions, timeouts and skips",
  );
  if (after.results instanceof Error) {
    refusals.push({
      reason: "build_failed",
      evidence: buildErrorText(after.results, "the new build could not run"),
    });
    checks.push({
      name: "test_migration_results",
      status: "failed",
      detail: after.results.message,
    });
  } else {
    add(
      "test_migration_results",
      resultRefusals(before.results, after.results),
      "every test method has the same result on the old and new build",
    );
  }
  if (after.pit === undefined) {
    checks.push({ name: "pit", status: "not_run", detail: "PIT was not run" });
  } else {
    const pit = comparePit(before.pit, after.pit, TEST_MIGRATION_PIT_TOLERANCE);
    checks.push(pit.check);
    refusals.push(...pit.refusals);
  }
  return refusals.length === 0
    ? { ok: true, checks, mode: TEST_MIGRATION_MODE, requiresApproval: true }
    : { ok: false, refusals, checks, mode: TEST_MIGRATION_MODE, requiresApproval: true };
}

export interface TestMigrationOptions {
  javaHome: string;
  emit: EventSink;
  timeoutMs?: number;
  localRepo?: string;
  offline?: boolean;
  runner?: MavenRunner;
  /** `false` skips PIT (its check is then `not_run`). */
  pit?: boolean;
}

/**
 * Builds the migrated `worktree`, reads its Surefire reports and PIT score, and compares them
 * with `before` (taken before the codemod) and the manifest's results and PIT baseline.
 */
export async function challengeTestMigration(
  before: MigrationSnapshot,
  manifest: Manifest,
  worktree: string,
  options: TestMigrationOptions,
): Promise<Verdict> {
  const { emit } = options;
  emit("challenge_started", { mode: TEST_MIGRATION_MODE });
  const snapshot = await snapshotForMigration(worktree);
  const started = Date.now();
  let results: TestResults | Error;
  try {
    const build = await (options.runner ?? runMaven)({
      cwd: worktree,
      args: ["test"],
      javaHome: options.javaHome,
      timeoutMs: options.timeoutMs ?? 30 * 60_000,
      ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
      ...(options.offline === undefined ? {} : { offline: options.offline }),
    });
    if (build.timedOut) results = new Error(`Maven timed out after ${build.durationMs} ms`);
    else {
      const reports = await collectReports(worktree, started);
      const failures = readReportFailures(await loadReportFiles(worktree, reports));
      const { results: _results, failureCauses: _causes, ...ran } = build;
      if (reports.xml.length === 0)
        results = new Error(`no Surefire reports; Maven exited ${build.exitCode}`);
      else if (failures.some((f) => f.unreadable === true))
        // A cut-off report is a failed check; its text names what can still be read.
        results = new UnreadableReportError({ ...ran, reportFiles: reports.files }, failures);
      else results = readSurefireReports(reports.xml);
    }
  } catch (error) {
    results = error instanceof Error ? error : new Error(String(error));
  }
  if (results instanceof Error) {
    if (results instanceof UnreadableReportError) results.message = redact(results.message);
    else results = new Error(redact(results.message));
    emit("check_failed", { check: "test_migration_results", detail: results.message });
  }
  let pit: PitBaseline | undefined;
  if (options.pit !== false && !(results instanceof Error)) {
    emit("check_started", { check: "pit" });
    try {
      const copy = await prepareWorkCopy(worktree, "test-migration", {
        javaHome: options.javaHome,
        ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
        ...(options.offline === undefined ? {} : { offline: options.offline }),
        ...(options.runner === undefined ? {} : { runner: options.runner }),
      });
      const baseline = manifest.behaviour?.pit;
      pit = await runPit(copy, {
        javaHome: options.javaHome,
        localRepo: options.localRepo ?? sunsetPath(["m2"]),
        suiteGreen: true,
        ...(baseline?.status === "ran" ? { targetClasses: baseline.targetClasses } : {}),
      });
    } catch (error) {
      const reason = redact(error instanceof Error ? error.message : String(error));
      pit = { status: "not_run", reason };
      emit("check_failed", { check: "pit", status: "not_run", detail: reason });
    }
  }
  const verdict = evaluateTestMigration(
    {
      snapshot: before,
      results: manifest.results,
      ...(manifest.behaviour === undefined ? {} : { pit: manifest.behaviour.pit }),
    },
    { snapshot, results, ...(pit === undefined ? {} : { pit }) },
  );
  for (const check of verdict.checks)
    emit(check.status === "failed" ? "check_failed" : "check_finished", {
      check: check.name,
      status: check.status,
      detail: check.detail,
    });
  emit("approval_required", { mode: TEST_MIGRATION_MODE, ok: verdict.ok });
  return verdict;
}
