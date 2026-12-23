/**
 * `sunset scan <repository> [--json]`: what a night would do with a repository, from the Scout alone.
 * It needs no key, no `.env`, no `config/` file, no budget, no lease, no Omega store and no model, and
 * it runs nothing from the scanned repository: the Scout reads POM files and counts files.
 *
 * A local folder is read in place and never written. A public GitHub repository is cloned into a new
 * folder below `<SUNSET_HOME>/scan/`, which is removed at the end, also after an error. Text that comes
 * from the repository is untrusted: the text output replaces control characters and cuts names.
 *
 * Exit codes: 0 the scan finished, 1 the repository could not be read or cloned, 2 wrong usage.
 */
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { parseXml, type XmlNode, type XmlValue } from "@sunset-shift/challenger";
import {
  appendEvent,
  type CrewEvent,
  compareCodeUnits,
  type EnvSource,
  sunsetHome,
  sunsetPath,
} from "@sunset-shift/core";
import {
  CLONE_TIMEOUT_MS,
  createGitRunner,
  type GitRunner,
  type Untrusted,
} from "@sunset-shift/tools";
import { type ScoutReport, scout } from "./agents/scout.js";
import { isSkippedDirName, SOURCE_ROOT } from "./agents/skip-dirs.js";

export const SCAN_OK = 0;
export const SCAN_FAILED = 1;
export const SCAN_USAGE = 2;

/** A module at or above this Java level needs no migration. */
const TARGET_LEVEL = 17;
const MODULE_LIMIT = 40;
const FILE_LIMIT = 5;
const PROBLEM_LIMIT = 10;
const NAME_LIMIT = 200;
/** A file above this size is not read: a source or POM of this size is not a normal one. */
const MAX_FILE_BYTES = 1024 * 1024;
/** A shallow clone is stopped after five minutes. */
export const SCAN_CLONE_TIMEOUT_MS = 5 * 60_000;
/** `git clone --quiet` prints almost nothing; 1 MiB holds any error text. */
const CLONE_MAX_BUFFER = 1024 * 1024;

// ---------------------------------------------------------------------------------------------
// Trouble spots: one table, easy to extend.

export interface TroubleRule {
  id: string;
  kind: "import" | "plugin";
  /** Shown as the name of the problem. */
  label: string;
  /** What replaces it, in one short clause. */
  replacement: string;
  /** Import rules: the package the import starts with, without the trailing dot. */
  pkg?: string;
  /** Import rules: when set, only these class names directly in the package count. */
  only?: readonly string[];
  /** Plugin rules: the artifactId. */
  artifactId?: string;
  /** Plugin rules: a literal version below this is a problem. Without it any version is. */
  versionBelow?: readonly number[];
}

