/**
 * Helpers of the Characterizer's coverage measurement: whether the JaCoCo agent started in the test
 * JVMs, the agent jar and JVM option for attaching it directly, and which source files say that they
 * are generated. Everything here reads the disposable worktree only.
 */
import { open, readdir, readFile, rm, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  asArray,
  attr,
  collectReports,
  type MavenResult,
  parseXml,
  readSurefireReports,
} from "@sunset-shift/challenger";
import { compareCodeUnits } from "@sunset-shift/core";

/** What the JVM prints when two agents conflict (read from a Surefire `.dumpstream`). */
export const AGENT_FAILED_TEXT = "processing of -javaagent failed";
/** The JaCoCo runtime agent that is attached directly, and its pinned version. */
export const AGENT_VERSION = "0.8.16";
/** Most generated file names listed to the Test Keeper. */
export const MAX_GENERATED_NAMES = 20;
/** A dumpstream is read only up to this size: the JVM's fatal message is at its start. */
const DUMPSTREAM_READ_BYTES = 1_048_576;
/** A source file is read up to this size for the comment before its first type. */
const HEADER_READ_BYTES = 65_536;

export const CONFLICT_MESSAGE =
  "the project brings its own coverage agent, so coverage is measured with that one";
export const ATTACHED_MESSAGE =
  "the project sets the test JVM's options itself, so the coverage agent is attached directly";

/** Every file below `dir` whose name `match`es, without following symbolic links. */
export async function filesBelow(
  dir: string,
  match: (name: string) => boolean,
  out: string[] = [],
): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await filesBelow(path, match, out);
    else if (entry.isFile() && match(entry.name)) out.push(path);
  }
  return out;
}

export type AgentState =
  { state: "started" } | { state: "failed"; reason: string } | { state: "missing" };

async function headOf(path: string): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(DUMPSTREAM_READ_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Whether the coverage agent started in the test JVMs of `dir`. A dumpstream that says the agent
 * failed decides first; else every `*.exec` file below `target` being empty means it failed; no
 * `*.exec` at all is `missing`, since the project may have moved the file but not removed it.
 */
export async function agentState(dir: string): Promise<AgentState> {
  const target = join(dir, "target");
  const streams = (await filesBelow(target, (n) => n.endsWith(".dumpstream"))).sort(
    compareCodeUnits,
  );
  for (const file of streams) {
    if ((await headOf(file)).includes(AGENT_FAILED_TEXT))
      return {
        state: "failed",
        reason: `the test JVM died with "${AGENT_FAILED_TEXT}" (${relative(dir, file).split(sep).join("/")}), so no test ran`,
      };
  }
  const execs = (await filesBelow(target, (n) => n.endsWith(".exec"))).sort(compareCodeUnits);
  if (execs.length === 0) return { state: "missing" };
  let empty = true;
  for (const file of execs) if ((await stat(file)).size > 0) empty = false;
  if (empty)
    return {
      state: "failed",
      reason: `the coverage data file ${relative(dir, execs[0] ?? "")
        .split(sep)
        .join("/")} is empty, so the agent did not start`,
    };
  return { state: "started" };
}

/** Removes the coverage data, the dumpstreams and the old report below `dir/target`. */
export async function removeAgentFiles(dir: string): Promise<void> {
  const target = join(dir, "target");
  const files = [
    ...(await filesBelow(target, (n) => n.endsWith(".exec"))),
    ...(await filesBelow(target, (n) => n.endsWith(".dumpstream"))),
  ];
  for (const file of files) await rm(file, { force: true });
  await rm(join(target, "site", "jacoco"), { recursive: true, force: true });
}

/** At least one test ran (not skipped) in the Surefire reports of `dir`, or in the run's own results. */
export async function testsRan(dir: string, run: MavenResult): Promise<boolean> {
  if (Object.values(run.results ?? {}).some((o) => o.executed > 0)) return true;
  try {
    const reports = await collectReports(dir);
    return Object.values(readSurefireReports(reports.xml)).some((o) => o.executed > 0);
  } catch {
    // an unreadable report counts no test
    return false;
  }
}

/** The package named by the first `package x.y;` line of a Java source, or `""` for the default package. */
export function packageOf(source: string): string {
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("package ") && line.endsWith(";"))
      return line.slice("package ".length, -1).trim();
  }
  return "";
}

