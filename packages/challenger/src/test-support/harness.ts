/**
 * Test doubles for the behaviour checks: a class file builder with a chosen constant pool, a fake
 * harness that calls TypeScript functions in place of Java methods, and a Maven runner for the
 * dependency plugin.
 */
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import type { EntryPoint, HarnessRunner, Outcome } from "../jvm.js";
import type { MavenRunner } from "../maven.js";
import type { Value } from "../values.js";

const u2 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff];
const utf8 = (s: string): number[] => {
  const bytes = [...new TextEncoder().encode(s)];
  return [1, ...u2(bytes.length), ...bytes];
};

/** A class file `name` (internal form) whose pool names `classes` and `owner#member` `members`. */
export function classFile(
  name: string,
  classes: readonly string[] = [],
  members: readonly string[] = [],
): Uint8Array {
  const pool: number[][] = [];
  const add = (entry: number[]): number => {
    pool.push(entry);
    return pool.length;
  };
  const cls = (n: string): number => add([7, ...u2(add(utf8(n)))]);
  const self = cls(name);
  const parent = cls("java/lang/Object");
  for (const c of classes) cls(c);
  add([5, 0, 0, 0, 0, 0, 0, 0, 1]);
  pool.push([]);
  for (const m of members) {
    const [owner = "", member = ""] = m.split("#");
    const o = cls(owner);
    const nat = add([12, ...u2(add(utf8(member))), ...u2(add(utf8("()V")))]);
    add([10, ...u2(o), ...u2(nat)]);
  }
  const body = pool.flat();
  return Uint8Array.from([
    0xca,
    0xfe,
    0xba,
    0xbe,
    0,
    0,
    0,
    52,
    ...u2(pool.length + 1),
    ...body,
    ...u2(0x21),
    ...u2(self),
    ...u2(parent),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
}

export async function writeClass(root: string, name: string, bytes: Uint8Array): Promise<void> {
  const path = join(root, `${name}.class`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

export type Impl = (
  args: Value[],
) =>
  | Value
  | number
  | boolean
  | { throws: string; msg?: string | null }
  | { refused: string }
  | "loop";

/** A harness that runs `impls` by method id; `listed` is what the old build exposes. */
export function fakeHarness(
  listed: EntryPoint[],
  implsFor: (javaHome: string) => Record<string, Impl>,
): HarnessRunner & { calls: number } {
  const runner = {
    calls: 0,
    async list() {
      return { rows: listed, isolated: true };
    },
    async call(
      side: { javaHome: string },
      calls: readonly { key: string; id: string; args: Value[] }[],
    ) {
      runner.calls++;
      const impls = implsFor(side.javaHome);
      const rows: Outcome[] = calls.map((c) => {
        const impl = impls[c.id];
        if (!impl) return { k: c.key, missing: true };
        const r = impl(c.args);
        if (r === "loop") return { k: c.key, timeout: true };
        if (r !== null && typeof r === "object" && "refused" in r)
          return { k: c.key, refused: r.refused };
        if (r !== null && typeof r === "object" && !Array.isArray(r))
          return r.msg === undefined
            ? { k: c.key, x: r.throws }
            : { k: c.key, x: r.throws, msg: r.msg };
        return { k: c.key, r: JSON.stringify(r) };
      });
      return { rows, isolated: false };
    },
  };
  return runner;
}

/** The class path file the dependency plugin is asked for, resolved against the run's folder. */
export function outputFileOf(options: {
  cwd: string;
  args: readonly string[];
}): string | undefined {
  const arg = options.args.find((a) => a.startsWith("-Dmdep.outputFile="));
  return arg === undefined
    ? undefined
    : resolve(options.cwd, arg.slice("-Dmdep.outputFile=".length));
}

/** A Maven runner that writes an empty class path for the dependency plugin. */
export const classpathRunner: MavenRunner = async (options) => {
  const file = outputFileOf(options);
  if (file !== undefined) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "");
  }
  return {
    exitCode: 0,
    timedOut: false,
    durationMs: 1,
    reportFiles: [],
    results: {},
    outputTail: "",
  };
};

/** Every `target` folder below `dir`, as `runMaven` finds them before it builds. */
async function targetDirs(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const full = join(dir, e.name);
    if (e.name === "target") out.push(full);
    else out.push(...(await targetDirs(full)));
  }
  return out;
}

/**
 * A Maven runner for a tree of modules. Like `runMaven` it first deletes every `target` below its
 * folder; then it "builds" each module in `modules` (path to the classes it compiles, internal
 * names) and writes the module's class path where the dependency plugin is asked to: the folders of
 * the modules in `deps[path]`. `calls` holds the arguments of every run.
 */
export function treeRunner(
  modules: Record<string, string[]>,
  deps: Record<string, string[]> = {},
): MavenRunner & { calls: string[][] } {
  const runner = async (options: { cwd: string; args: readonly string[] }) => {
    runner.calls.push([...options.args]);
    for (const t of await targetDirs(options.cwd)) await rm(t, { recursive: true, force: true });
    const output = options.args.find((a) => a.startsWith("-Dmdep.outputFile="));
    for (const [path, classes] of Object.entries(modules)) {
      const dir = join(options.cwd, path);
      for (const name of classes)
        await writeClass(join(dir, "target", "classes"), name, classFile(name));
      if (output === undefined) continue;
      const file = resolve(dir, output.slice("-Dmdep.outputFile=".length));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(
        file,
        (deps[path] ?? []).map((d) => join(options.cwd, d, "target", "classes")).join(delimiter),
      );
    }
    return {
      exitCode: 0,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: {},
      outputTail: "",
    };
  };
  runner.calls = [] as string[][];
  return runner as MavenRunner & { calls: string[][] };
}
