/**
 * Golden outputs: the public entry points of a module are called on the old JDK with seeded and
 * boundary inputs, twice; values that differ between the two runs are unstable and never compared.
 * On the new JDK the same calls must give the same canonical results. Calls of an unstable entry
 * point compare only the kind of outcome. A difference is run again on the old build, when it is at
 * hand, before it becomes a refusal: a call the old build does not repeat is not compared.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Check,
  compareCodeUnits,
  type JsonObject,
  type Refusal,
  redact,
} from "@sunset-shift/core";
import { type ClassRefs, entryTaint, readClassRefs } from "./classfile.js";
import {
  type Call,
  type EntryPoint,
  type HarnessRunner,
  type JvmSide,
  type Outcome,
  outcomeText,
} from "./jvm.js";
import { generateInputs, methodSeed, type Value } from "./values.js";

/** Random inputs per entry point, after the boundary rows. */
export const GOLDEN_RANDOM_INPUTS = 10;
/** At most this many differences are written out one by one; the rest are counted. */
export const MAX_LISTED = 20;
/**
 * Extra runs of the differing calls to confirm a difference; each run is one harness call with every
 * call still to confirm. Nothing extra runs when there is no difference.
 */
export const MAX_CONFIRM_RUNS = 5;

export type ConfirmEmit = (kind: string, data: JsonObject) => void;

/**
 * Whether an outcome is a plain result: a returned value or a thrown exception. A timeout, a crash, a
 * refusal by the security manager or a missing method is never evidence that a call is unstable.
 */
export const settled = (text: string): boolean =>
  (text.startsWith("returns ") && text !== "returns ?") || text.startsWith("throws ");

/** The type of a canonical value as the harness prints it (`Integer:3`, `"x"`, `[..]`, `p.E.A`). */
function valueType(value: string): string {
  if (value === "null" || value === "void" || value === "?") return value;
  if (value.startsWith('"')) return "String";
  if (value.startsWith("[")) return "array or list";
  if (value.startsWith("{")) return "map or set";
  const colon = value.indexOf(":");
  if (colon >= 0) return value.slice(0, colon);
  // An enum constant `p.E.A` or a class name without its own toString.
  const dot = value.lastIndexOf(".");
  return dot < 0 ? value : value.slice(0, dot);
}

/**
 * The kind of an outcome: the type of a returned value, the class of a thrown exception, or the
 * whole text for anything else (timeout, refusal, missing method, no result).
 */
export function outcomeKind(text: string): string {
  if (text.startsWith("returns ")) return `returns ${valueType(text.slice("returns ".length))}`;
  if (text.startsWith("throws ")) {
    const rest = text.slice("throws ".length);
    const end = rest.indexOf(": ");
    return `throws ${end < 0 ? rest : rest.slice(0, end)}`;
  }
  return text;
}

export interface RepeatCall {
  call: Call;
  /** The outcome this side gave first. */
  expected: string;
}

export interface Repeats {
  /**
   * Whether `key` did not repeat its expected outcome on this side and `other`, a plain result, is
   * of a kind this side gave for it. Only plain results count on both ends.
   */
  explains(key: string, other: string): boolean;
  isolated: boolean;
  /** Harness calls made. */
  runs: number;
}

/**
 * Runs `items` on `side` again, at most {@link MAX_CONFIRM_RUNS} times; a call that gave another
 * plain result is not run again. Items whose expected outcome is not a plain result are not run.
 */
