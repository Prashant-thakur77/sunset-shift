/**
 * Golden outputs: the public entry points of a module are called on the old JDK with seeded and
 * boundary inputs, twice; values that differ between the two runs are unstable and never compared.
 * On the new JDK the same calls must give the same canonical results.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Check, compareCodeUnits, type Refusal } from "@sunset-shift/core";
import { type ClassRefs, entryTaint, readClassRefs } from "./classfile.js";
import {
  type Call,
  type EntryPoint,
  type HarnessRunner,
  type JvmSide,
  outcomeText,
} from "./jvm.js";
import { generateInputs, methodSeed, type Value } from "./values.js";

/** Random inputs per entry point, after the boundary rows. */
export const GOLDEN_RANDOM_INPUTS = 10;
/** At most this many differences are written out one by one; the rest are counted. */
export const MAX_LISTED = 20;

export interface GoldenCall {
  key: string;
  id: string;
  args: Value[];
  out: string;
}

export interface GoldenBaseline {
  seed: number;
  entryPoints: EntryPoint[];
  calls: GoldenCall[];
  /** Keys of calls whose result differed between two runs on the old JDK. */
  unstable: string[];
  unstableEntryPoints: string[];
  skipped: { id: string; reasons: string[] }[];
  /** Keys of calls that ran past the call limit on the old JDK. */
  timedOut: string[];
  isolated: boolean;
}

/** Every class file below `dir`, with its constant pool references. */
export async function readModuleClasses(dir: string): Promise<ClassRefs[]> {
  const out: ClassRefs[] = [];
  const visit = async (d: string): Promise<void> => {
    for (const entry of await readdir(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.name.endsWith(".class") && entry.name !== "module-info.class")
        out.push(readClassRefs(await readFile(full)));
    }
  };
  await visit(dir);
  return out.sort((a, b) => compareCodeUnits(a.name, b.name));
}

/** Entry points of the old build, split into callable and skipped. */
export async function entryPoints(
  runner: HarnessRunner,
  side: JvmSide,
  classes: readonly ClassRefs[],
): Promise<{ callable: EntryPoint[]; skipped: GoldenBaseline["skipped"]; isolated: boolean }> {
  const listed = await runner.list(
    side,
    classes.map((c) => c.name),
  );
  const callable: EntryPoint[] = [];
  const skipped: GoldenBaseline["skipped"] = [];
  for (const e of [...listed.rows].sort((a, b) => compareCodeUnits(a.id, b.id))) {
    const reasons = entryTaint(classes, e.id);
    if (reasons) skipped.push({ id: e.id, reasons });
    else callable.push(e);
  }
  return { callable, skipped, isolated: listed.isolated };
}

export function goldenCalls(points: readonly EntryPoint[], seed: number): Call[] {
  return points.flatMap((p) =>
    generateInputs(p.params, methodSeed(seed, p.id), GOLDEN_RANDOM_INPUTS).map((args, n) => ({
      key: `${p.id}|${n}`,
      id: p.id,
      args,
    })),
  );
}

/** Records the golden outputs of the old build: two runs, unstable values marked. */
export async function recordGolden(
  runner: HarnessRunner,
  side: JvmSide,
  classesDir: string,
  seed: number,
): Promise<GoldenBaseline> {
  const { callable, skipped, isolated } = await entryPoints(
    runner,
    side,
    await readModuleClasses(classesDir),
  );
  const calls = goldenCalls(callable, seed);
  const first = await runner.call(side, calls);
  const second = await runner.call(side, calls);
  const a = new Map(first.rows.map((o) => [o.k, o]));
  const b = new Map(second.rows.map((o) => [o.k, o]));
  // An entry point that ran into the harness's security manager on the old build is skipped.
  const refused = new Map<string, Set<string>>();
  for (const c of calls)
    for (const o of [a.get(c.key), b.get(c.key)])
      if (o?.refused !== undefined) {
        const reasons = refused.get(c.id) ?? new Set<string>();
        reasons.add(`refused: ${o.refused}`);
        refused.set(c.id, reasons);
      }
  const unstable: string[] = [];
  const timedOut: string[] = [];
  const recorded: GoldenCall[] = [];
  for (const c of calls) {
    if (refused.has(c.id)) continue;
    const out = outcomeText(a.get(c.key));
    if (out !== outcomeText(b.get(c.key))) {
      unstable.push(c.key);
      continue;
    }
    if (a.get(c.key)?.timeout) timedOut.push(c.key);
    recorded.push({ ...c, out });
  }
  for (const [id, reasons] of refused)
    skipped.push({ id, reasons: [...reasons].sort(compareCodeUnits) });
  return {
    seed,
    entryPoints: callable.filter((e) => !refused.has(e.id)),
    calls: recorded,
    unstable,
    unstableEntryPoints: [...new Set(unstable.map((k) => k.slice(0, k.lastIndexOf("|"))))],
    skipped: skipped.sort((x, y) => compareCodeUnits(x.id, y.id)),
    timedOut,
    isolated: isolated && first.isolated && second.isolated,
  };
}

export const networkNote = (isolated: boolean): string =>
  isolated ? "" : "; the network was not cut (neither unshare nor bwrap may do it here)";

/** Calls the recorded inputs on the new build and compares. */
export async function compareGolden(
  runner: HarnessRunner,
  side: JvmSide,
  baseline: GoldenBaseline,
): Promise<{ check: Check; refusals: Refusal[]; changed: Set<string> }> {
  const result = await runner.call(
    side,
    baseline.calls.map(({ key, id, args }) => ({ key, id, args })),
  );
  const now = new Map(result.rows.map((o) => [o.k, o]));
  const differences: string[] = [];
  const changed = new Set<string>();
  const timeouts: string[] = [];
  for (const c of baseline.calls) {
    const o = now.get(c.key);
    const out = outcomeText(o);
    if (o?.timeout) timeouts.push(c.id);
    if (out === c.out) continue;
    changed.add(c.id);
    differences.push(`${c.id} with ${JSON.stringify(c.args)}: ${out}, was ${c.out}`);
  }
  const refusals: Refusal[] = differences.slice(0, MAX_LISTED).map((evidence) => ({
    reason: "golden_output_changed",
    evidence,
  }));
  if (differences.length > MAX_LISTED)
    refusals.push({
      reason: "golden_output_changed",
      evidence: `${differences.length - MAX_LISTED} more differences`,
    });
  const notes = [
    `${baseline.calls.length} calls of ${baseline.entryPoints.length} entry points`,
    `${baseline.unstableEntryPoints.length} unstable${baseline.unstableEntryPoints.length ? ` (${baseline.unstableEntryPoints.join(", ")})` : ""}`,
    `${baseline.skipped.length} skipped${baseline.skipped.length ? ` (${baseline.skipped.map((s) => s.id).join(", ")})` : ""}`,
  ];
  if (timeouts.length > 0)
    notes.push(`ran past the call limit: ${[...new Set(timeouts)].join(", ")}`);
  return {
    check: {
      name: "golden",
      status: refusals.length === 0 ? "passed" : "failed",
      detail: `${notes.join("; ")}${networkNote(result.isolated)}`,
    },
    refusals,
    changed,
  };
}