/** Every `.java` file below `dir`, found without following symbolic links. */
export async function javaSources(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await javaSources(path)));
    else if (entry.isFile() && entry.name.endsWith(".java")) found.push(path);
  }
  return found;
}

async function sourcesOf(dir: string): Promise<string[]> {
  try {
    return (await javaSources(join(dir, "src", "main", "java"))).sort(compareCodeUnits);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The packages of the module's production classes, as JaCoCo `includes` patterns. */
export async function productionPackages(dir: string): Promise<string[]> {
  const packages = new Set<string>();
  for (const file of await sourcesOf(dir)) {
    const pkg = packageOf(await readFile(file, "utf8"));
    if (pkg !== "") packages.add(`${pkg}.*`);
  }
  return [...packages].sort(compareCodeUnits);
}

/**
 * The JVM option that attaches the agent jar of the crew's local repository directly, or a reason
 * why that is not possible. The jar is `org.jacoco.agent-<version>-runtime.jar`, which the plugin
 * downloads for `prepare-agent`. The option is quoted for `JAVA_TOOL_OPTIONS`, so a path with a
 * space survives; a quote or a comma in a path cannot be written and is refused.
 */
export async function directAgentOption(
  localRepo: string,
  dir: string,
): Promise<{ ok: true; option: string } | { ok: false; reason: string }> {
  const jar = join(
    localRepo,
    "org",
    "jacoco",
    "org.jacoco.agent",
    AGENT_VERSION,
    `org.jacoco.agent-${AGENT_VERSION}-runtime.jar`,
  );
  try {
    await stat(jar);
  } catch {
    return { ok: false, reason: "the JaCoCo agent jar is not in the local Maven repository" };
  }
  const destfile = join(dir, "target", "jacoco.exec");
  for (const path of [jar, destfile]) {
    if (path.includes('"') || path.includes(","))
      return {
        ok: false,
        reason: "a path holds a quote or a comma, which an agent option cannot carry",
      };
  }
  const packages = await productionPackages(dir);
  const parts = [`destfile=${destfile}`, "append=true"];
  if (packages.length > 0) parts.push(`includes=${packages.join(":")}`);
  return { ok: true, option: `-javaagent:"${jar}=${parts.join(",")}"` };
}

// ---------------------------------------------------------------------------------------------
// Generated sources

/**
 * Whether a source says itself that it is generated: one comment before the first type declaration
 * holds both `generated` and `do not edit`, in any case. A run of `//` lines is one comment. Package
 * and import statements are skipped; the first other token is the type declaration (or its
 * annotation), and nothing after it counts.
 */
export function isGeneratedSource(source: string): boolean {
  const text = source.length > HEADER_READ_BYTES ? source.slice(0, HEADER_READ_BYTES) : source;
  let i = 0;
  let lineRun = "";
  const holdsBoth = (comment: string): boolean => {
    const lower = comment.toLowerCase();
    return lower.includes("generated") && /do\s+not\s+edit/.test(lower);
  };
  while (i < text.length) {
    const rest = text.slice(i);
    const ws = rest.length - rest.trimStart().length;
    if (ws > 0) {
      // a blank line ends a run of line comments
      if (rest.slice(0, ws).split("\n").length > 2) lineRun = "";
      i += ws;
      continue;
    }
    if (rest.startsWith("//")) {
      const end = rest.indexOf("\n");
      lineRun += `${end === -1 ? rest : rest.slice(0, end)}\n`;
      if (holdsBoth(lineRun)) return true;
      i += end === -1 ? rest.length : end;
      continue;
    }
    lineRun = "";
    if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/");
      const comment = end === -1 ? rest : rest.slice(0, end + 2);
      if (holdsBoth(comment)) return true;
      i += comment.length;
      continue;
    }
    if (rest.startsWith("package ") || rest.startsWith("import ")) {
      const end = rest.indexOf(";");
      if (end === -1) return false;
      i += end + 1;
      continue;
    }
    return false;
  }
  return false;
}

/** The generated sources of the module: key `pkg/File.java` (as in a JaCoCo report) to its path. */
export async function generatedSources(dir: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const file of await sourcesOf(dir)) {
    const source = await readFile(file, "utf8");
    if (!isGeneratedSource(source)) continue;
    const pkg = packageOf(source).replaceAll(".", "/");
    const name = file.slice(file.lastIndexOf(sep) + 1);
    found.set(pkg === "" ? name : `${pkg}/${name}`, relative(dir, file).split(sep).join("/"));
  }
  return found;
}