export const TROUBLE_RULES: readonly TroubleRule[] = [
  {
    id: "javax.xml.bind",
    kind: "import",
    label: "javax.xml.bind (removed from the JDK in Java 11)",
    replacement:
      "add jakarta.xml.bind:jakarta.xml.bind-api 2.3.x and org.glassfish.jaxb:jaxb-runtime 2.3.x",
    pkg: "javax.xml.bind",
  },
  {
    id: "javax.xml.ws",
    kind: "import",
    label: "javax.xml.ws (removed from the JDK in Java 11)",
    replacement: "add jakarta.xml.ws:jakarta.xml.ws-api 2.3.x and com.sun.xml.ws:jaxws-rt 2.3.x",
    pkg: "javax.xml.ws",
  },
  {
    id: "javax.jws",
    kind: "import",
    label: "javax.jws (removed from the JDK in Java 11)",
    replacement: "add jakarta.xml.ws:jakarta.xml.ws-api 2.3.x and com.sun.xml.ws:jaxws-rt 2.3.x",
    pkg: "javax.jws",
  },
  {
    id: "javax.activation",
    kind: "import",
    label: "javax.activation (removed from the JDK in Java 11)",
    replacement: "add jakarta.activation:jakarta.activation-api 1.2.x",
    pkg: "javax.activation",
  },
  {
    id: "javax.annotation",
    kind: "import",
    label: "javax.annotation.Generated, PostConstruct, PreDestroy, Resource (removed in Java 11)",
    replacement: "add jakarta.annotation:jakarta.annotation-api 1.3.x",
    pkg: "javax.annotation",
    only: ["Generated", "PostConstruct", "PreDestroy", "Resource", "Resources"],
  },
  {
    id: "org.omg",
    kind: "import",
    label: "org.omg, CORBA (removed from the JDK in Java 11)",
    replacement: "add a library that offers it, or remove the use",
    pkg: "org.omg",
  },
  {
    id: "jdk.nashorn",
    kind: "import",
    label: "jdk.nashorn (removed from the JDK in Java 15)",
    replacement: "add org.openjdk.nashorn:nashorn-core 15.x",
    pkg: "jdk.nashorn",
  },
  {
    id: "findbugs-maven-plugin",
    kind: "plugin",
    label: "findbugs-maven-plugin does not run on Java 17",
    replacement: "SpotBugs replaces FindBugs",
    artifactId: "findbugs-maven-plugin",
  },
  {
    id: "cobertura-maven-plugin",
    kind: "plugin",
    label: "cobertura-maven-plugin does not run on Java 17",
    replacement: "JaCoCo replaces Cobertura",
    artifactId: "cobertura-maven-plugin",
  },
  {
    id: "jacoco-maven-plugin",
    kind: "plugin",
    label: "jacoco-maven-plugin below 0.8.7 cannot read Java 17 classes",
    replacement: "use 0.8.7 or newer",
    artifactId: "jacoco-maven-plugin",
    versionBelow: [0, 8, 7],
  },
];

export interface ScanFinding {
  /** `TroubleRule.id`. */
  rule: string;
  /** Path relative to the repository root, with `/`. */
  file: string;
}

/** Whether the import `name` (for example `javax.annotation.Generated`) falls under `rule`. */
export function importMatches(rule: TroubleRule, name: string): boolean {
  const pkg = rule.pkg;
  if (pkg === undefined || !name.startsWith(`${pkg}.`)) return false;
  if (rule.only === undefined) return true;
  return rule.only.includes(name.slice(pkg.length + 1));
}

const IMPORT_LINE = /^\s*import\s+(?:static\s+)?([A-Za-z0-9_.]+)/;
const LITERAL_VERSION = /^[0-9]+(?:\.[0-9]+)*$/;

/** True when the literal version `text` is below `limit`; a property or any other text is not. */
export function versionBelow(text: string, limit: readonly number[]): boolean {
  if (!LITERAL_VERSION.test(text)) return false;
  const parts = text.split(".").map(Number);
  for (let i = 0; i < Math.max(parts.length, limit.length); i++) {
    const a = parts[i] ?? 0;
    const b = limit[i] ?? 0;
    if (a !== b) return a < b;
  }
  return false;
}

const textOf = (value: XmlValue | undefined): string => {
  if (value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return textOf(value[0]);
  const text = value["#text"];
  return typeof text === "string" ? text.trim() : "";
};

/** Every `plugin` element below `node`, at any depth (build, pluginManagement, reporting, profiles). */
function pluginsIn(node: XmlValue | undefined, out: XmlNode[] = []): XmlNode[] {
  if (node === undefined || typeof node === "string") return out;
  if (Array.isArray(node)) {
    for (const item of node) pluginsIn(item, out);
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "plugin") {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (typeof item === "object" && !Array.isArray(item)) out.push(item);
      }
    }
    pluginsIn(value, out);
  }
  return out;
}

/** The rule ids a POM text triggers; an unreadable POM triggers none. */
export function pluginRulesOf(pomText: string): string[] {
  let project: XmlValue | undefined;
  try {
    project = parseXml(pomText).project;
  } catch {
    return [];
  }
  const ids = new Set<string>();
  for (const plugin of pluginsIn(project)) {
    const artifactId = textOf(plugin.artifactId);
    for (const rule of TROUBLE_RULES) {
      if (rule.kind !== "plugin" || rule.artifactId !== artifactId) continue;
      if (
        rule.versionBelow === undefined ||
        versionBelow(textOf(plugin.version), rule.versionBelow)
      )
        ids.add(rule.id);
    }
  }
  return [...ids];
}

