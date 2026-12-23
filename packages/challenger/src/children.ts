/**
 * The modules below a parent POM. A parent has no classes of its own, so its patch is judged by the
 * golden outputs and fuzzing of the modules that inherit from it. This file picks those modules,
 * builds their class paths inside the parent's work copy and keeps the time limit they share.
 */
import { readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { compareCodeUnits, redact } from "@sunset-shift/core";
import type { GoldenBaseline } from "./golden.js";
import { type MavenRunner, runMaven } from "./maven.js";
import { readReactor } from "./reactor.js";
import type { CheckCause } from "./run-dir.js";
import { DEPENDENCY_PLUGIN, type WorkCopy } from "./workcopy.js";

/** Golden time allowed for each child; the limit of all children together is this times their number. */
export const GOLDEN_TIME_LIMIT_MS = 5 * 60_000;
/** The limit of all children together never exceeds this. */
export const CHILDREN_TIME_CAP_MS = 20 * 60_000;
/** Maven reads one child's class path in the parent's work copy: it only resolves, so 10 minutes is ample. */
export const CHILD_CLASSPATH_TIMEOUT_MS = 10 * 60_000;

/** The pit detail of a parent: its modules are not mutated in this task. */
export const PARENT_PIT_DETAIL =
  "the parent has no classes; the mutation check does not cover its modules";
/** The reason PIT gives for a module without classes; a parent's old baseline carries it. */
export const NO_CLASSES_REASON = "the module has no classes to mutate";

/** One child's part of a parent's baseline: what a module records for golden and fuzz. */
export interface ChildBaseline {
  golden?: GoldenBaseline;
  goldenNotRun?: string;
  goldenNotRunCause?: CheckCause;
  /** The child's old classes, kept below SUNSET_HOME for the fuzz check. */
  oldClasses?: { path: string; sha256: string };
  oldClasspath: string[];
  /** SHA-256 of every file below the child's `src/main/java`, by path relative to the child. */
  sources: Record<string, string>;
}

/** The time allowed for `count` children together. */
export const childrenLimitMs = (count: number, perChildMs = GOLDEN_TIME_LIMIT_MS): number =>
  Math.min(CHILDREN_TIME_CAP_MS, perChildMs * count);

/** `<path>: <evidence>`: a child's difference begins with its path. */
export const childEvidence = (path: string, evidence: string): string => `${path}: ${evidence}`;

/**
 * The reactor modules below `moduleDir` whose Java level comes from the parent or may be set by
 * its patch: a module with a level of its own in its own POM is left out. Sorted by path. A module
 * without classes is dropped later, when its build output is read.
 */
export async function childModules(moduleDir: string): Promise<string[]> {
  const reactor = await readReactor(moduleDir);
  return reactor.modules
    .filter((m) => m.path !== "." && (m.java === undefined || m.java.file !== m.pom))
    .map((m) => m.path)
    .sort(compareCodeUnits);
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

export interface ChildCopyOptions {
  javaHome: string;
  localRepo?: string;
  offline?: boolean;
  runner?: MavenRunner;
}

/**
 * The work copy of the child at `path`: the parent's copy already holds its build output, and
 * Maven reads the child's test class path from there, with the modules it needs in the reactor.
 */
export async function childCopy(
  parent: WorkCopy,
  path: string,
  index: number,
  options: ChildCopyOptions,
): Promise<WorkCopy> {
  const output = join(parent.dir, `sunset-classpath-${index}.txt`);
  const run = await (options.runner ?? runMaven)({
    cwd: parent.dir,
    args: [
      "-pl",
      path,
      "-am",
      "test-compile",
      `${DEPENDENCY_PLUGIN}:build-classpath`,
      `-Dmdep.outputFile=${output}`,
      "-Dmdep.includeScope=test",
    ],
    javaHome: options.javaHome,
    timeoutMs: CHILD_CLASSPATH_TIMEOUT_MS,
    ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
    ...(options.offline === undefined ? {} : { offline: options.offline }),
  });
  if (run.exitCode !== 0 || run.timedOut)
    throw new Error(
      `the test class path of ${path} could not be read: ${redact(run.outputTail.slice(-600))}`,
    );
  const text = await readFile(output, "utf8").catch(() => "");
  const dir = join(parent.dir, path);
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
