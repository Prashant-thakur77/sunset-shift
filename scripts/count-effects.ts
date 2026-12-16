import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface EffectCount {
  total: number;
  /** Keys performed more than once, with how often. */
  duplicates: Record<string, number>;
}

/** Counts the `performed` effects in `<dir>/effects.jsonl`. A torn line is skipped. */
export function countEffects(dir: string): EffectCount {
  const file = join(dir, "effects.jsonl");
  const byKey = new Map<string, number>();
  let total = 0;
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      let key: unknown;
      try {
        key = (JSON.parse(line) as { key?: unknown }).key;
      } catch {
        continue;
      }
      if (typeof key !== "string") continue;
      total += 1;
      byKey.set(key, (byKey.get(key) ?? 0) + 1);
    }
  }
  const duplicates: Record<string, number> = {};
  for (const [key, count] of byKey) if (count > 1) duplicates[key] = count;
  return { total, duplicates };
}

export function main(argv: readonly string[]): number {
  const arg = argv[0];
  if (arg === undefined) {
    console.error("usage: count-effects <run dir>");
    return 2;
  }
  const dir = resolve(arg);
  const { total, duplicates } = countEffects(dir);
  const repeated = Object.entries(duplicates);
  console.log(`effects: ${total} total, ${repeated.length} duplicate keys`);
  for (const [key, count] of repeated) console.log(`duplicate ${key}: ${count}`);
  return repeated.length > 0 ? 1 : 0;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = main(process.argv.slice(2));
}
