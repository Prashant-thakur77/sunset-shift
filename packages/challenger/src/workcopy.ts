/**
 * A copy of a built module below `SUNSET_HOME/pit/<hash>`, a name without spaces, outside the
 * module's worktree: harness inputs and PIT reports never land in the pull request. The test class
 * path comes from Maven's dependency plugin, pinned, without touching the module's POM.
 */
import { cp, lstat, mkdir, readFile, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { type JsonObject, redact, sunsetPath } from "@sunset-shift/core";
import { sha256 } from "./inventory.js";
import { type MavenRunner, runMaven } from "./maven.js";
import { readReactor } from "./reactor.js";

export const DEPENDENCY_PLUGIN = "org.apache.maven.plugins:maven-dependency-plugin:3.8.1";

/**
 * Properties that switch off the front-end steps of a build (npm, yarn, bower, gulp, grunt, webpack
 * through `frontend-maven-plugin` and its kin). They make files for a browser, never Java classes,
 * and the sandbox has no network, so they must not stop a run that only compiles to read a class path.
 */
export const FRONTEND_SKIPS: readonly string[] = [
  "-Dskip.npm=true",
  "-Dskip.installnodenpm=true",
  "-Dskip.yarn=true",
  "-Dskip.installyarn=true",
  "-Dskip.bower=true",
  "-Dskip.gulp=true",
  "-Dskip.grunt=true",
  "-Dskip.webpack=true",
];

/**
 * Where the dependency plugin writes a module's test class path. Relative: Maven resolves it against
 * each module's own folder, so one run over a whole tree gives every module its own file.
 */
export const CLASSPATH_OUTPUT = "target/sunset-classpath.txt";

export interface WorkCopy {
  dir: string;
  classesDir: string;
  testClassesDir: string;
  /** Dependency JARs of the test class path, module classes excluded. */
  dependencies: string[];
}

export interface WorkCopyOptions {
  javaHome: string;
  localRepo?: string;
  offline?: boolean;
  runner?: MavenRunner;
  timeoutMs?: number;
  /** Receives `work_copy_built` when the module had no build output and was built in the copy. */
  emit?: (kind: string, data: JsonObject) => void;
}

const present = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  );

const SKIP = new Set(["target", ".git"]);

/**
 * Copies `moduleDir` to a fresh work copy named after `label`. Throws when Maven fails.
 *
 * The module's `target` is taken when it is there. Without it (a checkout that was never built, as
 * when a stored manifest is measured again, or output removed by a later Maven run in the same
 * tree) the copy itself is built with `test-compile` in the same Maven call that reads the class
 * path. A module that still has no `target/classes` or `target/test-classes` afterwards has nothing
 * to compile there (packaging `pom`, no sources): those directories are made empty.
 */
export function prepareWorkCopy(
  moduleDir: string,
  label: string,
  options: WorkCopyOptions,
): Promise<WorkCopy> {
  return prepare(moduleDir, label, options, false);
}

/** `retried`: the module's `target` vanished during the copy once; a second time is an error. */
async function prepare(
  moduleDir: string,
  label: string,
  options: WorkCopyOptions,
  retried: boolean,
): Promise<WorkCopy> {
  const dir = sunsetPath(["pit", sha256(`${moduleDir}\u0000${label}`).slice(0, 16)]);
  // Local scratch below SUNSET_HOME, not an external write.
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await cp(moduleDir, dir, {
    recursive: true,
    filter: (src) => !SKIP.has(src.slice(moduleDir.length + 1).split(/[\\/]/)[0] ?? ""),
  });
  const output = join(dir, ...CLASSPATH_OUTPUT.split("/"));
  // A tree of modules is always built in the copy, in one run: `runMaven` deletes every `target`
  // below its folder, and only the root's output is copied back below.
  const multi = await readReactor(moduleDir).then(
    (r) => r.modules.some((m) => m.path !== "."),
    () => false,
  );
  const built = !retried && !multi && (await present(join(moduleDir, "target")));
  const run = await (options.runner ?? runMaven)({
    cwd: dir,
    args: [
      ...(built ? [] : ["test-compile"]),
      `${DEPENDENCY_PLUGIN}:build-classpath`,
      `-Dmdep.outputFile=${CLASSPATH_OUTPUT}`,
      "-Dmdep.includeScope=test",
      ...FRONTEND_SKIPS,
    ],
    javaHome: options.javaHome,
    timeoutMs: options.timeoutMs ?? 10 * 60_000,
    ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
    ...(options.offline === undefined ? {} : { offline: options.offline }),
  });
  if (run.exitCode !== 0 || run.timedOut)
    throw new Error(`the test class path could not be read: ${redact(run.outputTail.slice(-600))}`);
  const text = await readFile(output, "utf8").catch(() => "");
  const dependencies = text
    .trim()
    .split(delimiter)
    .filter((p) => p !== "");
  if (built) {
    // `force: false` and `errorOnExist: false` are the defaults; a `target` that vanished since the
    // check above is the same as one that was never made, so ENOENT falls through to the build.
    try {
      await cp(join(moduleDir, "target"), join(dir, "target"), { recursive: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || retried) throw error;
      return prepare(moduleDir, label, options, true);
    }
  } else options.emit?.("work_copy_built", { label });
  const classesDir = join(dir, "target", "classes");
  const testClassesDir = join(dir, "target", "test-classes");
  // Local scratch below SUNSET_HOME, not an external write: empty when the module compiles nothing.
  await mkdir(classesDir, { recursive: true });
  await mkdir(testClassesDir, { recursive: true });
  return {
    dir,
    classesDir,
    testClassesDir,
    dependencies,
  };
}
