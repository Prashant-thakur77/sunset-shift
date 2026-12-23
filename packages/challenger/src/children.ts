/**
 * The modules below a parent POM. A parent has no classes of its own, so its patch is judged by the
 * golden outputs and fuzzing of the modules that inherit from it. This file picks those modules,
 * reads their class paths from the parent's work copy (one Maven run built the whole tree) and keeps
 * the time limit they share.
 */
import { readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { compareCodeUnits, redact } from "@sunset-shift/core";
import { type GoldenBaseline, readModuleClasses } from "./golden.js";
import { readReactor } from "./reactor.js";
import type { CheckCause } from "./run-dir.js";
import { CLASSPATH_OUTPUT, type WorkCopy } from "./workcopy.js";

/** Golden time allowed for each child; the limit of all children together is this times their number. */
export const GOLDEN_TIME_LIMIT_MS = 5 * 60_000;
/** The limit of all children together never exceeds this. */
export const CHILDREN_TIME_CAP_MS = 20 * 60_000;

/** The pit detail of a parent: its modules are not mutated in this task. */
export const PARENT_PIT_DETAIL =
  "the parent has no classes; the mutation check does not cover its modules";
/** The reason PIT gives for a module without classes; a parent's old baseline carries it. */
export const NO_CLASSES_REASON = "the module has no classes to mutate";

/** A folder of classes kept below SUNSET_HOME, with the hash it had when it was kept. */
export interface KeptClasses {
  path: string;
  sha256: string;
}

/** One child's part of a parent's baseline: what a module records for golden and fuzz. */
export interface ChildBaseline {
  golden?: GoldenBaseline;
  goldenNotRun?: string;
  goldenNotRunCause?: CheckCause;
  /** The child's old classes, kept below SUNSET_HOME for the fuzz check. */
  oldClasses?: KeptClasses;
  /** Classes of sibling modules on the child's class path, kept like its own; `oldClasspath` names them. */
  oldLibraries?: KeptClasses[];
  oldClasspath: string[];
  /** SHA-256 of every file below the child's `src/main/java`, by path relative to the child. */
  sources: Record<string, string>;
  /** The child sets its Java level in its own POM; it is compared only when it changed. */
  ownLevel?: boolean;
  /** SHA-256 of the child's `pom.xml`, kept for a child with a level of its own. */
  pom?: string;
}

/** The time allowed for `count` children together. */
export const childrenLimitMs = (count: number, perChildMs = GOLDEN_TIME_LIMIT_MS): number =>
  Math.min(CHILDREN_TIME_CAP_MS, perChildMs * count);

/** `<path>: <evidence>`: a child's difference begins with its path. */
export const childEvidence = (path: string, evidence: string): string => `${path}: ${evidence}`;

/** A reactor module below the parent; `ownLevel` when its own POM sets its Java level. */
export interface ChildModule {
  path: string;
  ownLevel: boolean;
}

/** Every module below the parent, and the problems the reactor reported, as text. */
export interface ChildModuleList {
  modules: ChildModule[];
  problems: string[];
}

/**
 * Every reactor module below `moduleDir`, sorted by path; a module with a level of its own is marked,
 * not left out. A module without classes is dropped later, when its build output is read.
 */
export async function childModules(moduleDir: string): Promise<ChildModuleList> {
  const reactor = await readReactor(moduleDir);
  const modules = reactor.modules
    .filter((m) => m.path !== ".")
    .map((m) => ({ path: m.path, ownLevel: m.java !== undefined && m.java.file === m.pom }))
    .sort((a, b) => compareCodeUnits(a.path, b.path));
  const problems = reactor.problems.map((p) =>
    redact(`${p.file}: ${p.message}${p.detail === undefined ? "" : ` (${p.detail})`}`),
  );
  return { modules, problems };
}

/**
 * The number of classes below `dir`. A folder that is not there holds none; any other error (a file
 * that cannot be read) is thrown, so that it is never taken for "no classes".
 */
export async function countClasses(dir: string): Promise<number> {
  try {
    return (await readModuleClasses(dir)).length;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

/**
 * The modules that name the POM module at `modulePath` as their parent, when it is a POM module of
 * a repository that lists no module below it: a parent that is not the root (`dynodao-parent`). Its
 * own folder holds no test, so the capture runs these modules instead. Empty for the root, for a
 * module with classes and for a POM that nothing names as a parent.
 */
export async function separateParentChildren(
  repoRoot: string,
  modulePath: string,
): Promise<string[]> {
  if (modulePath === "." || modulePath === "") return [];
  const { modules } = await readReactor(repoRoot);
  const self = modules.find((m) => m.path === modulePath);
  if (self === undefined || self.packaging !== "pom") return [];
  const below = modules.some((m) => m.path.startsWith(`${modulePath}/`));
  if (below) return [];
  return modules
    .filter((m) => m.parent === self.id)
    .map((m) => m.path)
    .sort(compareCodeUnits);
}

/**
 * The work copy of the module at `path`, inside the parent's copy. The parent's one Maven run built
 * the whole tree and wrote each module's class path to its own file, so nothing runs here and no
 * build can delete another module's classes. Throws when the module's file is missing.
 */
export async function childCopy(parent: WorkCopy, path: string): Promise<WorkCopy> {
  const dir = join(parent.dir, path);
  let text: string;
  try {
    text = await readFile(join(dir, ...CLASSPATH_OUTPUT.split("/")), "utf8");
  } catch {
    throw new Error(
      `the test class path of ${path} could not be read: Maven wrote no ${CLASSPATH_OUTPUT}`,
    );
  }
  return {
    dir,
    classesDir: join(dir, "target", "classes"),
    testClassesDir: join(dir, "target", "test-classes"),
    dependencies: text
      .trim()
      .split(delimiter)
      .filter((p) => p !== ""),
  };
}
