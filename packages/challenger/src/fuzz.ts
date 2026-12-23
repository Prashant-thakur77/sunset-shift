/**
 * Differential fuzzing of changed public methods: the old build on the old JDK and the new build on
 * the new JDK, each in its own JVM, get the same seeded inputs, boundary values and any inputs a
 * model proposes. Only the two builds decide; a proposal is an input, never a result. A difference
 * is confirmed on both builds, shrunk, confirmed again and reported as `fuzz_counterexample` with
 * the input and both outputs. A call whose old build does not repeat its own outcome, and whose new
 * outcome is of a kind the old build gave, is no counterexample. Only the old build decides that: a
 * method that was stable on the old build and varies on the new one changed.
 */
import { type Check, compareCodeUnits, type Refusal } from "@sunset-shift/core";
import type { AloneBudget, ConfirmEmit, GoldenBaseline } from "./golden.js";
import {
  askAlone,
  type ControlDiff,
  contentNote,
  controlRun,
  type Explained,
  errorText,
  exhaustionNote,
  explainOnContent,
  type Difference as GoldenDifference,
  isExhaustion,
  jdkDetail,
  MAX_ASKED_ALONE,
  networkNote,
  repeatOutcomes,
  SAME_VALUE_NOTE,
} from "./golden.js";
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

/** The reason of a fuzz check with nothing to fuzz; it does not block a merge. */
export const NO_FUZZ_TARGET = "nothing to fuzz";

export type ProposeInputs = (method: EntryPoint) => Promise<Value[][]>;

export interface FuzzOptions {
  old: JvmSide;
  now: JvmSide;
  /** The old class path on the new JDK; tells a change of the JDK from a change of the patch. */
  control?: JvmSide;
  baseline: GoldenBaseline;
  /** Top-level class names whose source changed. */
  changedClasses: ReadonlySet<string>;
  /** Methods the golden check already refused; not fuzzed again. */
  alreadyChanged?: ReadonlySet<string>;
  /** The calls of the module that may still be asked alone; shared with golden. Own 40 when absent. */
  askedAlone?: AloneBudget;
  proposeInputs?: ProposeInputs;
  emit?: ConfirmEmit;
}

