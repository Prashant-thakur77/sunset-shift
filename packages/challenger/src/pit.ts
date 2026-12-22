/**
 * PIT mutation score per module, before and after, with the same mutators and target classes.
 * PIT 1.17.4 is the last release that runs on Java 8, so both sides use it. Releases before 1.18.1
 * break on paths with spaces, so PIT runs in a work copy below `SUNSET_HOME/pit/`; when
 * `SUNSET_HOME` itself has a space the check is `not_run`. It is never shown as passed then.
 */
import { execFile } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { basename, delimiter, join } from "node:path";
import { promisify } from "node:util";
import { type Check, compareCodeUnits, type Refusal, redact, sunsetHome } from "@sunset-shift/core";
import type { EventSink } from "./behaviour.js";
import { JVM_FLAGS } from "./jvm.js";
import { type MavenRunner, runMaven } from "./maven.js";
import { environmentCause, errorEnvironmentCause, withRunDir } from "./run-dir.js";
import { asArray, attr, parseXml, type XmlValue } from "./surefire.js";
import { DEPENDENCY_PLUGIN, type WorkCopy } from "./workcopy.js";

const run = promisify(execFile);

export const PIT_VERSION = "1.17.4";
export const PIT_JUNIT5_PLUGIN_VERSION = "1.2.3";
export const COMMONS_TEXT_VERSION = "1.12.0";
export const COMMONS_LANG3_VERSION = "3.14.0";
/** Jars before the plugin that stay off the module's PIT class path: PIT jars and libraries. */
const PIT_OWN_JARS = 5;
export const PIT_MUTATORS = "DEFAULTS";
/**
 * Old and new compilers emit slightly different byte code (string concatenation, switch, lambdas),
 * so the same source gives slightly different mutant sets. A drop of up to 2 percentage points is
 * that noise; anything larger is a weaker test suite.
 */
export const SCORE_TOLERANCE_POINTS = 2;
/** A PIT run of one module; 30 minutes is far above a leaf module's run. */
const PIT_TIMEOUT_MS = 30 * 60_000;
/** PIT logs progress per mutant; 16 MiB keeps the tail of a large module's log. */
const PIT_MAX_BUFFER = 16 * 1024 * 1024;

export type MutationCounts = Record<string, Record<string, { killed: number; total: number }>>;

export type PitBaseline =
  | {
      status: "ran";
      targetClasses: string[];
      mutators: string;
      counts: MutationCounts;
      /**
       * Mutants PIT reported without a result (see {@link LOST}). Absent in baselines stored before
       * it was counted: unknown, not 0.
       */
      lost?: number;
    }
  | { status: "not_run"; reason: string; cause?: "environment" };

const KILLED = new Set(["KILLED", "TIMED_OUT", "MEMORY_ERROR"]);
const COUNTED = new Set([...KILLED, "SURVIVED", "NO_COVERAGE"]);
/**
 * PIT 1.17.4 `DetectionStatus` values of a mutant that has no result: its minion failed, or never
 * got to it. That is the machine (a loaded host, a killed minion), not the test suite. NON_VIABLE
 * is a mutant that cannot be loaded and is left out as before.
 */
export const LOST: ReadonlySet<string> = new Set(["RUN_ERROR", "NOT_STARTED", "STARTED"]);

const text = (node: XmlValue | undefined, name: string): string => {
  if (node === undefined || typeof node === "string" || Array.isArray(node)) return "";
  const v = node[name];
  return typeof v === "string" ? v : "";
};

/** Killed and total per mutated class and mutator. TIMED_OUT counts as killed, NO_COVERAGE not. */
export function parseMutations(xml: string): MutationCounts {
  return parseMutationReport(xml).counts;
}

