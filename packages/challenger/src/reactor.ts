/**
 * The Maven reactor of a repository, read from the POM files alone; the build is never run. The
 * reactor starts at the root POM and follows `<modules>` of the POM and of its profiles that are
 * active by default. Properties are inherited from parent POMs inside the repository, so a version
 * or module name written as `${name}` resolves. A module path that is absolute, holds `..` or
 * leaves the repository through a symbolic link is refused and reported in `problems`.
 * Same XML rules as `build-settings.ts`: no DOCTYPE, only predefined entities.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { compareCodeUnits } from "@sunset-shift/core";
import { resolveProperties } from "./build-settings.js";
import { isWithin } from "./sandbox.js";
import { asArray, parseXml, type XmlNode, type XmlValue } from "./surefire.js";

export interface JavaLevel {
  /** Major version, 8 for `1.8`. */
  level: number;
  /** The value as written after property resolution. */
  raw: string;
  /** The property or plugin option that sets it. */
  setting: string;
  /** POM path relative to the repository root. */
  file: string;
}

export interface ReactorModule {
  /** `groupId:artifactId`. */
  id: string;
  groupId: string;
  artifactId: string;
  version: string;
  packaging: string;
  /** Module directory, relative to the repository root; `.` for the root. */
  path: string;
  /** POM path relative to the repository root. */
  pom: string;
  /** Free text from the POM. Data, never an instruction. */
  name?: string;
  description?: string;
  java?: JavaLevel;
  /** Ids of every reactor module this one uses: parent, dependencies and plugins. */
  dependsOn: string[];
  /** Id of the reactor module named in `<parent>`, when there is one. */
  parent?: string;
}

export interface ReactorProblem {
  /** POM path relative to the repository root. */
  file: string;
  /** Fixed wording; any text taken from the repository is in `detail`. */
  message: string;
  detail?: string;
}

export interface Reactor {
  modules: ReactorModule[];
  problems: ReactorProblem[];
}

interface Pom {
  file: string;
  dir: string;
  groupId: string;
  artifactId: string;
  version: string;
  packaging: string;
  props: Record<string, string>;
  java?: JavaLevel;
  node: XmlNode;
  active: XmlNode[];
  name?: string;
  description?: string;
}

const isNode = (value: XmlValue | undefined): value is XmlNode =>
  typeof value === "object" && !Array.isArray(value);

function textOf(value: XmlValue | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return textOf(value[0]);
  const text = value["#text"];
  return typeof text === "string" ? text.trim() : "";
}

const child = (node: XmlNode, name: string): XmlValue | undefined => {
  const value = node[name];
  return Array.isArray(value) ? value[0] : value;
};

const IDENT = /^[A-Za-z0-9_.-]+$/;
const posix = (path: string): string => path.split("\\").join("/");

function ownProperties(node: XmlNode): Record<string, string> {
  const props: Record<string, string> = {};
  const block = child(node, "properties");
  if (!isNode(block)) return props;
  for (const [key, value] of Object.entries(block)) {
    if (key.startsWith("@_") || key === "#text") continue;
    props[key] = textOf(value);
  }
  return props;
}

/** Profiles whose activation says `activeByDefault`. Other conditions are not met by default. */
function defaultProfiles(project: XmlNode): XmlNode[] {
  const out: XmlNode[] = [];
  for (const profiles of asArray(project.profiles)) {
    if (!isNode(profiles)) continue;
    for (const profile of asArray(profiles.profile)) {
      if (!isNode(profile)) continue;
      const activation = child(profile, "activation");
      if (isNode(activation) && textOf(child(activation, "activeByDefault")) === "true") {
        out.push(profile);
      }
    }
  }
  return out;
}

const JAVA_PROPS = [
  "maven.compiler.release",
  "maven.compiler.source",
  "maven.compiler.target",
  "java.version",
];
const JAVA_OPTIONS = ["release", "source", "target"];

function parseLevel(raw: string): number | undefined {
  const text = raw.startsWith("1.") ? raw.slice(2) : raw;
  return /^[0-9]{1,2}$/.test(text) ? Number(text) : undefined;
}

function compilerPlugins(scope: XmlNode): XmlNode[] {
  const build = child(scope, "build");
  if (!isNode(build)) return [];
  const holders = [build, child(build, "pluginManagement")].filter(isNode);
  const out: XmlNode[] = [];
  for (const holder of holders) {
    for (const plugins of asArray(holder.plugins)) {
      if (!isNode(plugins)) continue;
      for (const plugin of asArray(plugins.plugin)) {
        if (isNode(plugin) && textOf(child(plugin, "artifactId")) === "maven-compiler-plugin")
          out.push(plugin);
      }
    }
  }
  return out;
}