export async function repeatOutcomes(
  runner: HarnessRunner,
  side: JvmSide,
  items: readonly RepeatCall[],
): Promise<Repeats> {
  const eligible = items.filter((i) => settled(i.expected));
  const kinds = new Map(eligible.map((i) => [i.call.key, new Set([outcomeKind(i.expected)])]));
  const varying = new Set<string>();
  let isolated = true;
  let runs = 0;
  for (let run = 0; run < MAX_CONFIRM_RUNS; run++) {
    const pending = eligible.filter((i) => !varying.has(i.call.key));
    if (pending.length === 0) break;
    const result = await runner.call(
      side,
      pending.map((i) => i.call),
    );
    runs++;
    isolated &&= result.isolated;
    const rows = new Map(result.rows.map((o) => [o.k, outcomeText(o)]));
    for (const i of pending) {
      const text = rows.get(i.call.key) ?? "no result";
      if (!settled(text) || text === i.expected) continue;
      varying.add(i.call.key);
      kinds.get(i.call.key)?.add(outcomeKind(text));
    }
  }
  return {
    explains: (key, other) =>
      settled(other) && varying.has(key) && kinds.get(key)?.has(outcomeKind(other)) === true,
    isolated,
    runs,
  };
}

export const errorText = (error: unknown): string =>
  redact(error instanceof Error ? error.message : String(error));

/**
 * The form of the class names the JVM numbers anew in each run, the same rules as `generated` in
 * the harness: `X$$Lambda$17/0x…` and `X$$Lambda/0x…` become `X$$Lambda`, `com.sun.proxy.$Proxy12`
 * and `jdk.proxy2.$Proxy12` become `$Proxy`, `GeneratedMethodAccessor12` loses its number. A name
 * that merely ends in digits (`Vector3`, `Outer$1`) stays. Used on recorded texts, so that a
 * manifest recorded before the harness did this stays usable.
 */
export function normalizeGeneratedNames(text: string): string {
  return text
    .replace(/\$\$Lambda(?:\$[0-9]+)?(?:\/(?:0x[0-9a-f]+|[0-9]+))?/g, "$$$$Lambda")
    .replace(/(?:com\.sun\.proxy|jdk\.proxy[0-9]+)\.\$Proxy[0-9]+/g, "$$Proxy")
    .replace(/Generated(Method|Constructor)Accessor[0-9]+/g, "Generated$1Accessor");
}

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

/** The reason of a golden check that had no call to make; it does not block a merge. */
export const NO_ENTRY_POINT = "no entry point to call";

export const networkNote = (isolated: boolean): string =>
  isolated ? "" : "; the network was not cut (neither unshare nor bwrap may do it here)";

export interface CompareGoldenOptions {
  /** The old build on the old JDK, when it is at hand; differences are confirmed on it. */
  old?: JvmSide;
  /** The old class path on the new JDK; tells a change of the JDK from a change of the patch. */
  control?: JvmSide;
  /** The calls of the module that may still be asked alone; shared with `fuzz`. Own 40 when absent. */
  askedAlone?: AloneBudget;
  emit?: ConfirmEmit;
}

export interface Difference {
  call: GoldenCall;
  out: string;
}

/**
 * Runs the differing calls on the old build again. A call the old build does not repeat, with the
 * new outcome of a kind it gave, is unstable; every other difference is kept. Without the old build,
 * or when it cannot be run, every difference is kept.
 */
async function confirmOnOld(
  runner: HarnessRunner,
  differences: readonly Difference[],
  options: CompareGoldenOptions,
): Promise<{ kept: Difference[]; unstable: string[]; isolated: boolean; failure?: string }> {
  const candidates = differences.filter((d) => settled(d.call.out) && settled(d.out));
  if (options.old === undefined || candidates.length === 0)
    return { kept: [...differences], unstable: [], isolated: true };
  try {
    const repeats = await repeatOutcomes(
      runner,
      options.old,
      candidates.map((d) => ({
        call: { key: d.call.key, id: d.call.id, args: d.call.args },
        expected: d.call.out,
      })),
    );
    const unstable = differences.filter((d) => repeats.explains(d.call.key, d.out));
    options.emit?.("golden_confirmed", {
      differences: differences.length,
      runs: repeats.runs,
      unstable: unstable.map((d) => d.call.key),
    });
    return {
      kept: differences.filter((d) => !repeats.explains(d.call.key, d.out)),
      unstable: [...new Set(unstable.map((d) => d.call.id))].sort(compareCodeUnits),
      isolated: repeats.isolated,
    };
  } catch (error) {
    const failure = errorText(error);
    options.emit?.("golden_confirm_failed", { reason: failure });
    return { kept: [...differences], unstable: [], isolated: true, failure };
  }
}