/** {@link parseMutations} and the number of mutants without a result ({@link LOST}). */
export function parseMutationReport(xml: string): { counts: MutationCounts; lost: number } {
  const root = parseXml(xml).mutations;
  const counts: MutationCounts = {};
  let lost = 0;
  const list =
    root === undefined || typeof root === "string" || Array.isArray(root)
      ? []
      : asArray(root.mutation);
  for (const m of list) {
    const status = attr(m, "status") ?? "";
    if (LOST.has(status)) lost++;
    if (!COUNTED.has(status)) continue;
    const cls = text(m, "mutatedClass");
    const mutator = text(m, "mutator");
    const byMutator = counts[cls] ?? {};
    counts[cls] = byMutator;
    const entry = byMutator[mutator] ?? { killed: 0, total: 0 };
    byMutator[mutator] = entry;
    entry.total++;
    if (KILLED.has(status)) entry.killed++;
  }
  return { counts, lost };
}

const topLevel = (cls: string): string => cls.split("$")[0] ?? cls;

/** Killed and total over classes of `targets` and the given mutators. */
export function score(
  counts: MutationCounts,
  targets: readonly string[],
  mutators: ReadonlySet<string>,
): { killed: number; total: number } {
  const wanted = new Set(targets);
  let killed = 0;
  let total = 0;
  for (const [cls, byMutator] of Object.entries(counts)) {
    if (!wanted.has(topLevel(cls))) continue;
    for (const [mutator, c] of Object.entries(byMutator)) {
      if (!mutators.has(mutator)) continue;
      killed += c.killed;
      total += c.total;
    }
  }
  return { killed, total };
}

const percent = (s: { killed: number; total: number }): number =>
  s.total === 0 ? 100 : (100 * s.killed) / s.total;

type Ran = Extract<PitBaseline, { status: "ran" }>;

/** Killed, total and lost of `run` over the target classes and mutators of `before`. */
export function pitSummary(
  before: Ran,
  run: Ran,
): { killed: number; total: number; lost: number | null } {
  const mutators = new Set(Object.values(before.counts).flatMap((m) => Object.keys(m)));
  return { ...score(run.counts, before.targetClasses, mutators), lost: run.lost ?? null };
}

const lostText = (lost: number): string =>
  `${lost} ${lost === 1 ? "mutant" : "mutants"} without a result (run error, not started or still running)`;

/**
 * Whether a score drop of `after` may be results the machine lost rather than a weaker suite: PIT
 * reported mutants without a result, or the total fell by at least as many mutants as the kills
 * fell. The old and new compilers give slightly different mutant sets, so the fall of the total is
 * allowed the same noise as the score ({@link SCORE_TOLERANCE_POINTS} of the old total). A real
 * drop has fewer kills of about the same total and is not measured again.
 */
export function lostSuspected(
  before: PitBaseline | undefined,
  after: PitBaseline,
  tolerancePoints: number = SCORE_TOLERANCE_POINTS,
): boolean {
  if (before?.status !== "ran" || after.status !== "ran") return false;
  const mutators = new Set(Object.values(before.counts).flatMap((m) => Object.keys(m)));
  const was = score(before.counts, before.targetClasses, mutators);
  const now = score(after.counts, before.targetClasses, mutators);
  if (!(percent(now) + tolerancePoints < percent(was))) return false;
  if ((after.lost ?? 0) > 0) return true;
  const noise = Math.ceil((tolerancePoints * was.total) / 100);
  return was.total > now.total && was.total - now.total + noise >= was.killed - now.killed;
}

