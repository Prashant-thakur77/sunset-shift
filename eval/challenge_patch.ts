/**
 * The crew's full Challenger on a patch of a finished benchmark cell: does the migrated program still
 * behave like the old one, and can it still be packaged? Every module the crew would judge (the
 * Scout's modules that have tests on the base commit, in the crew's order) gets `captureManifest` on
 * the base commit with the old JDK and `challenge` on the patched copy with the new JDK, with the
 * behaviour checks and the package check. No model is called: no `proposeInputs`.
 *
 * Usage: tsx eval/challenge_patch.ts --clone-url U --base-commit S --patch FILE --work DIR --out FILE
 * `--work` must be below SUNSET_HOME/worktrees; it is removed when the script ends, also on failure.
 * Exit code 0: judged (the report may still hold `not_judged` modules), 1: could not judge, 2: usage.
 */
import { cpSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  type CaptureOptions,
  type ChallengeOptions,
  captureManifest,
  challenge,
  type Manifest,
  type PackageBaseline,
} from "@sunset-shift/challenger";
import {
  appendEvent,
  assertWorktreeInHome,
  type CrewEvent,
  type JsonObject,
  redact,
  sunsetPath,
  type Verdict,
} from "@sunset-shift/core";
import { JDK_CLASS_MAJOR, jdkHome, type ScoutModule, scout } from "@sunset-shift/crew";
import { createGitRunner, type GitRunner } from "@sunset-shift/tools";
import { resolveDependencies } from "../packages/crew/src/agents/migrator.js";
import { SNAPSHOT_TIMEOUT_MS } from "../packages/crew/src/wiring.js";
import { packageBaselines } from "../packages/crew/src/wiring-gates.js";
import { armGit, writeAtomic } from "./arms/lib.js";

export type ModuleState = "accepted" | "refused" | "not_judged";

export interface ModuleReport {
  module: string;
  state: ModuleState;
  reason?: string;
  refusals: { reason: string; evidence: string; file?: string }[];
  checks: { name: string; status: string; detail: string }[];
}

export interface ChallengeReport {
  modules: ModuleReport[];
  accepted: number;
  refused: number;
  notJudged: number;
  /** The script itself failed (setup, clone, patch); no module was judged. */
  error?: string;
}

const MAX_TEXT = 300;
/** Clone and apply are git calls on one repository: ten minutes cover a big clone. */
const CLONE_TIMEOUT_MS = 10 * 60_000;
const CLONE_MAX_BUFFER = 16 * 1024 * 1024;

type EnvSource = Readonly<Record<string, string | undefined>>;

/** What the script calls out to; tests replace these with fakes, a real run uses the defaults. */
export interface ChallengeDeps {
  env?: EnvSource;
  git?: GitRunner;
  /** The Scout's module list (its own function, not a second module finder). */
  listModules?: (root: string) => Promise<ScoutModule[]>;
  capture?: (dir: string, options: CaptureOptions) => Promise<Manifest>;
  challenge?: (manifest: Manifest, dir: string, options: ChallengeOptions) => Promise<Verdict>;
  /** Fills the local repository for the offline build of a patched module, as the Migrator does. */
  prepare?: (dir: string, javaHome: string, env: EnvSource) => Promise<unknown>;
  /** The old JDK's packaging of a base commit; default the crew's `packageBaselines`. */
  packageBefore?: (input: {
    module: string;
    /** Folder of the module from the repository root. */
    modulePath: string;
    repoPath: string;
    baseCommit: string;
    runDir: string;
    emit: (kind: string, data?: JsonObject) => void;
  }) => Promise<PackageBaseline>;
  /** Where the events of this run go; default beside `--out`. */
  eventsDir?: string;
}

export interface ChallengeInput {
  cloneUrl: string;
  baseCommit: string;
  patch: string;
  work: string;
  out?: string;
}

function cut(text: string): string {
  return redact(text, process.env).slice(0, MAX_TEXT);
}

function failureText(error: unknown): string {
  return cut(error instanceof Error ? error.message : String(error));
}

/** The module a verdict is about: accepted, refused, or not judged because the machine failed. */
export function reportOf(module: string, verdict: Verdict): ModuleReport {
  const checks = verdict.checks.map((c) => ({
    name: c.name,
    status: c.status,
    detail: cut(c.detail),
  }));
  if (verdict.ok) return { module, state: "accepted", refusals: [], checks };
  const refusals = verdict.refusals.map((r) => ({
    reason: r.reason,
    evidence: cut(r.evidence),
    ...(r.file === undefined ? {} : { file: r.file }),
  }));
  if (refusals.length > 0) return { module, state: "refused", refusals, checks };
  // No refusal and no pass: the machine's fault (`cause: "environment"`), never a refusal.
  const machine = verdict.checks.find((c) => c.cause === "environment");
  const reason = machine === undefined ? "no verdict: no refusal and no pass" : machine.detail;
  return { module, state: "not_judged", reason: cut(reason), refusals, checks };
}