/** At most this many refused calls of a module are asked again alone; the rest stand. */
export const MAX_ASKED_ALONE = 40;

/** How many more calls may be asked alone; {@link askAlone} lowers it. */
export interface AloneBudget {
  left: number;
}

const isRefusedText = (text: string): boolean => text.startsWith("refused ");

export interface AskedAlone {
  /** Keys of the calls both builds answer alike when asked alone: no difference. */
  dropped: Set<string>;
  /** The second try's answers of the calls that still differ. */
  answers: Map<string, { old: string; now: string }>;
  isolated: boolean;
}

/**
 * Asks each difference where exactly one side is `refused …` again, alone in a fresh JVM (one harness
 * call per call, as `jvmHarness` reruns `refused_ambiguous` calls), on the old build and on the new
 * one. The first `budget.left` such calls are asked, and the budget is lowered by the number asked;
 * the rest stand. A call whose second
 * try fails stands. Answers are compared after `normalizeGeneratedNames`. Nothing is recorded: the
 * answers only decide this comparison.
 */
export async function askAlone(
  runner: HarnessRunner,
  oldSide: JvmSide | undefined,
  newSide: JvmSide,
  items: readonly { call: Call; old: string; now: string }[],
  budget: AloneBudget,
  emit?: ConfirmEmit,
): Promise<AskedAlone> {
  const result: AskedAlone = { dropped: new Set(), answers: new Map(), isolated: true };
  if (oldSide === undefined) return result;
  const candidates = items
    .filter((i) => isRefusedText(i.old) !== isRefusedText(i.now))
    .slice(0, Math.max(0, budget.left));
  budget.left -= candidates.length;
  for (const item of candidates) {
    const label = `${item.call.id} with ${JSON.stringify(item.call.args)}`;
    try {
      const call: Call = { key: item.call.key, id: item.call.id, args: item.call.args };
      const before = await runner.call(oldSide, [call]);
      const after = await runner.call(newSide, [call]);
      result.isolated &&= before.isolated && after.isolated;
      const a = before.rows.find((o) => o.k === call.key);
      const b = after.rows.find((o) => o.k === call.key);
      if (a === undefined || b === undefined) throw new Error("the call gave no row");
      const old = outcomeText(a);
      const now = outcomeText(b);
      if (normalizeGeneratedNames(old) === normalizeGeneratedNames(now)) {
        result.dropped.add(call.key);
        emit?.("golden_asked_alone", { call: label, answer: old });
      } else result.answers.set(call.key, { old, now });
    } catch (error) {
      emit?.("golden_ask_alone_failed", { call: label, reason: errorText(error) });
    }
  }
  return result;
}

/** The note for calls asked again alone. */
export function askedAloneNote(ids: readonly string[]): string {
  const unique = [...new Set(ids)].sort(compareCodeUnits);
  return `${ids.length} calls asked again alone, same answer on both builds (${unique.join(", ")})`;
}

/** Prefixes of the JDK's own classes. */
const JDK_PREFIXES = ["java.", "javax.", "sun.", "com.sun.", "jdk."] as const;
const isJdkClass = (name: string): boolean => JDK_PREFIXES.some((p) => name.startsWith(p));

/** The class and the text of an outcome `returns <class>:"…"`, or undefined for any other. */
export function returnedObject(text: string): { cls: string; value: string } | undefined {
  const head = "returns ";
  if (!text.startsWith(head)) return undefined;
  const rest = text.slice(head.length);
  const at = rest.indexOf(':"');
  if (at <= 0) return undefined;
  const cls = rest.slice(0, at);
  // A plain character class: a string literal or another value never passes.
  if (!cls.includes(".") || !/^[\w$.]+$/.test(cls)) return undefined;
  return { cls, value: rest.slice(at + 1) };
}