export function comparePit(
  before: PitBaseline | undefined,
  after: PitBaseline,
  tolerancePoints: number = SCORE_TOLERANCE_POINTS,
): { check: Check; refusals: Refusal[] } {
  if (before === undefined || before.status === "not_run")
    return {
      check: {
        name: "pit",
        status: "not_run",
        detail: `no PIT score of the old build: ${before?.reason ?? "not recorded"}`,
        ...(before?.cause === undefined ? {} : { cause: before.cause }),
      },
      refusals: [],
    };
  if (after.status === "not_run")
    return {
      check: {
        name: "pit",
        status: "not_run",
        detail: after.reason,
        ...(after.cause === undefined ? {} : { cause: after.cause }),
      },
      refusals: [],
    };
  const mutators = new Set(Object.values(before.counts).flatMap((m) => Object.keys(m)));
  const was = score(before.counts, before.targetClasses, mutators);
  const now = score(after.counts, before.targetClasses, mutators);
  const lostNote = [
    ...(after.lost ? [`${lostText(after.lost)} in this run`] : []),
    ...(before.lost ? [`${lostText(before.lost)} in the old build's run`] : []),
  ];
  const raw = `killed ${now.killed} of ${now.total} (${percent(now).toFixed(1)}%), was ${was.killed} of ${was.total} (${percent(was).toFixed(1)}%), mutators ${before.mutators}, classes ${before.targetClasses.join(", ")}${lostNote.length === 0 ? "" : `; ${lostNote.join("; ")}`}`;
  if (!(percent(now) + tolerancePoints < percent(was)))
    return { check: { name: "pit", status: "passed", detail: raw }, refusals: [] };
  // Decided by the bound: every result the new run lost counts as killed (the best the new suite
  // can score), every result the old run lost counts as survived (the worst the old suite can
  // score), so lost results never make the old score look higher than it was. Lost results are
  // counted for the whole run, so the bound is in total, as the score is compared.
  const newLost = after.lost ?? 0;
  const oldLost = before.lost ?? 0;
  const best = { killed: now.killed + newLost, total: now.total + newLost };
  const worst = { killed: was.killed, total: was.total + oldLost };
  if (percent(best) + tolerancePoints < percent(worst)) {
    const bound =
      newLost + oldLost === 0
        ? raw
        : `${raw}; still dropped with ${newLost} lost ${newLost === 1 ? "result" : "results"} of this run counted as killed and ${oldLost} of the old build's run as survived: at most ${best.killed} of ${best.total} (${percent(best).toFixed(1)}%), at least ${worst.killed} of ${worst.total} (${percent(worst).toFixed(1)}%)`;
    return {
      check: { name: "pit", status: "failed", detail: bound },
      refusals: [{ reason: "mutation_score_dropped", evidence: bound }],
    };
  }
  const lostBy = [
    ...(newLost > 0 ? [`${newLost} in this run`] : []),
    ...(oldLost > 0 ? [`${oldLost} in the old build's run`] : []),
  ].join(" and ");
  return {
    check: {
      name: "pit",
      status: "not_run",
      cause: "environment",
      detail: `the machine lost ${newLost + oldLost} mutation ${newLost + oldLost === 1 ? "result" : "results"} (${lostBy}), which may explain the drop, so the score is not measured: ${raw}`,
    },
    refusals: [],
  };
}

/** A JAR of a Maven repository by its coordinates. */
export interface JarArtifact {
  group: string;
  artifact: string;
  version: string;
}

/** `group:artifact:version`, the form `dependency:get` takes. */
export const coordinates = (a: JarArtifact): string => `${a.group}:${a.artifact}:${a.version}`;

const jarPath = (repo: string, a: JarArtifact): string =>
  join(repo, ...a.group.split("."), a.artifact, a.version, `${a.artifact}-${a.version}.jar`);

/** The JARs PIT needs from the local repository, given the module's test class path. */
export function pitJars(repo: string, dependencies: readonly string[]): string[] {
  return pitArtifacts(dependencies).map((a) => jarPath(repo, a));
}

