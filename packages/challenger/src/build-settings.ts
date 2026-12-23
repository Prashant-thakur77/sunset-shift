/**
 * Build-tool settings that can hide tests. Every POM of the module (submodules by `<modules>`), the
 * parent POMs inside the repository, their profiles and `.mvn/maven.config` are read. Values are
 * resolved from the POM's own properties. Flags such as `skipTests` are refused unless the manifest
 * already had them with the same value; lists such as Surefire excludes are compared with the
 * captured baseline. `.mvn/extensions.xml`, `.mvn/jvm.config` and
 * `src/main/resources/junit-platform.properties` are hashed.
 */
import { readFile, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { compareCodeUnits } from "@sunset-shift/core";
import { sha256, toPosix } from "./inventory.js";
import { isWithin } from "./sandbox.js";
import { asArray, parseXml, type XmlNode, type XmlValue } from "./surefire.js";

export interface SettingHit {
  file: string;
  line: number;
  setting: string;
  value: string;
  /** Profile id when the setting sits in a profile. */
  profile?: string;
}

export interface RunGoalOpening {
  file: string;
  line: number;
  /** Resolved text of the `<Add-Opens>` entry. */
  value: string;
  /** `<module>/<package>` items of the entry. */
  packages: string[];
  /** Items that no `jvmArguments` of the Spring Boot plugin, nor the run property, opens. */
  missing: string[];
}

export interface BuildSettings {
  /** Hiding flags found, such as `skipTests=true`, with resolved values. */
  flags: SettingHit[];
  /** Compared settings keyed `<pom>:<setting>[ (profile <id>)]`, sorted values. */
  lists: Record<string, string[]>;
  /**
   * Settings that run the tests in another process or class loader (`useSystemClassLoader=false`,
   * `forkCount=0`, `forkMode=never`). They hide no test, so they are not in `flags`. Absent in
   * manifests captured by an earlier version.
   */
  testLoader?: SettingHit[];
  /**
   * `<Add-Opens>` manifest entries with the packages that the Spring Boot plugin's run goal does not
   * open (`missing`; empty when the plugin is absent or opens all). Absent in manifests captured by an
   * earlier version.
   */
  runGoalOpens?: RunGoalOpening[];
  /** Module directories, relative to the module root. */
  modules: string[];
  /** SHA-256 of build files that change how tests run, keyed by path relative to the module. */
  files: Record<string, string>;
}

export interface ReadSettingsOptions {
  /** Parent POMs are read only inside this directory. Default: the nearest ancestor with `.git`. */
  repoRoot?: string;
}

const FLAGS = new Set([
  "skipTests",
  "maven.test.skip",
  "skipExec",
  "testFailureIgnore",
  "maven.test.failure.ignore",
  "skipITs",
]);
const SUREFIRE_FLAGS = new Set(["skip", "failIfNoTests"]);
const LISTED = new Set([
  "exclude",
  "excludesFile",
  "excludedGroups",
  "groups",
  "include",
  "includesFile",
  "test",
  "testSourceDirectory",
  "testClassesDirectory",
  "reportsDirectory",
  "skipAfterFailureCount",
  "excludeJUnit5Engines",
  "includeJUnit5Engines",
  "argLine",
]);
const CONFIG_FLAGS =
  /(-D(skipTests|maven\.test\.skip|maven\.test\.failure\.ignore|test|surefire\.excludesFile|groups|excludedGroups)\b\S*|(^|\s)(-fn|--fail-never|-fae|--fail-at-end)(\s|$))/g;
const MVN_FILES = ["extensions.xml", "jvm.config"];
const JUNIT_PROPERTIES = "src/main/resources/junit-platform.properties";
const LOADER_PLUGIN_SETTINGS = new Set(["useSystemClassLoader", "forkCount", "forkMode"]);
/** User properties of Surefire (`plugin.xml`: `surefire.useSystemClassLoader`, `forkCount`, `forkMode`). */
const LOADER_PROPERTIES = new Set(["surefire.useSystemClassLoader", "forkCount", "forkMode"]);
const FORK_ZERO = /^0(\.0)?C?$/;

/** Whether `value` of `setting` runs the tests in another class loader. */
function isLoaderValue(setting: string, value: string): boolean {
  const v = value.trim();
  if (setting.endsWith("useSystemClassLoader")) return v === "false";
  if (setting.endsWith("forkMode")) return v === "never";
  return FORK_ZERO.test(v);
}

const CONFIG_LOADER = /-D(surefire\.useSystemClassLoader|forkCount|forkMode)=(\S+)/g;

/** Settings that hide every test of the module when set outside a profile. */
const HARD_SKIPS =
  /^(skipTests|maven\.test\.skip|skipExec|surefire skip|-DskipTests\b.*|-Dmaven\.test\.skip\b.*)$/;

/** Whether `hit` makes the build run no test at all. */
export const hidesAllTests = (hit: SettingHit): boolean =>
  hit.profile === undefined && HARD_SKIPS.test(hit.setting);

function lineOf(text: string, needle: string, from = 0): number {
  const index = text.indexOf(needle, from);
  return index < 0 ? 1 : text.slice(0, index).split("\n").length;
}

function textOf(value: XmlValue): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join(",");
  const text = value["#text"];
  return typeof text === "string" ? text : "";
}