function notJudged(module: string, reason: string): ModuleReport {
  return { module, state: "not_judged", reason: cut(reason), refusals: [], checks: [] };
}

export function summarize(modules: ModuleReport[], error?: string): ChallengeReport {
  const count = (state: ModuleState): number => modules.filter((m) => m.state === state).length;
  return {
    modules,
    accepted: count("accepted"),
    refused: count("refused"),
    notJudged: count("not_judged"),
    ...(error === undefined ? {} : { error }),
  };
}

function errorReport(error: unknown): ChallengeReport {
  return summarize([], failureText(error));
}

/** The default module list: the Scout's, with no SonarQube project, so no key and no network. */
async function scoutModules(root: string): Promise<ScoutModule[]> {
  const report = await scout(
    { name: "challenge-patch", path: root },
    {
      epoch: new Date().toISOString().slice(0, 10),
      emit: () => {
        // The events of the Scout are the Scout's own; this script writes its own below.
      },
    },
  );
  return report.modules;
}

/**
 * The modules to judge, in the crew's order. A root `pom` with at least one module with tests below
 * it (a module that names the root in `dependsOn`, which holds its `<parent>`) is judged once, as the
 * root: its build covers every part, and its own folder needs no tests. Those modules are not judged
 * alone. Any other module with tests is judged alone, as is every module of a one-module project.
 */
export function judgedModules(all: ScoutModule[]): ScoutModule[] {
  const root = all.find((m) => m.path === "." && m.packaging === "pom");
  const parts = (m: ScoutModule): boolean =>
    root !== undefined && m !== root && m.path !== "." && m.dependsOn.includes(root.id);
  const wholeTree = root !== undefined && all.some((m) => parts(m) && m.testMethods > 0);
  return all.filter((m) => {
    if (wholeTree && m === root) return true;
    if (wholeTree && parts(m)) return false;
    return m.testMethods > 0;
  });
}

/** `dependency:go-offline` through the Migrator's own function: online, shared local repository. */
async function resolveOffline(dir: string, javaHome: string, env: EnvSource): Promise<void> {
  await resolveDependencies(
    { dir },
    { javaHome, localRepo: sunsetPath(["m2"], env) },
    () => {},
    env,
  );
}