interface Difference {
  call: Call;
  old: string;
  now: string;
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

async function both(
  runner: HarnessRunner,
  options: FuzzOptions,
  calls: Call[],
): Promise<{ differing: Difference[]; isolated: boolean; exhausted: number }> {
  const [a, b] = await Promise.all([
    runner.call(options.old, calls),
    runner.call(options.now, calls),
  ]);
  const old = new Map(a.rows.map((o) => [o.k, outcomeText(o)]));
  const now = new Map(b.rows.map((o) => [o.k, outcomeText(o)]));
  // An old answer of running out of memory or stack says what the old JVM had left: not compared.
  const exhausted = calls.filter((c) => isExhaustion(old.get(c.key) ?? "")).length;
  const differing = calls
    .filter((c) => !isExhaustion(old.get(c.key) ?? ""))
    .filter((c) => (old.get(c.key) ?? "no result") !== (now.get(c.key) ?? "no result"))
    .map((c) => ({
      call: c,
      old: old.get(c.key) ?? "no result",
      now: now.get(c.key) ?? "no result",
    }));
  return { differing, isolated: a.isolated && b.isolated, exhausted };
}

/**
 * Keys of the differences that hold: the old build runs them again and repeats its own outcome, or
 * the new build's outcome is of a kind the old build never gave. The new build is not run again: a
 * stable method that became random is a change. A timeout, crash or refusal is no evidence against
 * a difference. When the runs fail, every difference holds.
 */
async function confirm(
  runner: HarnessRunner,
  options: FuzzOptions,
  ds: readonly Difference[],
): Promise<{ holding: Set<string>; isolated: boolean }> {
  if (ds.length === 0) return { holding: new Set(), isolated: true };
  try {
    const old = await repeatOutcomes(
      runner,
      options.old,
      ds.map((d) => ({ call: d.call, expected: d.old })),
    );
    const holding = ds.filter((d) => !old.explains(d.call.key, d.now));
    if (holding.length < ds.length)
      options.emit?.("fuzz_unconfirmed", {
        calls: ds.filter((d) => !holding.includes(d)).map((d) => d.call.key),
      });
    return {
      holding: new Set(holding.map((d) => d.call.key)),
      isolated: old.isolated,
    };
  } catch (error) {
    options.emit?.("fuzz_confirm_failed", { reason: errorText(error) });
    return { holding: new Set(ds.map((d) => d.call.key)), isolated: true };
  }
}

/** Runs golden's content comparison on confirmed differences; the explained ones are returned. */
async function explainDiffs(
  runner: HarnessRunner,
  options: FuzzOptions,
  ds: readonly Difference[],
): Promise<{ explained: Difference[]; matches: Explained[] }> {
  if (ds.length === 0) return { explained: [], matches: [] };
  const byKey = new Map(ds.map((d) => [d.call.key, d]));
  const mapped: GoldenDifference[] = ds.map((d) => ({
    call: { ...d.call, out: d.old },
    out: d.now,
  }));
  const result = await explainOnContent(runner, options.now, mapped, {
    old: options.old,
    ...(options.emit === undefined ? {} : { emit: options.emit }),
  });
  const explained = result.explained
    .map((e) => byKey.get(e.difference.call.key))
    .filter((d): d is Difference => d !== undefined);
  return { explained, matches: result.explained };
}

export async function fuzz(
  runner: HarnessRunner,
  options: FuzzOptions,
): Promise<{ check: Check; refusals: Refusal[] }> {
  const targets = fuzzTargets(options);
  if (targets.length === 0)
    return {
      check: {
        name: "fuzz",
        status: "not_run",
        detail: `${NO_FUZZ_TARGET}: no changed public entry point to fuzz`,
      },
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
  const confirmed = await confirm(runner, options, first.differing);
  // A refusal on one build only is asked again alone, as golden does; fuzz keeps the second answers.
  const alone = await askAlone(
    runner,
    options.old,
    options.now,
    first.differing
      .filter((d) => confirmed.holding.has(d.call.key))
      .map((d) => ({ call: d.call, old: d.old, now: d.now })),
    options.askedAlone ?? { left: MAX_ASKED_ALONE },
    options.emit,
  );
  for (const key of alone.dropped) confirmed.holding.delete(key);
  const differing = first.differing.map((d) => {
    const second = alone.answers.get(d.call.key);
    return second === undefined ? d : { ...d, old: second.old, now: second.now };
  });
  // A difference the content explains (golden's rule) is no counterexample either.
  const explained = await explainDiffs(
    runner,
    options,
    differing.filter((d) => confirmed.holding.has(d.call.key)),
  );
  for (const d of explained.explained) confirmed.holding.delete(d.call.key);
  const explainedNotes = [...explained.matches];
  let isolated = first.isolated && confirmed.isolated && alone.isolated;
  const control = await controlRun(
    runner,
    options.control,
    differing.filter((d) => confirmed.holding.has(d.call.key)),
    { run: "fuzz_control_run", failed: "fuzz_control_failed" },
    options.emit,
  );
  isolated &&= control.isolated;
  const letThrough: ControlDiff[] = [];
  const seen = new Set<string>();
  const refusals: Refusal[] = [];
  for (const d of differing) {
    if (seen.has(d.call.id) || !confirmed.holding.has(d.call.key)) continue;
    if (control.jdk.has(d.call.key)) {
      letThrough.push(d);
      continue;
    }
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
    if (best !== d) {
      // The shrunk input is confirmed once more; when it does not hold, the confirmed one is kept.
      const again = await confirm(runner, options, [best]);
      isolated &&= again.isolated;
      if (!again.holding.has(best.call.key)) best = d;
      else {
        const content = await explainDiffs(runner, options, [best]);
        if (content.explained.length > 0) best = d;
      }
    }
    refusals.push({
      reason: "fuzz_counterexample",
      evidence: `${best.call.id} with ${JSON.stringify(best.call.args)}: old build ${best.old}, new build ${best.now}${best === d && control.sameValue.has(d.call.key) ? SAME_VALUE_NOTE : ""}`,
    });
  }
  const byJdk = jdkDetail(letThrough.filter((d) => !seen.has(d.call.id)));
  const byContent = explainedNotes.length === 0 ? "" : `; ${contentNote(explainedNotes)}`;
  const byExhaustion = first.exhausted === 0 ? "" : `; ${exhaustionNote(first.exhausted)}`;
  refusals.sort((a, b) => compareCodeUnits(a.evidence, b.evidence));
  return {
    check: {
      name: "fuzz",
      status: refusals.length === 0 ? "passed" : "failed",
      detail: `${calls.length} inputs (${proposed} proposed) on ${targets.length} changed entry points, seed ${seed}${byJdk === undefined ? "" : `; ${byJdk}`}${byContent}${byExhaustion}${networkNote(isolated)}`,
    },
    refusals,
  };
}