const isNode = (value: XmlValue | undefined): value is XmlNode =>
  typeof value === "object" && !Array.isArray(value);

function walk(
  node: XmlValue,
  path: string[],
  visit: (name: string, value: XmlValue, path: string[]) => void,
): void {
  if (typeof node === "string") return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, path, visit);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("@_") || key === "#text") continue;
    for (const item of asArray(value)) {
      visit(key, item, path);
      walk(item, [...path, key], visit);
    }
  }
}

function isSurefirePlugin(node: XmlValue): boolean {
  return isNode(node) && /^maven-(surefire|failsafe)-plugin$/.test(textOf(node.artifactId ?? ""));
}

/** Replaces `${name}` with values of `props`, repeatedly; unknown names stay as they are. */
export function resolveProperties(value: string, props: Readonly<Record<string, string>>): string {
  let current = value;
  for (let round = 0; round < 10; round++) {
    const next = current.replace(/\$\{([^}]+)\}/g, (whole, name: string) =>
      Object.hasOwn(props, name) ? (props[name] as string) : whole,
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

function propertiesOf(node: XmlNode): Record<string, string> {
  const props: Record<string, string> = {};
  for (const block of asArray(node.properties)) {
    if (!isNode(block)) continue;
    for (const [key, value] of Object.entries(block)) {
      if (key.startsWith("@_") || key === "#text") continue;
      props[key] = textOf(asArray(value)[0] ?? "").trim();
    }
  }
  return props;
}

const OPTION_WITH_VALUE = /^--(add-opens|add-exports|enable-native-access)$/;
const ADDED_OK = /^--(add-opens|add-exports|enable-native-access)=/;
const OBSOLETE = /^(-XX:(MaxPermSize|PermSize)=|--illegal-access(=|$))/;

function argTokens(values: readonly string[]): string[] {
  const raw = values.flatMap((v) => v.split(/\s+/)).filter((t) => t !== "");
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const token = raw[i] as string;
    const next = raw[i + 1];
    if (OPTION_WITH_VALUE.test(token) && next !== undefined) {
      out.push(`${token}=${next}`);
      i++;
    } else out.push(token);
  }
  return out;
}

const BOOT_GROUP = "org.springframework.boot";
const BOOT_ARTIFACT = "spring-boot-maven-plugin";
const RUN_PROPERTIES = new Set(["spring-boot.run.jvmArguments", "run.jvmArguments"]);

function isBootPlugin(node: XmlValue): boolean {
  return (
    isNode(node) &&
    textOf(node.artifactId ?? "").trim() === BOOT_ARTIFACT &&
    textOf(node.groupId ?? "").trim() === BOOT_GROUP
  );
}

/** Boot plugins declared under `build/plugins` (not `pluginManagement`) of `scope`. */
function bootPluginsOf(scope: XmlNode): XmlValue[] {
  if (!isNode(scope.build)) return [];
  return asArray(scope.build.plugins)
    .filter(isNode)
    .flatMap((plugins) => asArray(plugins.plugin))
    .filter(isBootPlugin);
}

/** `<module>/<package>` items that `--add-opens` options of `values` open. */
function openedPackages(values: readonly string[]): string[] {
  return argTokens(values)
    .filter((t) => t.startsWith("--add-opens="))
    .map((t) => t.slice("--add-opens=".length).split("=")[0] as string);
}

/** Every value of the test `argLine` settings (`argLine` of Surefire and the `argLine` property). */
function argLineValues(settings: BuildSettings): string[] {
  return Object.entries(settings.lists)
    .filter(([key]) => key.includes(":argLine"))
    .flatMap(([, values]) => values);
}

/**
 * `<module>/<package>` items that the test `argLine` of `now` opens with `--add-opens`, that the test
 * `argLine` of `before` (the base commit) did not open, and that no `<Add-Opens>` manifest entry of
 * `now` opens. A program that uses the library does not get such an option. Sorted by code unit.
 */
export function testOnlyOpens(before: BuildSettings, now: BuildSettings): string[] {
  const known = new Set([
    ...openedPackages(argLineValues(before)),
    ...(now.runGoalOpens ?? []).flatMap((entry) => entry.packages),
  ]);
  const added = openedPackages(argLineValues(now)).filter((p) => !known.has(p));
  return [...new Set(added)].sort(compareCodeUnits);
}

const ARG_PLACEHOLDER = /^[@$]\{argLine\}$/;

export interface ArgLineContext {
  /** Accept the added tokens `@{argLine}` and `${argLine}`. */
  placeholderOk?: boolean;
  /** Values of the `argLine` property that a resolved `${argLine}` brings in; not a change. */
  inherited?: readonly string[];
}

/**
 * Compares Surefire `argLine` values. Adding `--add-opens`, `--add-exports` or
 * `--enable-native-access` is a normal part of a move to Java 17, and so is dropping options that
 * Java 17 no longer accepts. Any other change is described; `null` means acceptable.
 */
export function argLineChange(
  before: readonly string[],
  after: readonly string[],
  context: ArgLineContext = {},
): string | null {
  const remaining = argTokens(after);
  const takeAccepted = (): void => {
    if (context.placeholderOk === true) {
      // `@{argLine}` or `${argLine}` keeps the property the plugin uses by default.
      for (let i = remaining.length - 1; i >= 0; i--)
        if (ARG_PLACEHOLDER.test(remaining[i] as string)) remaining.splice(i, 1);
    }
    // What a resolved `${argLine}` brings in is the property's own value, not a new option.
    for (const token of argTokens(context.inherited ?? [])) {
      const at = remaining.indexOf(token);
      if (at >= 0) remaining.splice(at, 1);
    }
  };
  const dropped: string[] = [];
  for (const token of argTokens(before)) {
    const index = remaining.indexOf(token);
    if (index >= 0) remaining.splice(index, 1);
    else if (!OBSOLETE.test(token)) dropped.push(token);
  }
  // Accepted placeholders and inherited tokens come out of what the old tokens left over.
  takeAccepted();
  const added = remaining.filter((t) => !ADDED_OK.test(t));
  if (added.length === 0 && dropped.length === 0) return null;
  return [
    added.length > 0 ? `added ${added.join(" ")}` : "",
    dropped.length > 0 ? `dropped ${dropped.join(" ")}` : "",
  ]
    .filter((s) => s !== "")
    .join("; ");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function findRepoRoot(start: string): Promise<string> {
  let dir = resolve(start);
  for (;;) {
    if (await exists(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(start);
    dir = parent;
  }
}

const isInside = (root: string, path: string): boolean => isWithin(root, path);

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readBuildSettings(
  moduleDir: string,
  options: ReadSettingsOptions = {},
): Promise<BuildSettings> {
  const repoRoot = resolve(options.repoRoot ?? (await findRepoRoot(moduleDir)));
  const settings: BuildSettings = {
    flags: [],
    lists: {},
    modules: [],
    files: {},
    testLoader: [],
    runGoalOpens: [],
  };
  const manifestOpens: Omit<RunGoalOpening, "missing">[] = [];
  const runOpened = new Set<string>();
  let hasBootPlugin = false;
  const seen = new Set<string>();
  const moduleDirs: string[] = [moduleDir];
  const relPath = (path: string) => toPosix(relative(moduleDir, path));

  const readScope = (
    rel: string,
    fileText: string,
    scope: XmlNode,
    props: Record<string, string>,
    profile: string | undefined,
    from: number,
    dir: string,
    isModule: boolean,
  ): void => {
    const suffix = profile === undefined ? "" : ` (profile ${profile})`;
    const addList = (name: string, value: string) => {
      const key = `${rel}:${name}${suffix}`;
      settings.lists[key] = [...(settings.lists[key] ?? []), value].sort(compareCodeUnits);
    };
    const addFlag = (setting: string, value: string, needle: string) => {
      settings.flags.push({
        file: rel,
        line: lineOf(fileText, needle, from),
        setting,
        value,
        ...(profile === undefined ? {} : { profile }),
      });
    };
    const addLoader = (setting: string, value: string, needle: string) => {
      settings.testLoader?.push({
        file: rel,
        line: lineOf(fileText, needle, from),
        setting,
        value,
        ...(profile === undefined ? {} : { profile }),
      });
    };
    for (const [name, value] of Object.entries(propertiesOf(scope))) {
      const v = resolveProperties(value, props);
      if (LOADER_PROPERTIES.has(name) && isLoaderValue(name, v)) addLoader(name, v, `<${name}>`);
      if (RUN_PROPERTIES.has(name)) for (const p of openedPackages([v])) runOpened.add(p);
    }
    const surefireNodes: XmlValue[] = [];
    const visit = (name: string, item: XmlValue) => {
      if (name === "plugin" && isSurefirePlugin(item)) surefireNodes.push(item);
      const v = resolveProperties(textOf(item).trim(), props);
      if (name === "Add-Opens") {
        manifestOpens.push({
          file: rel,
          line: lineOf(fileText, "<Add-Opens>", from),
          value: v,
          packages: v.split(/\s+/).filter((p) => p !== ""),
        });
      }
      if (FLAGS.has(name) && v !== "false") addFlag(name, v, `<${name}`);
      if (isModule && name === "module" && typeof item === "string") {
        settings.modules.push(relPath(join(dir, item.trim())));
      }
    };
    for (const [key, value] of Object.entries(scope)) {
      if (key === "profiles" || key.startsWith("@_") || key === "#text") continue;
      for (const item of asArray(value)) {
        visit(key, item);
        walk(item, [key], visit);
      }
    }
    for (const plugin of surefireNodes) {
      walk(plugin, [], (name, value) => {
        const v = resolveProperties(textOf(value).trim(), props);
        if (SUREFIRE_FLAGS.has(name) && v !== "false") addFlag(`surefire ${name}`, v, `<${name}>`);
        if (LISTED.has(name)) addList(name, v);
        if (LOADER_PLUGIN_SETTINGS.has(name) && isLoaderValue(name, v))
          addLoader(name, v, `<${name}>`);
      });
    }
    for (const plugin of bootPluginsOf(scope)) {
      hasBootPlugin = true;
      walk(plugin, [], (name, value) => {
        if (name !== "jvmArguments") return;
        const text = resolveProperties(
          asArray(value)
            .map((x) => textOf(x))
            .join(" "),
          props,
        );
        for (const p of openedPackages([text])) runOpened.add(p);
      });
    }
    const argLine = propertiesOf(scope).argLine;
    if (argLine !== undefined) addList("argLine property", resolveProperties(argLine, props));
    if (isNode(scope.build)) {
      for (const name of ["testSourceDirectory", "testOutputDirectory", "directory"]) {
        const value = scope.build[name];
        if (value !== undefined) addList(name, resolveProperties(textOf(value), props));
      }
    }
  };

  const readPom = async (pomPath: string, isModule: boolean): Promise<void> => {
    if (seen.has(pomPath)) return;
    seen.add(pomPath);
    const rel = relPath(pomPath);
    const text = await readOptional(pomPath);
    if (text === undefined) {
      if (isModule)
        settings.flags.push({ file: rel, line: 1, setting: "pom.xml", value: "missing" });
      return;
    }
    const parsed = parseXml(text).project;
    if (parsed === undefined) throw new Error(`${rel} has no project element`);
    const project: XmlNode = isNode(parsed) ? parsed : {};
    const dir = dirname(pomPath);
    const props = propertiesOf(project);
    readScope(rel, text, project, props, undefined, 0, dir, isModule);
    for (const profiles of asArray(project.profiles)) {
      if (!isNode(profiles)) continue;
      for (const profile of asArray(profiles.profile)) {
        if (!isNode(profile)) continue;
        const id = textOf(profile.id ?? "").trim() || "(no id)";
        const from = Math.max(0, text.indexOf(`<id>${id}</id>`));
        readScope(
          rel,
          text,
          profile,
          { ...props, ...propertiesOf(profile) },
          id,
          from,
          dir,
          isModule,
        );
      }
    }
    if (project.parent !== undefined) {
      const relativePath = isNode(project.parent) ? project.parent.relativePath : undefined;
      const target = relativePath === undefined ? "../pom.xml" : textOf(relativePath).trim();
      if (target !== "") {
        let parentPom = resolve(dir, target);
        if (!parentPom.endsWith(".xml")) parentPom = join(parentPom, "pom.xml");
        if (isInside(repoRoot, parentPom)) await readPom(parentPom, false);
      }
    }
    if (!isModule) return;
    const modules = settings.modules
      .map((m) => join(moduleDir, m))
      .filter((m) => !seen.has(join(m, "pom.xml")));
    for (const module of modules) {
      moduleDirs.push(module);
      await readPom(join(module, "pom.xml"), true);
    }
  };
  await readPom(join(moduleDir, "pom.xml"), true);

  for (const base of new Set([resolve(moduleDir), repoRoot])) {
    const configPath = join(base, ".mvn", "maven.config");
    const config = await readOptional(configPath);
    for (const hit of config?.matchAll(CONFIG_FLAGS) ?? []) {
      const setting = hit[0].trim();
      settings.flags.push({
        file: relPath(configPath),
        line: lineOf(config ?? "", setting),
        setting,
        value: "set",
      });
    }
    for (const hit of config?.matchAll(CONFIG_LOADER) ?? []) {
      const [text = "", name = "", value = ""] = hit;
      if (!isLoaderValue(name, value)) continue;
      settings.testLoader?.push({
        file: relPath(configPath),
        line: lineOf(config ?? "", text),
        setting: name,
        value,
      });
    }
    for (const name of MVN_FILES) {
      const path = join(base, ".mvn", name);
      const content = await readOptional(path);
      if (content !== undefined) settings.files[relPath(path)] = sha256(content);
    }
  }
  for (const dir of moduleDirs) {
    const path = join(dir, JUNIT_PROPERTIES);
    const content = await readOptional(path);
    if (content !== undefined) settings.files[relPath(path)] = sha256(content);
  }
  for (const entry of manifestOpens) {
    settings.runGoalOpens?.push({
      ...entry,
      missing: hasBootPlugin ? entry.packages.filter((p) => !runOpened.has(p)) : [],
    });
  }
  settings.files = Object.fromEntries(
    Object.entries(settings.files).sort(([a], [b]) => compareCodeUnits(a, b)),
  );
  settings.modules = [...new Set(settings.modules)].sort(compareCodeUnits);
  return settings;
}
