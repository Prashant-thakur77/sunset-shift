/**
 * Arm A, codemod only: the crew's Codemod agent with the `java17` pack on the checkout, and nothing
 * else: no model, no Migrator, no gates. The Challenger step the agent ends with is replaced by a
 * verdict that passes, because the benchmark's scorer, not the crew, decides. Cost 0.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Manifest } from "@sunset-shift/challenger";
import type { CrewEvent, Verdict } from "@sunset-shift/core";
import { type CodemodContext, codemod, loadPack } from "@sunset-shift/crew";
import {
  type ArmArgs,
  type ArmResult,
  armEmitter,
  armMain,
  diffFromBase,
  emptyResult,
  guardedArm,
  writeOutputs,
} from "./lib.js";

export const PACK_NAME = "java17";
const NO_GATES: Verdict = {
  ok: true,
  checks: [{ name: "eval", status: "not_run", detail: "arm A runs no gate" }],
};

/** What the Challenger's manifest is for is not used by arm A; an empty one satisfies the type. */
export const EMPTY_MANIFEST: Manifest = {
  formatVersion: 1,
  inventory: { files: [], methods: [], errors: [] },
  settings: { flags: [], lists: {}, modules: [], files: {} },
  results: {},
  totals: { executed: 0, passed: 0, failed: 0, skipped: 0 },
  failingBefore: [],
  classVersion: { observed: [], target: 61, sourceClasses: [] },
};

/** Stands in for Maven in the dry run: a codemod step raises the compiler level in the POM. */
export const fakeMaven: NonNullable<CodemodContext["runner"]> = async (options) => {
  const pom = join(options.cwd, "pom.xml");
  if (options.args.some((a) => a.includes("rewrite"))) {
    const text = readFileSync(pom, "utf8");
    writeFileSync(pom, text.replaceAll(">1.8<", ">17<").replaceAll(">8<", ">17<"));
  }
  return {
    exitCode: 0,
    timedOut: false,
    durationMs: 1,
    reportFiles: [],
    results: {},
    outputTail: "fake maven",
  };
};

export interface CodemodArmDeps {
  runner?: CodemodContext["runner"];
  env?: Record<string, string | undefined>;
}

export async function runCodemodArm(args: ArmArgs, deps: CodemodArmDeps = {}): Promise<ArmResult> {
  const emit = armEmitter(args, "codemod");
  const started = Date.now();
  return guardedArm(args, emit, async () => {
    emit("arm_started", { arm: "A", pack: PACK_NAME });
    const env = {
      ...process.env,
      ...(args.fake ? { JAVA8_HOME: "/fake/jdk8", JAVA17_HOME: "/fake/jdk17" } : {}),
      ...deps.env,
    };
    const runner = deps.runner ?? (args.fake ? fakeMaven : undefined);
    const events: CrewEvent[] = [];
    const result = await codemod(
      {
        repo: args.repo,
        module: ".",
        modulePath: ".",
        dir: args.checkout,
        baseCommit: args.baseCommit,
        pack: await loadPack(PACK_NAME),
        manifest: EMPTY_MANIFEST,
      },
      {
        epoch: args.runDate,
        emit: (event) => {
          events.push(event);
          emit(`codemod.${event.kind}`, event.data ?? {});
        },
        env,
        challenge: async () => NO_GATES,
        timeoutMs: Math.max(1, args.timeLimitMin) * 60_000,
        maxEnvironmentRetries: 0,
        ...(runner === undefined ? {} : { runner }),
      },
    );
    const diff = await diffFromBase(args.checkout, args.baseCommit);
    const out: ArmResult = {
      ...emptyResult(args.cellDir),
      minutes: (Date.now() - started) / 60_000,
      notes: `codemod ${result.state}: ${result.reason}`,
    };
    // A retry, or a park for the environment, is the machine failing, not the migration.
    if (result.state === "retry" || result.reason.startsWith("environment:")) {
      out.infra_failure = `codemod: ${result.reason}`;
    }
    writeOutputs(args.cellDir, diff, out);
    emit("arm_finished", {
      arm: "A",
      state: result.state,
      changedFiles: result.changedFiles.length,
    });
    return out;
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await armMain(process.argv.slice(2), (args) => runCodemodArm(args));
}
