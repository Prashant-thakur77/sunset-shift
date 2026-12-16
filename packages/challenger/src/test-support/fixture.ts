/**
 * Fixture helpers: copy the Java 8 module into a scratch directory whose path has a space, apply
 * a patch case from `fixtures/patches.json`, and fake a Maven run from recorded Surefire XML and
 * class file headers.
 */
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sunsetPath } from "@sunset-shift/core";
import type { MavenResult, MavenRunner } from "../maven.js";
import type { TestResults } from "../surefire.js";

export const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures");

interface Edit {
  file: string;
  search: string;
  replace: string;
}
interface PatchCase {
  expect: string[];
  edits: (Edit | string)[];
}

export async function patchCases(): Promise<Record<string, PatchCase>> {
  const all = JSON.parse(await readFile(join(FIXTURES, "patches.json"), "utf8")) as Record<
    string,
    unknown
  >;
  return Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith("$"))) as Record<
    string,
    PatchCase
  >;
}

/** A fresh directory under `SUNSET_HOME/tests`, with a space in its path. */
export async function scratch(prefix: string): Promise<string> {
  const base = sunsetPath(["tests", "frozen oracle"]);
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, `${prefix} `));
}

export async function copyFixture(prefix = "module"): Promise<string> {
  const dir = join(await scratch(prefix), "java8 module");
  await cp(join(FIXTURES, "java8-module"), dir, { recursive: true });
  return dir;
}

/** Applies a patch case; each search must match exactly once. */
export async function applyPatch(dir: string, name: string): Promise<string[]> {
  const all = JSON.parse(await readFile(join(FIXTURES, "patches.json"), "utf8")) as Record<
    string,
    Edit | PatchCase
  >;
  const patch = all[name] as PatchCase | undefined;
  if (!patch) throw new Error(`no patch case ${name}`);
  for (const ref of patch.edits) {
    const edit = typeof ref === "string" ? (all[`$${ref}`] as Edit) : ref;
    const path = join(dir, edit.file);
    const text = await readFile(path, "utf8");
    if (text.split(edit.search).length !== 2)
      throw new Error(`${name}: search must match once in ${edit.file}`);
    await writeFile(
      path,
      text.replace(edit.search, () => edit.replace),
    );
  }
  return patch.expect;
}

export async function recordedXml(): Promise<string[]> {
  const names = [
    "TEST-com.example.calc.CalculatorTest.xml",
    "TEST-com.example.calc.LegacyCalculatorTest.xml",
  ];
  return Promise.all(names.map((n) => readFile(join(FIXTURES, "recorded", n), "utf8")));
}

/** A class file header with the given major version (bytes 6 and 7). */
export function classBytes(major: number): Uint8Array {
  return Uint8Array.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, major >> 8, major & 0xff, 0, 1]);
}

/** A Maven runner that writes class files of `major` and returns `results`. */
export function fakeRunner(major: number, results: TestResults, exitCode = 0): MavenRunner {
  return async (options): Promise<MavenResult> => {
    for (const file of [
      "classes/com/example/calc/Calculator.class",
      "test-classes/com/example/calc/CalculatorTest.class",
    ]) {
      const path = join(options.cwd, "target", file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, classBytes(major));
    }
    return { exitCode, timedOut: false, durationMs: 1, reportFiles: [], results, outputTail: "" };
  };
}