/** What a call was compared by: the type and the getters whose values were equal. */
export interface ContentMatch {
  type: string;
  getters: string[];
}

export interface SideOutcome {
  text: string;
  row: Outcome | undefined;
}

/** The public type a non-public JDK class stands for, or undefined. */
function publicType(o: Outcome["jdk"]): { sup: string; ifs: string[] } | undefined {
  return o === undefined || o.pub ? undefined : { sup: o.sup, ifs: o.ifs };
}

/** A getter value that proves nothing: a boolean, null, a thrown exception, an empty string or collection. */
function isEmptyValue(v: string): boolean {
  return (
    v === "null" ||
    v === '""' ||
    v === "[]" ||
    v === "{}" ||
    v.startsWith("Boolean:") ||
    v.startsWith("throws ")
  );
}

/**
 * Whether a difference is the library's printing and not its content. Same class: both sides gave
 * getters, the classes come from different JARs (by hash), no list was cut at its limit, at least
 * one shared getter gives a value that proves something (not a boolean, null, a throw or empty),
 * every shared getter has the same value and no old getter is
 * missing now. Different classes: both are non-public classes of the JDK with the same nearest public
 * superclass or the same public interfaces, and the same text. Everything else is not explained.
 */
export function explainByContent(old: SideOutcome, now: SideOutcome): ContentMatch | undefined {
  const a = returnedObject(old.text);
  const b = returnedObject(now.text);
  if (a === undefined || b === undefined) return undefined;
  if (a.cls === b.cls) {
    const before = old.row?.parts;
    const after = now.row?.parts;
    if (before === undefined || after === undefined) return undefined;
    // The same library prints the same content the same way: only another JAR can explain it.
    const jarOld = old.row?.jar;
    const jarNow = now.row?.jar;
    if (jarOld === undefined || jarNow === undefined || jarOld === "" || jarOld === jarNow)
      return undefined;
    // A cut list is not the whole content.
    if (old.row?.cut === true || now.row?.cut === true) return undefined;
    const common: string[] = [];
    let informative = false;
    for (const name of Object.keys(before).sort(compareCodeUnits)) {
      const value = after[name];
      const was = before[name];
      if (value === undefined || was === undefined) return undefined;
      if (value !== was) return undefined;
      if (!isEmptyValue(was)) informative = true;
      common.push(name);
    }
    return informative ? { type: a.cls, getters: common } : undefined;
  }
  if (!isJdkClass(a.cls) || !isJdkClass(b.cls) || a.value !== b.value) return undefined;
  const x = publicType(old.row?.jdk);
  const y = publicType(now.row?.jdk);
  if (x === undefined || y === undefined) return undefined;
  const sameIfs = x.ifs.length > 0 && x.ifs.join(",") === y.ifs.join(",");
  const sameSuper = x.sup !== "" && x.sup !== "java.lang.Object" && x.sup === y.sup;
  if (!sameIfs && !sameSuper) return undefined;
  return { type: sameSuper ? x.sup : (x.ifs[0] ?? a.cls), getters: [] };
}

export interface Explained {
  difference: Difference;
  match: ContentMatch;
}

/**
 * Asks both sides once more, with getters, for the differing calls that returned an object of a
 * class. A difference the content explains is taken out of `kept`. Without the old build, or when
 * either extra call fails, every difference stands.
 */
