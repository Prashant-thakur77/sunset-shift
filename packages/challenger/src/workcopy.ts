/**
 * A copy of a built module below `SUNSET_HOME/pit/<hash>`, a name without spaces, outside the
 * module's worktree: harness inputs and PIT reports never land in the pull request. The test class
 * path comes from Maven's dependency plugin, pinned, without touching the module's POM.
 */
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { redact, sunsetPath } from "@sunset-shift/core";
import { sha256 } from "./inventory.js";
import { type MavenRunner, runMaven } from "./maven.js";

export const DEPENDENCY_PLUGIN = "org.apache.maven.plugins:maven-dependency-plugin:3.8.1";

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
}

const SKIP = new Set(["target", ".git"]);

/** Copies `moduleDir` (built) to a fresh work copy named after `label`. Throws when Maven fails. */
export async function prepareWorkCopy(
  moduleDir: string,
  label: string,
  options: WorkCopyOptions,
): Promise<WorkCopy> {
  const dir = sunsetPath(["pit", sha256(`${moduleDir}\u0000${label}`).slice(0, 16)]);
  // Local scratch below SUNSET_HOME, not an external write.
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await cp(moduleDir, dir, {
    recursive: true,
    filter: (src) => !SKIP.has(src.slice(moduleDir.length + 1).split(/[\\/]/)[0] ?? ""),
  });
  const output = join(dir, "sunset-classpath.txt");
  const run = await (options.runner ?? runMaven)({
    cwd: dir,
    args: [
      `${DEPENDENCY_PLUGIN}:build-classpath`,
      `-Dmdep.outputFile=${output}`,
      "-Dmdep.includeScope=test",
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
  await cp(join(moduleDir, "target"), join(dir, "target"), { recursive: true });
  return {
    dir,
    classesDir: join(dir, "target", "classes"),
    testClassesDir: join(dir, "target", "test-classes"),
    dependencies,
  };
}