/** The rule ids the imports of one Java source trigger. */
export function importRulesOf(source: string): string[] {
  const ids = new Set<string>();
  for (const line of source.split("\n")) {
    const name = IMPORT_LINE.exec(line)?.[1];
    if (name === undefined) continue;
    for (const rule of TROUBLE_RULES) {
      if (rule.kind === "import" && importMatches(rule, name)) ids.add(rule.id);
    }
  }
  return [...ids];
}

/** Reads a regular file of at most 1 MB; a symbolic link, a bigger file or an error gives undefined. */
async function readSmall(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Walks real directories only (no symbolic link is followed), skipping `skip-dirs.ts` folders. */
async function filesBelow(dir: string, suffixes: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  const walk = async (path: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.toSorted((a, b) => compareCodeUnits(a.name, b.name))) {
      if (entry.isDirectory()) {
        // Below `src` a directory named `target` is a Java package, not build output.
        if (!isSkippedDirName(entry.name, true)) await walk(join(path, entry.name));
      } else if (entry.isFile() && suffixes.some((s) => entry.name.endsWith(s))) {
        out.push(join(path, entry.name));
      }
    }
  };
  await walk(dir);
  return out;
}

/** True when `path` is a real directory, not a link to one. */
async function isRealDir(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Looks for the trouble spots in the POM and in the `src/main` and `src/test` Java files of every
 * module folder. Nothing is run; files are read as text.
 */
export async function findTroubles(
  root: string,
  modules: readonly { path: string }[],
): Promise<ScanFinding[]> {
  const found = new Map<string, ScanFinding>();
  const add = (rule: string, file: string): void => {
    found.set(`${rule}\0${file}`, { rule, file });
  };
  const rel = (path: string): string => relative(root, path).split("\\").join("/");
  for (const mod of modules) {
    const pomFile = join(mod.path, "pom.xml").split("\\").join("/");
    const pomText = await readSmall(join(root, pomFile));
    if (pomText !== undefined) for (const id of pluginRulesOf(pomText)) add(id, pomFile);
    const src = join(root, mod.path, SOURCE_ROOT);
    if (!(await isRealDir(src))) continue;
    for (const part of ["main", "test"]) {
      const dir = join(src, part);
      if (!(await isRealDir(dir))) continue;
      for (const file of await filesBelow(dir, [".java"])) {
        const text = await readSmall(file);
        if (text !== undefined) for (const id of importRulesOf(text)) add(id, rel(file));
      }
    }
  }
  return [...found.values()].sort(
    (a, b) => compareCodeUnits(a.rule, b.rule) || compareCodeUnits(a.file, b.file),
  );
}

/** Groovy and Kotlin test files below `src/test` of each module, by module path. */
export async function otherTestFiles(
  root: string,
  modules: readonly { path: string }[],
): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const mod of modules) {
    const src = join(root, mod.path, SOURCE_ROOT);
    const dir = join(src, "test");
    if (!(await isRealDir(src)) || !(await isRealDir(dir))) continue;
    const files = await filesBelow(dir, OTHER_TEST_SUFFIXES);
    if (files.length > 0) out[mod.path] = files.length;
  }
  return out;
}

const OTHER_TEST_SUFFIXES = [".groovy", ".kt", ".kts"];
/** Most folder names kept from a folder that has no `pom.xml` at the top. */
const POM_FOLDER_KEEP = 1000;

export interface ScanLayout {
  /** A `pom.xml` lies at the top. */
  topPom: boolean;
  /** Without a top POM: the folders directly below the top that hold a `pom.xml`. */
  pomFolders: string[];
  /** Groovy and Kotlin test files per module path. */
  otherTests: Readonly<Record<string, number>>;
}