export async function explainOnContent(
  runner: HarnessRunner,
  side: JvmSide,
  kept: readonly Difference[],
  options: CompareGoldenOptions,
): Promise<{ kept: Difference[]; explained: Explained[] }> {
  const candidates = kept.filter(
    (d) => returnedObject(d.call.out) !== undefined && returnedObject(d.out) !== undefined,
  );
  if (options.old === undefined || candidates.length === 0)
    return { kept: [...kept], explained: [] };
  try {
    const calls = candidates.map((d) => ({ key: d.call.key, id: d.call.id, args: d.call.args }));
    const before = await runner.call(options.old, calls, { parts: true });
    const after = await runner.call(side, calls, { parts: true });
    const oldRows = new Map(before.rows.map((o) => [o.k, o]));
    const newRows = new Map(after.rows.map((o) => [o.k, o]));
    const explained: Explained[] = [];
    for (const d of candidates) {
      const oldRow = oldRows.get(d.call.key);
      const newRow = newRows.get(d.call.key);
      // A call that gives another outcome now than in the first runs is not compared.
      if (
        normalizeGeneratedNames(outcomeText(oldRow)) !== normalizeGeneratedNames(d.call.out) ||
        normalizeGeneratedNames(outcomeText(newRow)) !== normalizeGeneratedNames(d.out)
      )
        continue;
      const match = explainByContent(
        { text: d.call.out, row: oldRow },
        { text: d.out, row: newRow },
      );
      if (match === undefined) continue;
      explained.push({ difference: d, match });
      options.emit?.("golden_explained_by_content", {
        call: `${d.call.id} with ${JSON.stringify(d.call.args)}`,
        type: match.type,
        old: d.call.out,
        now: d.out,
        getters: match.getters,
      });
    }
    const done = new Set(explained.map((e) => e.difference));
    return { kept: kept.filter((d) => !done.has(d)), explained };
  } catch (error) {
    options.emit?.("golden_parts_failed", { reason: errorText(error) });
    return { kept: [...kept], explained: [] };
  }
}

/** The note for calls compared by content. */
export function contentNote(explained: readonly Explained[]): string {
  const types = [...new Set(explained.map((e) => e.match.type))].sort(compareCodeUnits);
  return `${explained.length} calls compared by content, not by the library's text (${types.join(", ")})`;
}

/** Outcome text of a call that ran past the call limit. */
export const TIMEOUT_TEXT = "timeout";

/**
 * Whether a recorded call has an answer of the old build to compare with. A recorded timeout has none
 * (a random search takes another time each run). The one place that decides it, for the night and
 * for `sunset recheck`, which both compare through {@link compareGolden}.
 */
export const hasRecordedAnswer = (call: { out: string }): boolean =>
  call.out !== TIMEOUT_TEXT && !isExhaustion(call.out);

/** Outcome texts of a call that ran out of memory or stack; the harness leaves out their message. */
const EXHAUSTION_TEXTS: ReadonlySet<string> = new Set([
  "throws java.lang.OutOfMemoryError",
  "throws java.lang.StackOverflowError",
]);

/**
 * Whether an outcome text says the JVM ran out of memory or stack. How far a call gets before that
 * depends on the JVM (Java 17 stores text in half the memory of Java 8), so a recorded one of the old
 * build has nothing to compare with, like a recorded timeout. The other direction, an old answer and
 * a new exhaustion, stays a difference.
 */
export const isExhaustion = (text: string): boolean => EXHAUSTION_TEXTS.has(text);

/** The note for calls whose old answer was running out of memory or stack. */
export const exhaustionNote = (count: number): string =>
  `${count} calls not compared: the old build ran out of memory or stack, which depends on the JVM`;

