import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { keepClasses } from "./behaviour.js";
import { scratch } from "./test-support/fixture.js";

async function classesDir(name: string, body: string): Promise<string> {
  const dir = join(await scratch(name), "classes");
  await mkdir(join(dir, "com", "example", "calc"), { recursive: true });
  await writeFile(join(dir, "com", "example", "calc", "Calculator.class"), body);
  return dir;
}

describe("keepClasses", () => {
  it("ten calls at once succeed and leave one right folder and no temporary one", async () => {
    const dir = await classesDir("keep-par", "calculator one");
    const kept = await Promise.all(Array.from({ length: 10 }, () => keepClasses(dir)));
    expect(new Set(kept.map((k) => k.path)).size).toBe(1);
    const first = kept[0];
    if (first === undefined) throw new Error("no result");
    expect(await keepClasses(dir)).toEqual(first);
    const siblings = await readdir(dirname(first.path));
    expect(siblings).toEqual(["classes"]);
  });

  it("keeps the inode of an existing right folder", async () => {
    const dir = await classesDir("keep-same", "calculator two");
    const first = await keepClasses(dir);
    const before = (await stat(first.path)).ino;
    const second = await keepClasses(dir);
    expect(second.path).toBe(first.path);
    expect((await stat(second.path)).ino).toBe(before);
  });

  it("replaces a damaged folder", async () => {
    const dir = await classesDir("keep-bad", "calculator three");
    const first = await keepClasses(dir);
    await writeFile(join(first.path, "Extra.class"), "damage");
    const again = await keepClasses(dir);
    expect(again.path).toBe(first.path);
    expect(await readdir(first.path)).toEqual(["com"]);
    expect(await readdir(dirname(first.path))).toEqual(["classes"]);
  });
});