/** Whether `pom.xml` is a real file in `dir` (a symbolic link does not count). */
async function hasPom(dir: string): Promise<boolean> {
  try {
    return (await lstat(join(dir, "pom.xml"))).isFile();
  } catch {
    return false;
  }
}

/** The top POM, and when it is missing the folders below the top that have one. */
export async function readTopLayout(
  root: string,
): Promise<Pick<ScanLayout, "topPom" | "pomFolders">> {
  if (await hasPom(root)) return { topPom: true, pomFolders: [] };
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return { topPom: false, pomFolders: [] };
  }
  const names: string[] = [];
  for (const entry of entries.toSorted((a, b) => compareCodeUnits(a.name, b.name))) {
    if (names.length >= POM_FOLDER_KEEP) break;
    if (!entry.isDirectory() || isSkippedDirName(entry.name, false)) continue;
    if (await hasPom(join(root, entry.name))) names.push(entry.name);
  }
  return { topPom: false, pomFolders: names };
}

// ---------------------------------------------------------------------------------------------
// The result and its text.

export type ModuleAction = "migrate" | "level unknown" | "already there" | "no code";

export interface ScanModule {
  id: string;
  path: string;
  packaging: string;
  /** Major version, or null when no POM states it. */
  java: number | null;
  javaFile: string | null;
  mainFiles: number;
  testFiles: number;
  /** Java test methods only. */
  testMethods: number;
  /** Groovy and Kotlin test files below `src/test`. */
  otherTestFiles: number;
  /** Every module it uses; the text prints only the ones that are not implied. */
  waitsFor: string[];
  action: ModuleAction;
}

export interface ScanTrouble {
  rule: string;
  kind: "import" | "plugin";
  label: string;
  replacement: string;
  files: string[];
}

export interface ScanResult {
  repository: string;
  buildSystem: "maven" | "unknown";
  java: { level: number; setting: string; file: string } | null;
  moduleCount: number;
  totals: { mainFiles: number; testFiles: number; testMethods: number };
  /** Whether a `pom.xml` lies at the top. */
  topPom: boolean;
  /** No top POM: the folders directly below the top that hold a `pom.xml`. */
  pomFolders: string[];
  modules: ScanModule[];
  /** Counts over the modules marked `migrate`, and over those marked `level unknown`. */
  first: {
    withTests: number;
    withoutTests: number;
    withoutJavaTests: number;
    levelUnknown: number;
  };
  troubles: ScanTrouble[];
  problems: { file: string; message: string; detail?: string }[];
}

const unwrap = (value: Untrusted | undefined): string | undefined => value?.text;

export function actionOf(mod: {
  packaging: string;
  mainFiles: number;
  testFiles: number;
  java: number | null;
}): ModuleAction {
  if (mod.packaging === "pom" && mod.mainFiles === 0 && mod.testFiles === 0) return "no code";
  if (mod.java === null) return "level unknown";
  return mod.java >= TARGET_LEVEL ? "already there" : "migrate";
}

