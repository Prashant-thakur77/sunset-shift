/**
 * Checks a finished patch afterwards: golden outputs of every module of a repository are recorded on
 * the old JDK at the base tree and compared on the new JDK at the head tree. It reuses the capture
 * and compare functions of the night (`recordGolden`, `compareGolden`) and the class path reader of
 * a parent's children; it writes only into the work copies below SUNSET_HOME and keeps no state.
 */
import { compareCodeUnits, type JsonObject, redact } from "@sunset-shift/core";
import { DEFAULT_SEED } from "./behaviour.js";
import { childCopy } from "./children.js";
import { compareGolden, readModuleClasses, recordGolden } from "./golden.js";
import { type HarnessRunner, type JvmSide, jvmHarness } from "./jvm.js";
import type { MavenRunner } from "./maven.js";
import { readReactor } from "./reactor.js";
import { prepareWorkCopy, type WorkCopy } from "./workcopy.js";

export interface RecheckOptions {
  oldJavaHome: string;
  newJavaHome: string;
  harness?: HarnessRunner;
  runner?: MavenRunner;
  localRepo?: string;
  offline?: boolean;
  seed?: number;
  emit: (kind: string, data: JsonObject) => void;
}

export interface RecheckLine {
  /** Module path relative to the repository root; `.` for the root. */
  path: string;
  /** `same`, `different`, `not_run` (nothing to compare) or `error` (the check itself failed). */
  status: "same" | "different" | "not_run" | "error";
  detail: string;
}

const text = (error: unknown): string =>
  redact(error instanceof Error ? error.message : String(error));

/** The exit code of a recheck: 1 on a difference or an error, else 0. */
export const recheckExit = (lines: readonly RecheckLine[]): number =>
  lines.some((l) => l.status === "different" || l.status === "error") ? 1 : 0;

/** One line per module: `<path>: <status>: <detail>`. */
export const recheckText = (line: RecheckLine): string =>
  `${line.path}: ${line.status === "not_run" ? "not run" : line.status}: ${line.detail}`;

/**
 * Golden of every module of `head`'s reactor, old JDK at `base`, new JDK at `head`. Never throws
 * for a module: its line says `error`. A build that fails is thrown.
 */
export async function recheckTrees(
  base: string,
  head: string,
  options: RecheckOptions,
): Promise<RecheckLine[]> {
  const { emit } = options;
  const seed = options.seed ?? DEFAULT_SEED;
  const mavenOptions = {
    ...(options.localRepo === undefined ? {} : { localRepo: options.localRepo }),
    ...(options.offline === undefined ? {} : { offline: options.offline }),
    ...(options.runner === undefined ? {} : { runner: options.runner }),
  };
  const harness = options.harness ?? jvmHarness(options.oldJavaHome);
  const paths = [...new Set([".", ...(await readReactor(head)).modules.map((m) => m.path)])].sort(
    compareCodeUnits,
  );
  emit("recheck_started", { modules: paths.length });
  const oldRoot = await prepareWorkCopy(base, "recheck-old", {
    javaHome: options.oldJavaHome,
    emit,
    ...mavenOptions,
  });
  const newRoot = await prepareWorkCopy(head, "recheck-new", {
    javaHome: options.newJavaHome,
    emit,
    ...mavenOptions,
  });
  const lines: RecheckLine[] = [];
  const at = (root: WorkCopy, path: string, index: number, javaHome: string): Promise<WorkCopy> =>
    path === "."
      ? Promise.resolve(root)
      : childCopy(root, path, index, { javaHome, ...mavenOptions });
  const side = (javaHome: string, copy: WorkCopy): JvmSide => ({
    javaHome,
    classpath: [copy.classesDir, ...copy.dependencies],
  });
  for (const [index, path] of paths.entries()) {
    try {
      const before = await at(oldRoot, path, index, options.oldJavaHome);
      if ((await readModuleClasses(before.classesDir).catch(() => [])).length === 0) {
        lines.push({ path, status: "not_run", detail: "the module has no classes" });
        continue;
      }
      const after = await at(newRoot, path, index, options.newJavaHome);
      const oldSide = side(options.oldJavaHome, before);
      const golden = await recordGolden(harness, oldSide, before.classesDir, seed);
      const result = await compareGolden(harness, side(options.newJavaHome, after), golden, {
        emit,
        old: oldSide,
        control: { javaHome: options.newJavaHome, classpath: oldSide.classpath },
      });
      const status =
        result.refusals.length > 0 ? "different" : golden.calls.length === 0 ? "not_run" : "same";
      const first = result.refusals[0]?.evidence;
      lines.push({
        path,
        status,
        detail: first === undefined ? result.check.detail : `${first}; ${result.check.detail}`,
      });
    } catch (error) {
      lines.push({ path, status: "error", detail: text(error) });
    }
    emit("recheck_module", { path, status: lines.at(-1)?.status ?? "error" });
  }
  return lines;
}