/** Calls the recorded inputs on the new build and compares. */
export async function compareGolden(
  runner: HarnessRunner,
  side: JvmSide,
  baseline: GoldenBaseline,
  options: CompareGoldenOptions = {},
): Promise<{ check: Check; refusals: Refusal[]; changed: Set<string> }> {
  const result = await runner.call(
    side,
    baseline.calls.map(({ key, id, args }) => ({ key, id, args })),
  );
  const now = new Map(result.rows.map((o) => [o.k, o]));
  const unstableIds = new Set(baseline.unstableEntryPoints);
  const found: Difference[] = [];
  const timeouts: string[] = [];
  const unanswered: string[] = [];
  let exhausted = 0;
  for (const c of baseline.calls) {
    if (!hasRecordedAnswer(c)) {
      // A call that ran out of memory or stack is named by its own note only.
      if (isExhaustion(c.out)) exhausted++;
      else unanswered.push(c.id);
      continue;
    }
    const o = now.get(c.key);
    const out = outcomeText(o);
    if (o?.timeout) timeouts.push(c.id);
    const recorded = normalizeGeneratedNames(c.out);
    if (normalizeGeneratedNames(out) === recorded) continue;
    // An unstable entry point: only the kind of outcome is compared.
    if (unstableIds.has(c.id) && outcomeKind(out) === outcomeKind(recorded)) continue;
    // The recorded text is the normalised one, so the rerun on the old build compares like with like.
    found.push({ call: { ...c, out: recorded }, out });
  }
  const confirmed = await confirmOnOld(runner, found, options);
  const alone = await askAlone(
    runner,
    options.old,
    side,
    confirmed.kept.map((d) => ({ call: d.call, old: d.call.out, now: d.out })),
    options.askedAlone ?? { left: MAX_ASKED_ALONE },
    options.emit,
  );
  const askedIds = confirmed.kept
    .filter((d) => alone.dropped.has(d.call.key))
    .map((d) => d.call.id);
  confirmed.kept = confirmed.kept
    .filter((d) => !alone.dropped.has(d.call.key))
    .map((d) => {
      const second = alone.answers.get(d.call.key);
      return second === undefined ? d : { call: { ...d.call, out: second.old }, out: second.now };
    });
  const byContent = await explainOnContent(runner, side, confirmed.kept, options);
  confirmed.kept = byContent.kept;
  const control = await controlRun(
    runner,
    options.control,
    confirmed.kept.map((d) => ({ call: d.call, old: d.call.out, now: d.out })),
    { run: "golden_control_run", failed: "golden_control_failed" },
    options.emit,
  );
  const differences: string[] = [];
  const changed = new Set<string>();
  const letThrough: ControlDiff[] = [];
  for (const { call: c, out } of confirmed.kept) {
    if (control.jdk.has(c.key)) {
      letThrough.push({ call: c, old: c.out, now: out });
      continue;
    }
    changed.add(c.id);
    differences.push(
      `${c.id} with ${JSON.stringify(c.args)}: ${out}, was ${c.out}${control.sameValue.has(c.key) ? SAME_VALUE_NOTE : ""}`,
    );
  }
  const byJdk = jdkDetail(letThrough);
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
  if (unanswered.length > 0)
    notes.push(
      `no recorded answer, not compared: ${unanswered.length} calls (${[...new Set(unanswered)].sort(compareCodeUnits).join(", ")})`,
    );
  if (exhausted > 0) notes.push(exhaustionNote(exhausted));
  if (confirmed.unstable.length > 0)
    notes.push(
      `not compared: the old build gives different values (${confirmed.unstable.join(", ")})`,
    );
  if (confirmed.failure !== undefined)
    notes.push(`the differences could not be run again on the old build: ${confirmed.failure}`);
  if (askedIds.length > 0) notes.push(askedAloneNote(askedIds));
  if (byJdk !== undefined) notes.push(byJdk);
  if (byContent.explained.length > 0) {
    notes.push(contentNote(byContent.explained));
  }
  // A check that compared nothing is never `passed`.
  const nothingCalled =
    (baseline.calls.length === 0 || unanswered.length + exhausted === baseline.calls.length) &&
    refusals.length === 0;
  return {
    check: {
      name: "golden",
      status: nothingCalled ? "not_run" : refusals.length === 0 ? "passed" : "failed",
      detail: `${nothingCalled && baseline.calls.length === 0 ? `${NO_ENTRY_POINT}: ` : ""}${notes.join("; ")}${networkNote(result.isolated && confirmed.isolated && alone.isolated && control.isolated)}`,
    },
    refusals,
    changed,
  };
}