/** Pure: the Scout's report and the findings become the facts the command prints. */
export function buildScanResult(
  report: ScoutReport,
  findings: readonly ScanFinding[],
  repository: string,
  givenLayout?: ScanLayout,
): ScanResult {
  const layout: ScanLayout = givenLayout ?? { topPom: true, pomFolders: [], otherTests: {} };
  const maven = report.buildSystem === "maven";
  const modules: ScanModule[] = maven
    ? report.modules.map((m) => {
        const java = m.java?.level ?? null;
        return {
          id: m.id,
          path: m.path,
          packaging: m.packaging,
          java,
          javaFile: m.java?.file ?? null,
          mainFiles: m.mainFiles,
          testFiles: m.testFiles,
          testMethods: m.testMethods,
          otherTestFiles: layout.otherTests[m.path] ?? 0,
          waitsFor: [...m.dependsOn],
          action: actionOf({ ...m, java }),
        };
      })
    : [];
  const migrating = modules.filter((m) => m.action === "migrate");
  const troubles: ScanTrouble[] = [];
  if (maven) {
    for (const rule of TROUBLE_RULES) {
      const files = findings.filter((f) => f.rule === rule.id).map((f) => f.file);
      if (files.length === 0) continue;
      troubles.push({
        rule: rule.id,
        kind: rule.kind,
        label: rule.label,
        replacement: rule.replacement,
        files,
      });
    }
  }
  return {
    repository,
    buildSystem: report.buildSystem,
    java:
      maven && report.java !== null
        ? { level: report.java.level, setting: report.java.setting, file: report.java.file }
        : null,
    moduleCount: modules.length,
    totals: { ...report.totals },
    topPom: layout.topPom,
    pomFolders: [...layout.pomFolders],
    modules,
    first: {
      withTests: migrating.filter((m) => m.testMethods > 0).length,
      withoutTests: migrating.filter((m) => m.testMethods === 0 && m.otherTestFiles === 0).length,
      withoutJavaTests: migrating.filter((m) => m.testMethods === 0 && m.otherTestFiles > 0).length,
      levelUnknown: modules.filter((m) => m.action === "level unknown").length,
    },
    troubles,
    problems:
      maven || layout.topPom
        ? report.problems.map((p) => {
            const detail = unwrap(p.detail);
            return {
              file: p.file,
              message: p.message,
              ...(detail === undefined ? {} : { detail }),
            };
          })
        : [],
  };
}

/** Control characters (C0, DEL, C1, line and paragraph separators) become a space. */
export function plain(text: string, limit = NAME_LIMIT): string {
  const chars = Array.from(text, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    const control =
      code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
    return control ? " " : ch;
  });
  return chars.length > limit ? `${chars.slice(0, limit).join("")}…` : chars.join("");
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * What a module waits for, as the text shows it: modules with no code are left out, and so is a
 * module that another listed module already waits for, directly or further up.
 */
export function shownWaits(m: ScanModule, all: readonly ScanModule[]): string[] {
  const byId = new Map(all.map((x) => [x.id, x]));
  const reaches = (from: string, target: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(byId.get(from)?.waitsFor ?? [])];
    while (stack.length > 0) {
      const id = stack.pop() ?? "";
      if (id === target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(byId.get(id)?.waitsFor ?? []));
    }
    return false;
  };
  const listed = m.waitsFor.filter((id) => byId.get(id)?.action !== "no code");
  return listed.filter((id) => !listed.some((other) => other !== id && reaches(other, id)));
}

function moduleLine(m: ScanModule, at: number, all: readonly ScanModule[]): string {
  const level = m.java === null ? "Java level not stated" : `Java ${m.java}`;
  const shown = shownWaits(m, all);
  const waits = shown.length === 0 ? "" : `, waits for ${shown.map((w) => plain(w)).join(", ")}`;
  const tests =
    m.testMethods === 0 && m.otherTestFiles > 0
      ? "no Java tests"
      : count(m.testMethods, "Java test method", "Java test methods");
  return `  ${at}. ${plain(m.id)}: ${m.action} (${level}, ${tests}${waits})`;
}

/** Where the night crew lives; the standalone package points here instead of at `pnpm` commands. */
export const REPOSITORY_URL = "https://github.com/Prashant-thakur77/sunset-shift";

const PACKS_NEED_MAVEN =
  "The crew's Java packs need Maven, so it could not work on this repository as it is.";

/** The lines for a folder without a usable Maven project. */
function noMavenLines(result: ScanResult, standalone: boolean): string[] {
  if (result.topPom) {
    return [
      "Build system: Maven, but the pom.xml at the top could not be used as a project.",
      ...problemLines(result),
    ];
  }
  const lines = ["Build system: there is no pom.xml at the top of this folder."];
  if (result.pomFolders.length > 0) {
    const shown = result.pomFolders.slice(0, FILE_LIMIT).map((f) => plain(f));
    const more =
      result.pomFolders.length > FILE_LIMIT
        ? ` and ${result.pomFolders.length - FILE_LIMIT} more`
        : "";
    lines.push(
      "",
      `Folders directly below it hold a pom.xml: ${shown.join(", ")}${more}.`,
      `Clone the repository and scan one of those folders, for example: ${standalone ? "npx sunset-shift" : "pnpm sunset"} scan <clone>/<folder>`,
    );
  } else {
    lines.push("", PACKS_NEED_MAVEN);
  }
  return lines;
}