export interface ReportFile {
  /** `pkg/File.java` */
  key: string;
  covered: number;
  missed: number;
  /** Dotted class names of the report that come from this file. */
  classes: string[];
}

/** The per-file line counters of a JaCoCo report (the safe XML reader of the challenger). */
export function reportFiles(xml: string): ReportFile[] {
  const head = xml.slice(0, 500).replace(/<!DOCTYPE[^>]*>/, "");
  const report = parseXml(head + xml.slice(500)).report;
  const out = new Map<string, ReportFile>();
  if (report === undefined || typeof report === "string" || Array.isArray(report)) return [];
  for (const pkg of asArray(report.package)) {
    if (typeof pkg === "string" || Array.isArray(pkg)) continue;
    const pkgName = attr(pkg, "name") ?? "";
    const keyOf = (file: string): string => (pkgName === "" ? file : `${pkgName}/${file}`);
    for (const sf of asArray(pkg.sourcefile)) {
      const name = attr(sf, "name");
      if (name === undefined || typeof sf === "string" || Array.isArray(sf)) continue;
      for (const counter of asArray(sf.counter)) {
        if (attr(counter, "type") !== "LINE") continue;
        out.set(keyOf(name), {
          key: keyOf(name),
          covered: Number(attr(counter, "covered") ?? 0),
          missed: Number(attr(counter, "missed") ?? 0),
          classes: [],
        });
      }
    }
    for (const cls of asArray(pkg.class)) {
      const name = attr(cls, "name");
      const file = attr(cls, "sourcefilename");
      if (name === undefined || file === undefined) continue;
      out.get(keyOf(file))?.classes.push(name.replaceAll("/", "."));
    }
  }
  return [...out.values()];
}

export interface LeftOut {
  /** Files of the report that are generated and hold lines. */
  files: number;
  lines: number;
  /** At most {@link MAX_GENERATED_NAMES} paths, sorted by code unit. */
  names: string[];
  classes: Set<string>;
}

/**
 * The generated files of the report (matched by package and file name), with their lines. Returns
 * `undefined` when none match, or when no other file with code is left: the whole figure is used.
 */
export function leftOut(
  files: readonly ReportFile[],
  generated: ReadonlyMap<string, string>,
  total: { covered: number; missed: number },
): (LeftOut & { covered: number; missed: number }) | undefined {
  let covered = 0;
  let missed = 0;
  let count = 0;
  const names: string[] = [];
  const classes = new Set<string>();
  for (const file of files) {
    const path = generated.get(file.key);
    if (path === undefined || file.covered + file.missed === 0) continue;
    count++;
    covered += file.covered;
    missed += file.missed;
    names.push(path);
    for (const c of file.classes) classes.add(c);
  }
  if (count === 0) return undefined;
  const rest = { covered: total.covered - covered, missed: total.missed - missed };
  if (rest.covered + rest.missed <= 0) return undefined;
  return {
    files: count,
    lines: covered + missed,
    names: names.sort(compareCodeUnits).slice(0, MAX_GENERATED_NAMES),
    classes,
    ...rest,
  };
}