/** The exception class of a `throws` outcome kind, or undefined for any other kind. */
const thrownClass = (text: string): string | undefined => {
  const kind = outcomeKind(text);
  return kind.startsWith("throws ") ? kind.slice("throws ".length) : undefined;
};

/** A difference between the old build and the new build, as the control run looks at it. */
export interface ControlDiff {
  call: Call;
  old: string;
  now: string;
}

/**
 * Whether a difference may be the JDK's doing: both outcomes throw a JDK exception class (the name
 * starts with `java.`) and the two classes differ.
 */
export function jdkCandidate(d: { old: string; now: string }): boolean {
  const a = thrownClass(d.old);
  const b = thrownClass(d.now);
  return (
    a !== undefined && b !== undefined && a.startsWith("java.") && b.startsWith("java.") && a !== b
  );
}

const bothReturn = (d: { old: string; now: string }): boolean =>
  d.old.startsWith("returns ") && d.now.startsWith("returns ");

export interface ControlOutcome {
  /** Keys of the calls the JDK changed: the old classes on the new JDK give the new outcome. */
  jdk: Set<string>;
  /** Keys of returned values the old classes on the new JDK give too; still refused. */
  sameValue: Set<string>;
  isolated: boolean;
}

export const SAME_VALUE_NOTE =
  "; the old classes give the same on the new JDK, so the JDK changed it, not the patch";

/**
 * The control run: the old class path on the new JDK, twice, in one harness call per run. It covers
 * every `throws` candidate and the first {@link MAX_LISTED} returned-value differences (for the
 * evidence only). A call is the JDK's only when both runs give exactly the new outcome. Without a
 * control side, or without anything to run, nothing runs; when the runs fail, every difference
 * stays refused.
 */
export async function controlRun(
  runner: HarnessRunner,
  control: JvmSide | undefined,
  diffs: readonly ControlDiff[],
  events: { run: string; failed: string },
  emit?: ConfirmEmit,
): Promise<ControlOutcome> {
  const none: ControlOutcome = { jdk: new Set(), sameValue: new Set(), isolated: true };
  if (control === undefined) return none;
  const throwing = diffs.filter(jdkCandidate);
  const returning = diffs.filter(bothReturn).slice(0, MAX_LISTED);
  const todo = [...throwing, ...returning];
  if (todo.length === 0) return none;
  try {
    const calls = todo.map((d) => d.call);
    const first = await runner.call(control, calls);
    const second = await runner.call(control, calls);
    const a = new Map(first.rows.map((o) => [o.k, outcomeText(o)]));
    const b = new Map(second.rows.map((o) => [o.k, outcomeText(o)]));
    const same = (d: ControlDiff): boolean =>
      a.get(d.call.key) === d.now && b.get(d.call.key) === d.now;
    const jdk = new Set(throwing.filter(same).map((d) => d.call.key));
    const sameValue = new Set(returning.filter(same).map((d) => d.call.key));
    emit?.(events.run, {
      differences: diffs.length,
      jdk: new Set(throwing.filter((d) => jdk.has(d.call.key)).map((d) => d.call.id)).size,
      same_value: sameValue.size,
    });
    return { jdk, sameValue, isolated: first.isolated && second.isolated };
  } catch (error) {
    emit?.(events.failed, { reason: errorText(error) });
    return none;
  }
}

/** `changed by the JDK, not by the patch: id (A to B), ...`, each entry point once, at most 5. */
export function jdkDetail(letThrough: readonly ControlDiff[]): string | undefined {
  const seen = new Map<string, string>();
  for (const d of letThrough)
    if (!seen.has(d.call.id))
      seen.set(d.call.id, `${d.call.id} (${thrownClass(d.old)} to ${thrownClass(d.now)})`);
  if (seen.size === 0) return undefined;
  const shown = [...seen.values()].slice(0, 5);
  const more = seen.size - shown.length;
  return `changed by the JDK, not by the patch: ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}