/** The artifacts of {@link pitJars}, in the same order. */
export function pitArtifacts(dependencies: readonly string[]): JarArtifact[] {
  const jar = (group: string, artifact: string, version: string): JarArtifact => ({
    group,
    artifact,
    version,
  });
  const jars = ["pitest", "pitest-entry", "pitest-command-line"].map((a) =>
    jar("org.pitest", a, PIT_VERSION),
  );
  // PIT's own dependencies (pitest-entry needs commons-text, which needs commons-lang3), in the
  // versions their POMs name; they come after the three PIT jars and before the plugin.
  jars.push(
    jar("org.apache.commons", "commons-text", COMMONS_TEXT_VERSION),
    jar("org.apache.commons", "commons-lang3", COMMONS_LANG3_VERSION),
  );
  const names = dependencies.map((d) => basename(d));
  const engine = names.find((n) => n.startsWith("junit-platform-engine-"));
  // A module with JUnit 4 alone has no JUnit Platform: PIT's own JUnit 4 support runs it, and the
  // JUnit 5 plugin, which needs the Platform, would stop the coverage run. With the Platform (JUnit
  // 5, and JUnit 4 through the Vintage engine) the plugin runs every test.
  if (engine === undefined) return jars;
  jars.push(jar("org.pitest", "pitest-junit5-plugin", PIT_JUNIT5_PLUGIN_VERSION));
  if (!names.some((n) => n.startsWith("junit-platform-launcher-"))) {
    const version = engine.slice("junit-platform-engine-".length, -".jar".length);
    if (version) jars.push(jar("org.junit.platform", "junit-platform-launcher", version));
  }
  return jars;
}

/** Top-level classes of the module's main output, the PIT target classes. */
export async function topLevelClasses(classesDir: string): Promise<string[]> {
  const out = new Set<string>();
  const visit = async (dir: string, prefix: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) await visit(join(dir, e.name), `${prefix}${e.name}.`);
      else if (
        e.name.endsWith(".class") &&
        e.name !== "module-info.class" &&
        e.name !== "package-info.class"
      )
        out.add(prefix + topLevel(e.name.slice(0, -".class".length)));
    }
  };
  await visit(classesDir, "");
  return [...out].sort(compareCodeUnits);
}

export interface PitOptions {
  javaHome: string;
  localRepo: string;
  /** Default: the top-level classes of the work copy. */
  targetClasses?: readonly string[];
  /** False when the module's tests did not all pass on this JDK. */
  suiteGreen: boolean;
  home?: string;
  /** Fetches a missing JAR; default {@link mavenJarFetcher} with the options below. */
  fetch?: JarFetcher;
  runner?: MavenRunner;
  offline?: boolean;
  emit?: EventSink;
  /** Waits until no other PIT run of this process is running and keeps others out meanwhile. */
  alone?: boolean;
}

/** PIT runs of this process in flight, and the run that holds the machine alone, if any. */
let sharedRuns = 0;
const idleWaiters: (() => void)[] = [];
let exclusiveRun: Promise<void> | undefined;

/**
 * Runs `body` beside other PIT runs, or, with `alone`, once every other run has finished and
 * with every new run waiting for it. A measurement repeated because results were lost runs alone
 * so that a loaded machine does not lose them again.
 */
export async function pitSlot<T>(alone: boolean, body: () => Promise<T>): Promise<T> {
  while (exclusiveRun !== undefined) await exclusiveRun;
  if (!alone) {
    sharedRuns++;
    try {
      return await body();
    } finally {
      sharedRuns--;
      if (sharedRuns === 0) for (const wake of idleWaiters.splice(0)) wake();
    }
  }
  let release: () => void = () => undefined;
  exclusiveRun = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    if (sharedRuns > 0) await new Promise<void>((resolve) => idleWaiters.push(resolve));
    return await body();
  } finally {
    exclusiveRun = undefined;
    release();
  }
}

/** Fetches one artifact into the local repository. Resolves with the outcome, never rejects. */
export type JarFetcher = (artifact: JarArtifact) => Promise<{ ok: boolean; detail: string }>;

/**
 * `dependency:get` of one artifact cannot take longer than this: one JAR from Maven Central takes
 * seconds, a slow mirror a minute or two.
 */