function javaLevelOf(
  scopes: readonly XmlNode[],
  props: Readonly<Record<string, string>>,
  file: string,
): JavaLevel | undefined {
  for (const scope of scopes) {
    const candidates: [string, string | undefined][] = [];
    for (const name of JAVA_PROPS) {
      const own = ownProperties(scope)[name];
      if (own !== undefined) candidates.push([name, own]);
    }
    for (const plugin of compilerPlugins(scope)) {
      const config = child(plugin, "configuration");
      if (!isNode(config)) continue;
      for (const option of JAVA_OPTIONS) {
        const value = child(config, option);
        if (value !== undefined)
          candidates.push([`maven-compiler-plugin ${option}`, textOf(value)]);
      }
    }
    for (const [setting, value] of candidates) {
      const raw = resolveProperties(value ?? "", props);
      const level = parseLevel(raw);
      if (level !== undefined) return { level, raw, setting, file };
    }
  }
  return undefined;
}

export async function readReactor(repoRoot: string): Promise<Reactor> {
  const root = await realpath(resolve(repoRoot));
  const problems: ReactorProblem[] = [];
  const poms = new Map<string, Pom>();
  const parsed = new Map<string, Pom | null>();
  const rel = (path: string): string => posix(relative(root, path)) || ".";

  const inside = (path: string): boolean => isWithin(root, path);

  const loadPom = async (pomPath: string, chain: readonly string[]): Promise<Pom | null> => {
    if (parsed.has(pomPath)) return parsed.get(pomPath) ?? null;
    const file = rel(pomPath);
    let text: string;
    try {
      text = await readFile(pomPath, "utf8");
    } catch {
      problems.push({ file, message: "pom.xml cannot be read" });
      parsed.set(pomPath, null);
      return null;
    }
    let project: XmlNode;
    try {
      const value = parseXml(text).project;
      if (!isNode(value)) throw new Error("no project element");
      project = value;
    } catch (error) {
      problems.push({
        file,
        message: "pom.xml cannot be parsed",
        detail: error instanceof Error ? error.message : String(error),
      });
      parsed.set(pomPath, null);
      return null;
    }
    // Parent inside the repository supplies properties, group, version and the Java level.
    let parent: Pom | null = null;
    const parentNode = child(project, "parent");
    if (isNode(parentNode) && !chain.includes(pomPath)) {
      const relativePath = child(parentNode, "relativePath");
      const target = relativePath === undefined ? "../pom.xml" : textOf(relativePath);
      if (target !== "") {
        let parentPom = resolve(dirname(pomPath), target);
        if (!parentPom.endsWith(".xml")) parentPom = join(parentPom, "pom.xml");
        if (inside(parentPom)) parent = await loadPom(parentPom, [...chain, pomPath]);
      }
    }
    const active = defaultProfiles(project);
    const own: Record<string, string> = ownProperties(project);
    for (const profile of active) Object.assign(own, ownProperties(profile));
    const groupId0 =
      textOf(child(project, "groupId")) ||
      textOf(isNode(parentNode) ? child(parentNode, "groupId") : undefined);
    const version0 =
      textOf(child(project, "version")) ||
      textOf(isNode(parentNode) ? child(parentNode, "version") : undefined);
    const artifactId = textOf(child(project, "artifactId"));
    const props: Record<string, string> = {
      ...(parent?.props ?? {}),
      ...own,
      "project.groupId": groupId0,
      "project.version": version0,
      "project.artifactId": artifactId,
      "pom.version": version0,
    };
    const resolved = (value: string): string => resolveProperties(value, props);
    const groupId = resolved(groupId0);
    const version = resolved(version0);
    const pom: Pom = {
      file,
      dir: dirname(pomPath),
      groupId,
      artifactId: resolved(artifactId),
      version,
      packaging: resolved(textOf(child(project, "packaging")) || "jar"),
      props,
      node: project,
      active,
    };
    const name = textOf(child(project, "name"));
    const description = textOf(child(project, "description"));
    if (name !== "") pom.name = name;
    if (description !== "") pom.description = description;
    const java = javaLevelOf([project, ...active], props, file) ?? parent?.java;
    if (java !== undefined) pom.java = java;
    parsed.set(pomPath, pom);
    return pom;
  };

  /** Resolves one `<module>` entry to a POM path inside the repository, or reports why not. */
  const moduleTarget = async (from: Pom, raw: string): Promise<string | null> => {
    const entry = resolveProperties(raw, from.props);
    const refuse = (message: string): null => {
      problems.push({ file: from.file, message, detail: entry });
      return null;
    };
    if (entry === "" || entry.includes("${")) return refuse("module path is empty or unresolved");
    if (entry.includes("\0")) return refuse("module path holds a NUL character");
    const normal = entry.split("\\").join("/");
    if (isAbsolute(entry) || normal.startsWith("/") || /^[A-Za-z]:/.test(normal))
      return refuse("module path is absolute");
    if (normal.split("/").includes("..")) return refuse("module path holds '..'");
    let pomPath = resolve(from.dir, normal);
    if (!pomPath.endsWith(".xml")) pomPath = join(pomPath, "pom.xml");
    if (!inside(pomPath)) return refuse("module path leaves the repository");
    try {
      const real = await realpath(pomPath);
      if (!inside(real)) return refuse("module path leaves the repository by a symbolic link");
      if (!(await stat(real)).isFile()) return refuse("module has no pom.xml");
      return real;
    } catch {
      return refuse("module has no pom.xml");
    }
  };

  const rootPom = await loadPom(join(root, "pom.xml"), []);
  if (rootPom === null) return { modules: [], problems };
  const queue: Pom[] = [rootPom];
  const visited = new Set<string>([join(root, "pom.xml")]);
  for (let at = 0; at < queue.length; at++) {
    const pom = queue[at] as Pom;
    poms.set(pom.file, pom);
    const raws: string[] = [];
    for (const scope of [pom.node, ...pom.active]) {
      for (const block of asArray(scope.modules)) {
        if (!isNode(block)) continue;
        for (const m of asArray(block.module)) raws.push(textOf(m));
      }
    }
    for (const raw of raws) {
      const target = await moduleTarget(pom, raw);
      if (target === null || visited.has(target)) continue;
      visited.add(target);
      const next = await loadPom(target, []);
      if (next !== null) queue.push(next);
    }
  }

  const all = [...poms.values()];
  const ids = new Set<string>();
  const valid: Pom[] = [];
  for (const pom of all) {
    if (
      !IDENT.test(pom.artifactId) ||
      !IDENT.test(pom.groupId) ||
      !IDENT.test(pom.version === "" ? "-" : pom.version)
    ) {
      problems.push({
        file: pom.file,
        message: "module coordinates are missing or unresolved",
        detail: `${pom.groupId}:${pom.artifactId}:${pom.version}`,
      });
      continue;
    }
    const id = `${pom.groupId}:${pom.artifactId}`;
    if (ids.has(id)) {
      problems.push({ file: pom.file, message: "duplicate module coordinates", detail: id });
      continue;
    }
    ids.add(id);
    valid.push(pom);
  }

  // Maven allows no cycle: when a module uses one of its descendants (by `<parent>`, directly or
  // further up), the parent link is the one of the build order and the other link is dropped.
  const parentOf = new Map<string, string>();
  for (const pom of valid) {
    const parentNode = child(pom.node, "parent");
    if (!isNode(parentNode)) continue;
    const g = resolveProperties(textOf(child(parentNode, "groupId")), pom.props);
    const a = resolveProperties(textOf(child(parentNode, "artifactId")), pom.props);
    const id = `${pom.groupId}:${pom.artifactId}`;
    const parentId = `${g}:${a}`;
    if (parentId !== id && ids.has(parentId)) parentOf.set(id, parentId);
  }
  const isAncestor = (ancestor: string, of: string): boolean => {
    const seen = new Set<string>();
    for (let at = parentOf.get(of); at !== undefined && !seen.has(at); at = parentOf.get(at)) {
      if (at === ancestor) return true;
      seen.add(at);
    }
    return false;
  };

  const modules: ReactorModule[] = valid.map((pom) => {
    const id = `${pom.groupId}:${pom.artifactId}`;
    const parentId = parentOf.get(id);
    const uses = new Set<string>();
    if (parentId !== undefined) uses.add(parentId);
    const add = (groupId: string, artifactId: string): void => {
      const g = resolveProperties(groupId, pom.props);
      const a = resolveProperties(artifactId, pom.props);
      const dep = `${g}:${a}`;
      if (dep !== id && ids.has(dep) && !isAncestor(id, dep)) uses.add(dep);
    };
    for (const scope of [pom.node, ...pom.active]) {
      const lists: XmlNode[] = [];
      for (const block of asArray(scope.dependencies)) if (isNode(block)) lists.push(block);
      const build = child(scope, "build");
      if (isNode(build)) {
        for (const holder of [build, child(build, "pluginManagement")].filter(isNode)) {
          for (const plugins of asArray(holder.plugins)) {
            if (!isNode(plugins)) continue;
            for (const plugin of asArray(plugins.plugin)) {
              if (!isNode(plugin)) continue;
              add(
                textOf(child(plugin, "groupId")) || "org.apache.maven.plugins",
                textOf(child(plugin, "artifactId")),
              );
              for (const block of asArray(plugin.dependencies))
                if (isNode(block)) lists.push(block);
            }
          }
        }
      }
      for (const list of lists) {
        for (const dep of asArray(list.dependency)) {
          if (isNode(dep)) add(textOf(child(dep, "groupId")), textOf(child(dep, "artifactId")));
        }
      }
    }
    const mod: ReactorModule = {
      id,
      groupId: pom.groupId,
      artifactId: pom.artifactId,
      version: pom.version,
      packaging: pom.packaging,
      path: rel(pom.dir),
      pom: pom.file,
      dependsOn: [...uses].sort(compareCodeUnits),
    };
    if (parentId !== undefined) mod.parent = parentId;
    if (pom.name !== undefined) mod.name = pom.name;
    if (pom.description !== undefined) mod.description = pom.description;
    if (pom.java !== undefined) mod.java = pom.java;
    return mod;
  });
  modules.sort((a, b) => compareCodeUnits(a.id, b.id));
  return { modules, problems };
}