function problemLines(result: ScanResult): string[] {
  if (result.problems.length === 0) return [];
  const lines = ["", "Problems in the POM files:"];
  for (const p of result.problems.slice(0, PROBLEM_LIMIT)) {
    const detail = p.detail === undefined ? "" : ` (${plain(p.detail)})`;
    lines.push(`  ${plain(p.file)}: ${plain(p.message)}${detail}`);
  }
  if (result.problems.length > PROBLEM_LIMIT)
    lines.push(`  … and ${result.problems.length - PROBLEM_LIMIT} more`);
  return lines;
}

/** The sentences of "What the crew would do first"; a count of 0 has none. */
function firstLines(first: ScanResult["first"]): string[] {
  const lines: string[] = [];
  if (first.withTests > 0) {
    lines.push(
      `  ${count(first.withTests, "module has", "modules have")} Java tests to hold the new code to. The crew measures their coverage on the old Java first, and writes tests for a module where it is too low.`,
    );
  }
  if (first.withoutTests > 0) {
    lines.push(
      `  ${count(first.withoutTests, "module has", "modules have")} no tests. For those the crew first writes tests and opens them as a pull request; a person merges it before the module moves on.`,
    );
  }
  if (first.withoutJavaTests > 0) {
    lines.push(
      `  ${count(first.withoutJavaTests, "module has", "modules have")} no Java tests but Groovy or Kotlin test files. This scan counts Java test methods only.`,
    );
  }
  if (first.levelUnknown > 0) {
    lines.push(
      `  ${count(first.levelUnknown, "module states", "modules state")} no Java level, and a parent POM from outside the repository may already set 17 or more. A night takes such a module through the same steps as the others; where they change nothing, the module ends as skipped, "unchanged: the patch is empty".`,
    );
  }
  return lines;
}

