/**
 * Differential fuzzing of changed public methods: the old build on the old JDK and the new build on
 * the new JDK, each in its own JVM, get the same seeded inputs, boundary values and any inputs a
 * model proposes. Only the two builds decide; a proposal is an input, never a result. A difference
 * is shrunk and reported as `fuzz_counterexample` with the input and both outputs.
 */
import { type Check, compareCodeUnits, type Refusal } from "@sunset-shift/core";
import type { GoldenBaseline } from "./golden.js";
import { networkNote } from "./golden.js";
import {
  type Call,
  type EntryPoint,
  type HarnessRunner,
  type JvmSide,
  outcomeText,
} from "./jvm.js";
import { fits, generateInputs, methodSeed, shrinkInput, type Value } from "./values.js";

/** Random inputs per method; far more than the golden run, so rarer branches are reached. */
export const FUZZ_RANDOM_INPUTS = 300;
/** Shrinking stops after this many steps, each one a run of both builds. */
export const MAX_SHRINK_STEPS = 30;
/** Inputs a model may add per method. */
export const MAX_PROPOSED = 50;

export type ProposeInputs = (method: EntryPoint) => Promise<Value[][]>;

export interface FuzzOptions {
  old: JvmSide;
  now: JvmSide;
  baseline: GoldenBaseline;
  /** Top-level class names whose source changed. */
  changedClasses: ReadonlySet<string>;
  /** Methods the golden check already refused; not fuzzed again. */
  alreadyChanged?: ReadonlySet<string>;
  proposeInputs?: ProposeInputs;
}

const topLevel = (id: string): string => {
  const cls = id.slice(0, id.indexOf("#"));
  const nested = cls.indexOf("$");
  return nested < 0 ? cls : cls.slice(0, nested);
};

/** Entry points of changed classes that are stable, not skipped and not already refused. */
export function fuzzTargets(options: FuzzOptions): EntryPoint[] {
  const unstable = new Set(options.baseline.unstableEntryPoints);
  return options.baseline.entryPoints.filter(
    (e) =>
      options.changedClasses.has(topLevel(e.id)) &&
      !unstable.has(e.id) &&
      !options.alreadyChanged?.has(e.id),
  );
}

async function both(runner: HarnessRunner, options: FuzzOptions, calls: Call[]) {
  const [a, b] = await Promise.all([
    runner.call(options.old, calls),
    runner.call(options.now, calls),
  ]);
  const old = new Map(a.rows.map((o) => [o.k, outcomeText(o)]));
  const now = new Map(b.rows.map((o) => [o.k, outcomeText(o)]));
  const differing = calls
    .filter((c) => (old.get(c.key) ?? "no result") !== (now.get(c.key) ?? "no result"))
    .map((c) => ({
      call: c,
      old: old.get(c.key) ?? "no result",
      now: now.get(c.key) ?? "no result",
    }));
  return { differing, isolated: a.isolated && b.isolated };
}

export async function fuzz(
  runner: HarnessRunner,
  options: FuzzOptions,
): Promise<{ check: Check; refusals: Refusal[] }> {
  const targets = fuzzTargets(options);
  if (targets.length === 0)
    return {
      check: { name: "fuzz", status: "passed", detail: "no changed public entry point to fuzz" },
      refusals: [],
    };
  const calls: Call[] = [];
  let proposed = 0;
  const seed = (options.baseline.seed + 1) >>> 0;
  for (const t of targets) {
    const inputs = generateInputs(t.params, methodSeed(seed, t.id), FUZZ_RANDOM_INPUTS);
    const extra = options.proposeInputs ? await options.proposeInputs(t).catch(() => []) : [];
    const accepted = extra
      .slice(0, MAX_PROPOSED)
      .filter(
        (i) => i.length === t.params.length && t.params.every((p, n) => fits(p, i[n] ?? null)),
      );
    proposed += accepted.length;
    [...inputs, ...accepted].forEach((args, n) => {
      calls.push({ key: `${t.id}|${n}`, id: t.id, args });
    });
  }
  const first = await both(runner, options, calls);
  let isolated = first.isolated;
  const seen = new Set<string>();
  const refusals: Refusal[] = [];
  for (const d of first.differing) {
    if (seen.has(d.call.id)) continue;
    seen.add(d.call.id);
    const params = targets.find((t) => t.id === d.call.id)?.params ?? [];
    let best = d;
    for (let step = 0; step < MAX_SHRINK_STEPS; step++) {
      const candidates = shrinkInput(params, best.call.args).map((args, n) => ({
        key: `${best.call.id}|shrink-${step}-${n}`,
        id: best.call.id,
        args,
      }));
      if (candidates.length === 0) break;
      const next = await both(runner, options, candidates);
      isolated &&= next.isolated;
      const smaller = next.differing[0];
      if (smaller === undefined) break;
      best = smaller;
    }
    refusals.push({
      reason: "fuzz_counterexample",
      evidence: `${best.call.id} with ${JSON.stringify(best.call.args)}: old build ${best.old}, new build ${best.now}`,
    });
  }
  refusals.sort((a, b) => compareCodeUnits(a.evidence, b.evidence));
  return {
    check: {
      name: "fuzz",
      status: refusals.length === 0 ? "passed" : "failed",
      detail: `${calls.length} inputs (${proposed} proposed) on ${targets.length} changed entry points, seed ${seed}${networkNote(isolated)}`,
    },
    refusals,
  };
}