export async function runChallenge(
  input: ChallengeInput,
  deps: ChallengeDeps = {},
): Promise<ChallengeReport> {
  const env = deps.env ?? process.env;
  const git = deps.git ?? armGit(CLONE_TIMEOUT_MS, CLONE_MAX_BUFFER);
  const before = join(input.work, "before");
  const after = join(input.work, "after");
  const eventsDir = deps.eventsDir ?? join(dirname(input.out ?? input.work), "challenge-events");
  let guarded = false;
  const emit = (kind: string, data?: JsonObject, module?: string): void => {
    const event: CrewEvent = {
      ts: new Date().toISOString(),
      epoch: new Date().toISOString().slice(0, 10),
      agent: "controller",
      kind: `eval.challenge_patch.${kind}`,
      ...(module === undefined ? {} : { module }),
      ...(data === undefined ? {} : { data }),
    };
    try {
      appendEvent(eventsDir, event, env);
    } catch {
      // A full disk must not hide the verdict; the report still says what happened.
    }
  };
  // Every step is inside the try: whatever goes wrong still ends in a report that says what.
  try {
    // The guard needs the folder to exist; whatever an earlier run left in it is removed.
    // A path outside SUNSET_HOME/worktrees is refused before anything is created.
    const allowed = resolve(sunsetPath(["worktrees"], env));
    const inside = relative(allowed, resolve(input.work));
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw new Error("the work folder is not below SUNSET_HOME/worktrees");
    }
    mkdirSync(input.work, { recursive: true });
    assertWorktreeInHome(input.work, env);
    guarded = true;
    rmSync(input.work, { recursive: true, force: true });
    mkdirSync(input.work, { recursive: true });
    emit("started", { baseCommit: input.baseCommit });
    try {
      await git({ args: ["clone", "--quiet", input.cloneUrl, before] });
      await git({ cwd: before, args: ["checkout", "--quiet", "--detach", input.baseCommit] });
      cpSync(before, after, { recursive: true });
    } catch (error) {
      emit("clone_failed", { message: failureText(error) });
      return errorReport(error);
    }
    const patchSize = statSync(input.patch).size;
    try {
      if (patchSize > 0) {
        await git({ cwd: after, args: ["apply", "--whitespace=nowarn", input.patch] });
      }
    } catch (error) {
      emit("patch_not_applied", { message: failureText(error) });
      return errorReport(new Error(`the patch does not apply: ${failureText(error)}`));
    }
    const oldJavaHome = jdkHome(8, env);
    const newJavaHome = jdkHome(17, env);
    const localRepo = sunsetPath(["m2"], env);
    const capture = deps.capture ?? captureManifest;
    const judge = deps.challenge ?? challenge;
    const prepare = deps.prepare ?? resolveOffline;
    const listModules = deps.listModules ?? scoutModules;
    const baseline =
      deps.packageBefore ??
      (() => {
        const measure = packageBaselines({
          runDir: join(input.work, "run"),
          git: createGitRunner({ env, timeoutMs: SNAPSHOT_TIMEOUT_MS }),
          oldJavaHome,
          env,
        });
        return (i: Parameters<NonNullable<ChallengeDeps["packageBefore"]>>[0]) =>
          measure({
            repo: "challenge-patch",
            module: i.module,
            modulePath: i.modulePath,
            repoPath: i.repoPath,
            baseCommit: i.baseCommit,
            emit: i.emit,
          });
      })();
    // The Scout's modules are in the crew's order; those without tests on the base commit are not judged.
    const modules = judgedModules(await listModules(before));
    emit("modules_listed", { modules: modules.length });
    const reports: ModuleReport[] = [];
    for (const m of modules) {
      const sink = (kind: string, data?: JsonObject): void => emit(kind, data, m.id);
      let manifest: Manifest;
      try {
        manifest = await capture(join(before, m.path), {
          javaHome: oldJavaHome,
          targetClassVersion: JDK_CLASS_MAJOR[17],
          emit: sink,
          localRepo,
        });
      } catch (error) {
        emit("baseline_not_captured", { message: failureText(error) }, m.id);
        reports.push(notJudged(m.id, `the baseline cannot be captured: ${failureText(error)}`));
        continue;
      }
      try {
        const dir = join(after, m.path);
        await prepare(dir, newJavaHome, env);
        const verdict = await judge(manifest, dir, {
          javaHome: newJavaHome,
          oldJavaHome,
          env,
          localRepo,
          packageBefore: () =>
            baseline({
              module: m.id,
              modulePath: m.path,
              repoPath: before,
              baseCommit: input.baseCommit,
              runDir: join(input.work, "run"),
              emit: sink,
            }),
          emit: sink,
        });
        const report = reportOf(m.id, verdict);
        emit("module_judged", { state: report.state }, m.id);
        reports.push(report);
      } catch (error) {
        emit("challenge_failed", { message: failureText(error) }, m.id);
        reports.push(notJudged(m.id, `the Challenger failed: ${failureText(error)}`));
      }
    }
    return summarize(reports);
  } catch (error) {
    emit("failed", { message: failureText(error) });
    return errorReport(error);
  } finally {
    // Only a folder the guard accepted is ever removed.
    if (guarded) rmSync(input.work, { recursive: true, force: true });
  }
}

export async function main(argv: readonly string[], deps: ChallengeDeps = {}): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: {
      "clone-url": { type: "string" },
      "base-commit": { type: "string" },
      patch: { type: "string" },
      work: { type: "string" },
      out: { type: "string" },
    },
  });
  const cloneUrl = values["clone-url"];
  const baseCommit = values["base-commit"];
  const patch = values.patch;
  const work = values.work;
  const out = values.out;
  if (
    cloneUrl === undefined ||
    baseCommit === undefined ||
    patch === undefined ||
    work === undefined ||
    out === undefined
  ) {
    process.stderr.write(
      "challenge_patch: --clone-url, --base-commit, --patch, --work and --out are required\n",
    );
    return 2;
  }
  let report: ChallengeReport;
  try {
    report = await runChallenge({ cloneUrl, baseCommit, patch, work, out }, deps);
  } catch (error) {
    report = errorReport(error);
  }
  writeAtomic(out, `${JSON.stringify(report, null, 2)}\n`);
  return report.error === undefined ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    // `parseArgs` in strict mode throws on an unknown option: that is a usage error.
    process.stderr.write(`challenge_patch: ${failureText(error)}\n`);
    process.exitCode = 2;
  }
}