export const FETCH_TIMEOUT_MS = 5 * 60_000;

/**
 * The pinned dependency plugin's `get`, with the same Maven, settings, local repository and
 * environment as every other Maven call of this package (`runMaven`: argument array, allow-listed
 * environment, time limit). It runs in an empty run directory, because `runMaven` clears `target`
 * directories below its working directory and the work copy must keep its own.
 */
export function mavenJarFetcher(options: {
  javaHome: string;
  localRepo: string;
  offline?: boolean;
  runner?: MavenRunner;
}): JarFetcher {
  return async (artifact) => {
    try {
      const result = await withRunDir("pit-runs", (cwd) =>
        (options.runner ?? runMaven)({
          cwd,
          args: [
            `${DEPENDENCY_PLUGIN}:get`,
            `-Dartifact=${coordinates(artifact)}`,
            "-Dtransitive=false",
          ],
          javaHome: options.javaHome,
          timeoutMs: FETCH_TIMEOUT_MS,
          localRepo: options.localRepo,
          ...(options.offline === undefined ? {} : { offline: options.offline }),
        }),
      );
      if (result.timedOut) return { ok: false, detail: `Maven ran past ${FETCH_TIMEOUT_MS} ms` };
      if (result.exitCode !== 0)
        return {
          ok: false,
          detail: `Maven exited ${result.exitCode}: ${redact(result.outputTail.slice(-400))}`,
        };
      return { ok: true, detail: "fetched" };
    } catch (error) {
      return { ok: false, detail: redact(error instanceof Error ? error.message : String(error)) };
    }
  };
}

/**
 * Fetches in flight in this process, by local repository and coordinates. Two checks that miss the
 * same JAR at the same moment share one fetch instead of writing the same file twice. Across
 * processes Maven's resolver writes to a temporary file and renames it, so a reader never sees a
 * half-written JAR; each side looks for the file again afterwards, whoever fetched it.
 */
const inFlight = new Map<string, Promise<{ ok: boolean; detail: string }>>();

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** Fetches `artifact` once when `path` is missing, then looks again. True when it is there. */
async function ensureJar(
  path: string,
  artifact: JarArtifact,
  localRepo: string,
  fetch: JarFetcher,
  emit: EventSink,
): Promise<boolean> {
  if (await exists(path)) return true;
  const id = `${localRepo}\u0000${coordinates(artifact)}`;
  let pending = inFlight.get(id);
  if (pending === undefined) {
    pending = fetch(artifact).catch((error: unknown) => ({
      ok: false,
      detail: redact(error instanceof Error ? error.message : String(error)),
    }));
    inFlight.set(id, pending);
    void pending.finally(() => inFlight.delete(id));
  }
  const outcome = await pending;
  const found = await exists(path);
  if (found) emit("pit_jar_fetched", { artifact: coordinates(artifact) });
  else
    emit("pit_jar_fetch_failed", {
      artifact: coordinates(artifact),
      reason: outcome.ok ? "Maven reported success but the JAR is still missing" : outcome.detail,
    });
  return found;
}

