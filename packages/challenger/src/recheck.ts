/**
 * Checks a finished patch afterwards: golden outputs of every module of a repository are recorded on
 * the old JDK at the base tree and compared on the new JDK at the head tree. It reuses the capture
 * and compare functions of the night (`recordGolden`, `compareGolden`) and the class path reader of
 * a parent's children; it writes only into the work copies below SUNSET_HOME and keeps no state.
 */
import { compareCodeUnits, type JsonObject, redact } from "@sunset-shift/core";
import { DEFAULT_SEED } from "./behaviour.js";
import { childCopy, countClasses } from "./children.js";
import { compareGolden, recordGolden } from "./golden.js";
import { type HarnessRunner, type JvmSide, jvmHarness } from "./jvm.js";
import type { MavenRunner } from "./maven.js";
import { type Reactor, readReactor } from "./reactor.js";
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
 * The modules in both trees (to compare) and the lines of the others: a module only in the old tree
 * is `error`, one only in the new tree `not_run`, and each reactor problem is an `error` line.
 */
function planModules(
  oldReactor: Reactor,
  newReactor: Reactor,
): { both: string[]; lines: RecheckLine[] } {
  const oldPaths = new Set(oldReactor.modules.map((m) => m.path));
  const newPaths = new Set(newReactor.modules.map((m) => m.path));
  const both = ["."];
  const lines: RecheckLine[] = [];
  for (const path of [...new Set([...oldPaths, ...newPaths])].sort(compareCodeUnits)) {
    if (path === ".") continue;
    if (oldPaths.has(path) && newPaths.has(path)) both.push(path);
    else if (oldPaths.has(path))
      lines.push({ path, status: "error", detail: "the module is gone in the new version" });
    else lines.push({ path, status: "not_run", detail: "the module is new" });
  }
  for (const [tree, reactor] of [
    ["old", oldReactor],
    ["new", newReactor],
  ] as const)
    for (const p of reactor.problems)
      lines.push({
        path: p.file,
        status: "error",
        detail: redact(
          `reactor problem in the ${tree} tree: ${p.message}${p.detail === undefined ? "" : ` (${p.detail})`}`,
        ),
      });
  return { both, lines };
}

/**
 * Golden of every module of both reactors, old JDK at `base`, new JDK at `head`. Never throws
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
  const plan = planModules(await readReactor(base), await readReactor(head));
  const paths = plan.both;
  emit("recheck_started", { modules: paths.length + plan.lines.length });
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
  const lines: RecheckLine[] = [...plan.lines];
  for (const line of plan.lines)
    emit("recheck_module", { path: line.path, status: line.status, detail: line.detail });
  // Each side was built once, as a whole tree: a module's copy is read from it, nothing runs again.
  const at = (root: WorkCopy, path: string): Promise<WorkCopy> =>
    path === "." ? Promise.resolve(root) : childCopy(root, path);
  const side = (javaHome: string, copy: WorkCopy): JvmSide => ({
    javaHome,
    classpath: [copy.classesDir, ...copy.dependencies],
  });
  for (const path of paths) {
    try {
      const before = await at(oldRoot, path);
      if ((await countClasses(before.classesDir)) === 0) {
        lines.push({ path, status: "not_run", detail: "the module has no classes" });
        continue;
      }
      const after = await at(newRoot, path);
      const oldSide = side(options.oldJavaHome, before);
      const golden = await recordGolden(harness, oldSide, before.classesDir, seed);
      const result = await compareGolden(harness, side(options.newJavaHome, after), golden, {
        emit,
        old: oldSide,
        control: { javaHome: options.newJavaHome, classpath: oldSide.classpath },
      });
      const status =
        result.refusals.length > 0
          ? "different"
          : result.check.status === "not_run"
            ? "not_run"
            : "same";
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
  return lines.sort((a, b) => compareCodeUnits(a.path, b.path));
}