/** The plain-text output. */
export function renderScanText(result: ScanResult, standalone = false): string {
  const lines: string[] = [`Repository: ${plain(result.repository)}`];
  if (result.buildSystem !== "maven") {
    lines.push(...noMavenLines(result, standalone));
  } else {
    lines.push("Build system: Maven");
    lines.push(
      result.java === null
        ? "Java level: not stated in any POM"
        : `Java level: ${result.java.level}, set by ${plain(result.java.setting)} in ${plain(result.java.file)}`,
    );
    lines.push(
      `Modules: ${result.moduleCount}`,
      `Main files: ${result.totals.mainFiles}`,
      `Test files: ${result.totals.testFiles}`,
      `Java test methods: ${result.totals.testMethods}`,
      "",
      "Modules in the order a night would take them:",
    );
    result.modules.slice(0, MODULE_LIMIT).forEach((m, i) => {
      lines.push(moduleLine(m, i + 1, result.modules));
    });
    if (result.modules.length > MODULE_LIMIT)
      lines.push(`  … and ${result.modules.length - MODULE_LIMIT} more`);
    const first = firstLines(result.first);
    if (first.length > 0) lines.push("", "What the crew would do first:", ...first);
    if (result.troubles.length > 0) {
      lines.push("", "Known trouble spots:");
      for (const t of result.troubles) {
        lines.push(`  ${t.label}: ${t.replacement}`);
        for (const file of t.files.slice(0, FILE_LIMIT)) lines.push(`    ${plain(file)}`);
        if (t.files.length > FILE_LIMIT)
          lines.push(`    … and ${t.files.length - FILE_LIMIT} more files`);
      }
    }
    lines.push(...problemLines(result));
  }
  lines.push(
    "",
    standalone
      ? `Nothing was built, changed or sent. To start a night, clone ${REPOSITORY_URL} and read docs/operating.md there.`
      : "Nothing was built, changed or sent. To start a night, read docs/operating.md.",
  );
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------------------------
// Where the repository comes from.

export type ScanTarget =
  { kind: "local"; path: string } | { kind: "github"; owner: string; name: string };

const SAFE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const GITHUB_PREFIX = "https://github.com/";

/** `owner/name` or a github.com address; undefined when it is neither. */
export function parseGithub(text: string): { owner: string; name: string } | undefined {
  let rest = text.startsWith(GITHUB_PREFIX) ? text.slice(GITHUB_PREFIX.length) : text;
  if (rest.endsWith("/")) rest = rest.slice(0, -1);
  if (rest.endsWith(".git")) rest = rest.slice(0, -4);
  const parts = rest.split("/");
  const [owner, name] = parts;
  if (parts.length !== 2 || owner === undefined || name === undefined) return undefined;
  return SAFE_NAME.test(owner) && SAFE_NAME.test(name) ? { owner, name } : undefined;
}

/** A path when it starts with `.`, `/` or `~` or is a folder; else a GitHub name; else undefined. */
export async function resolveTarget(text: string, env: EnvSource): Promise<ScanTarget | undefined> {
  const home = env.HOME;
  const expanded = text === "~" || text.startsWith("~/") ? `${home ?? ""}${text.slice(1)}` : text;
  const pathLike = /^[./~]/.test(text);
  if (pathLike) return { kind: "local", path: resolve(expanded) };
  const folder = await stat(expanded).then(
    (s) => s.isDirectory(),
    () => false,
  );
  if (folder) return { kind: "local", path: resolve(expanded) };
  const github = parseGithub(text);
  return github === undefined ? undefined : { kind: "github", ...github };
}

export interface CloneRequest {
  owner: string;
  name: string;
  url: string;
  /** A new, empty folder below `<SUNSET_HOME>/scan/`. */
  dest: string;
}
export type Cloner = (request: CloneRequest) => Promise<void>;

/** Environment added to the git call: no LFS download, no global git config. */
export const CLONE_ENV: Readonly<Record<string, string>> = {
  GIT_LFS_SKIP_SMUDGE: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

/**
 * The arguments of the shallow clone. The runner adds no hooks, no prompts and no system config; the
 * extra `-c` options switch off every credential helper and the LFS filter, and no submodule is fetched.
 */
export function cloneArgs(url: string, dest: string): string[] {
  return [
    "-c",
    "credential.helper=",
    "-c",
    "filter.lfs.smudge=",
    "-c",
    "filter.lfs.process=",
    "-c",
    "filter.lfs.required=false",
    "clone",
    "--quiet",
    "--depth",
    "1",
    "--no-tags",
    "--single-branch",
    "--no-recurse-submodules",
    "--",
    url,
    dest,
  ];
}

export const githubUrl = (owner: string, name: string): string =>
  `${GITHUB_PREFIX}${owner}/${name}.git`;

/** The real cloner, on the crew's git runner: a 5 minute limit and a 1 MiB output buffer. */
export function gitCloner(
  run: GitRunner = createGitRunner({
    transferTimeoutMs: Math.min(SCAN_CLONE_TIMEOUT_MS, CLONE_TIMEOUT_MS),
    maxBuffer: CLONE_MAX_BUFFER,
  }),
): Cloner {
  return async ({ url, dest }) => {
    await run({ args: cloneArgs(url, dest), env: CLONE_ENV });
  };
}

// ---------------------------------------------------------------------------------------------
// The command.

export interface ScanInput {
  repository: string;
  json: boolean;
  env: EnvSource;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Default: the real shallow clone. Tests inject a fake. */
  clone?: Cloner;
  /** Default: appends to `<SUNSET_HOME>/scan/events`. */
  emit?: (event: CrewEvent) => void;
  now?: () => Date;
  /** True for the `sunset-shift` npm package, which has no `pnpm sunset` command. */
  standalone?: boolean;
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split("\n", 1)[0] ?? "";

/** Git's wording when GitHub asks for a login: the repository is missing or private. */
const NOT_PUBLIC_TEXTS = ["could not read username", "terminal prompts disabled"];

/** The message of a failed clone: one plain sentence for a missing or private repository. */
export function cloneFailure(label: string, error: unknown): string {
  const text = messageOf(error);
  const lower = text.toLowerCase();
  if (NOT_PUBLIC_TEXTS.some((piece) => lower.includes(piece))) {
    return `cannot clone ${label}: it does not exist or is not public`;
  }
  return `cannot clone ${label}: ${text}`;
}

export async function runScanCommand(input: ScanInput): Promise<number> {
  const now = input.now ?? (() => new Date());
  const epoch = now().toISOString().slice(0, 10);
  const emit =
    input.emit ??
    ((event: CrewEvent): void => {
      try {
        appendEvent(sunsetPath(["scan", "events"], input.env), event, input.env);
      } catch {
        // An event that cannot be written must not stop a read-only scan.
      }
    });
  const say = (kind: string, data?: CrewEvent["data"]): void =>
    emit({
      ts: now().toISOString(),
      epoch,
      agent: "controller",
      kind,
      ...(data === undefined ? {} : { data }),
    });
  const fail = (kind: string, message: string, code: number): number => {
    say(kind, { message });
    input.err(`sunset scan: ${message}\n`);
    return code;
  };

  const target = await resolveTarget(input.repository, input.env);
  if (target === undefined) {
    return fail(
      "scan_usage",
      "give a folder, owner/name or https://github.com/owner/name",
      SCAN_USAGE,
    );
  }
  say("scan_started", { source: target.kind });
  let label = input.repository;
  let work: string;
  let cleanup: (() => Promise<void>) | undefined;
  if (target.kind === "local") {
    work = target.path;
    const isDir = await stat(work).then(
      (s) => s.isDirectory(),
      () => false,
    );
    if (!isDir) return fail("scan_failed", "the folder cannot be read", SCAN_FAILED);
  } else {
    label = `${target.owner}/${target.name}`;
    const scanDir = join(sunsetHome(input.env), "scan");
    try {
      await mkdir(scanDir, { recursive: true });
      work = await mkdtemp(join(scanDir, "clone-"));
    } catch (error) {
      return fail(
        "scan_failed",
        `cannot make a folder to clone into: ${messageOf(error)}`,
        SCAN_FAILED,
      );
    }
    const dest = work;
    cleanup = async () => {
      try {
        await rm(dest, { recursive: true, force: true });
        say("scan_clone_removed");
      } catch (error) {
        say("scan_cleanup_failed", { message: messageOf(error) });
      }
    };
    try {
      say("scan_clone_started", { repo: label });
      await (input.clone ?? gitCloner())({
        owner: target.owner,
        name: target.name,
        url: githubUrl(target.owner, target.name),
        dest,
      });
      say("scan_clone_done");
    } catch (error) {
      const code = fail("scan_failed", cloneFailure(label, error), SCAN_FAILED);
      await cleanup();
      return code;
    }
  }
  try {
    const report = await scout({ name: label, path: work }, { epoch, emit, now });
    const root = resolve(work);
    const maven = report.buildSystem === "maven";
    const findings = maven ? await findTroubles(root, report.modules) : [];
    const top = maven ? { topPom: true, pomFolders: [] } : await readTopLayout(root);
    const otherTests = maven ? await otherTestFiles(root, report.modules) : {};
    const result = buildScanResult(report, findings, label, { ...top, otherTests });
    input.out(
      input.json
        ? `${JSON.stringify(result, null, 2)}\n`
        : renderScanText(result, input.standalone === true),
    );
    say("scan_done", { modules: result.moduleCount, troubles: result.troubles.length });
    return SCAN_OK;
  } catch (error) {
    return fail("scan_failed", `cannot read ${basename(label)}: ${messageOf(error)}`, SCAN_FAILED);
  } finally {
    if (cleanup !== undefined) await cleanup();
  }
}