/** Runs PIT in the work copy. Every reason it cannot run becomes a `not_run` baseline. */
export async function runPit(copy: WorkCopy, options: PitOptions): Promise<PitBaseline> {
  const home = options.home ?? sunsetHome();
  if (home.includes(" "))
    return {
      status: "not_run",
      reason: "SUNSET_HOME contains a space and PIT 1.17.4 breaks on paths with spaces",
    };
  // PIT splits --jvmArgs at commas, and the minions' java.io.tmpdir is passed there.
  if (home.includes(","))
    return {
      status: "not_run",
      reason: "SUNSET_HOME contains a comma and PIT cannot pass it to its minions",
    };
  if (!options.suiteGreen)
    return {
      status: "not_run",
      reason: "PIT needs a green suite and not every frozen test passes on the old JDK",
    };
  const artifacts = pitArtifacts(copy.dependencies);
  const jars = pitJars(options.localRepo, copy.dependencies);
  const fetch =
    options.fetch ??
    mavenJarFetcher({
      javaHome: options.javaHome,
      localRepo: options.localRepo,
      ...(options.offline === undefined ? {} : { offline: options.offline }),
      ...(options.runner === undefined ? {} : { runner: options.runner }),
    });
  const emit: EventSink = options.emit ?? (() => undefined);
  for (const [i, j] of jars.entries()) {
    const artifact = artifacts[i];
    if (artifact === undefined) continue;
    if (!(await ensureJar(j, artifact, options.localRepo, fetch, emit)))
      return {
        status: "not_run",
        cause: "environment",
        reason: `${basename(j)} is not in the local Maven repository; run scripts/prime-maven.sh`,
      };
  }
  const targetClasses = options.targetClasses ?? (await topLevelClasses(copy.classesDir));
  if (targetClasses.length === 0)
    return { status: "not_run", reason: "the module has no classes to mutate" };
  const classPath = [copy.testClassesDir, copy.classesDir, ...copy.dependencies];
  const reportDir = join(copy.dir, "pit-reports");
  const args = [
    ...JVM_FLAGS,
    "-cp",
    [...jars, ...classPath].join(delimiter),
    "org.pitest.mutationtest.commandline.MutationCoverageReport",
    "--reportDir",
    reportDir,
    "--targetClasses",
    targetClasses.map((c) => `${c}*`).join(","),
    "--sourceDirs",
    join(copy.dir, "src", "main", "java"),
    "--classPath",
    [...classPath, ...jars.slice(PIT_OWN_JARS)].join(","),
    "--mutators",
    PIT_MUTATORS,
    "--outputFormats",
    "XML",
    "--timestampedReports=false",
    "--threads",
    "1",
  ];
  try {
    // PIT's main process and its minions write agent jars to java.io.tmpdir: a directory of this
    // run below SUNSET_HOME, removed afterwards, also after a failure or a timeout.
    await pitSlot(options.alone === true, () =>
      withRunDir("pit-runs", (tmp) =>
        run(
          join(options.javaHome, "bin", "java"),
          [
            `-Djava.io.tmpdir=${tmp}`,
            ...args,
            "--jvmArgs",
            `${JVM_FLAGS.join(",")},-Djava.io.tmpdir=${tmp}`,
          ],
          {
            cwd: copy.dir,
            env: {
              PATH: process.env.PATH ?? "",
              HOME: copy.dir,
              JAVA_HOME: options.javaHome,
              TZ: "UTC",
              LC_ALL: "C.UTF-8",
              TMPDIR: tmp,
            },
            timeout: PIT_TIMEOUT_MS,
            killSignal: "SIGKILL",
            maxBuffer: PIT_MAX_BUFFER,
          },
        ),
      ),
    );
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; killed?: boolean };
    const all = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    const cause = e.killed ? undefined : (errorEnvironmentCause(error) ?? environmentCause(all));
    if (cause !== undefined)
      return {
        status: "not_run",
        cause: "environment",
        reason: `PIT could not run on this machine (${cause}): ${redact(all.slice(-600))}`,
      };
    return {
      status: "not_run",
      reason: e.killed
        ? `PIT ran past ${PIT_TIMEOUT_MS} ms`
        : `PIT failed: ${redact(all.slice(-600))}`,
    };
  }
  const xml = await readFile(join(reportDir, "mutations.xml"), "utf8").catch(() => undefined);
  if (xml === undefined) return { status: "not_run", reason: "PIT wrote no mutations.xml" };
  const report = parseMutationReport(xml);
  return {
    status: "ran",
    targetClasses: [...targetClasses],
    mutators: PIT_MUTATORS,
    counts: report.counts,
    lost: report.lost,
  };
}
