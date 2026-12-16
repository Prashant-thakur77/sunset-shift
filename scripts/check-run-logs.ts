import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const JOURNAL_WARNING = "OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT";

async function listFiles(dir: string): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFiles(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files.sort(compareCodeUnits);
}

/** Orders strings by UTF-16 code unit, independent of the locale. */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Files under `dir` that contain the journal warning. A missing directory has none. */
export async function findJournalWarnings(dir: string): Promise<string[]> {
  const hits: string[] = [];
  for (const file of await listFiles(dir)) {
    const text = await readFile(file, "utf8");
    if (text.includes(JOURNAL_WARNING)) hits.push(file);
  }
  return hits;
}

export async function main(argv: readonly string[]): Promise<number> {
  const dir = resolve(argv[0] ?? "runs");
  const hits = await findJournalWarnings(dir);
  if (hits.length === 0) {
    console.log(`check-run-logs: no ${JOURNAL_WARNING} under ${dir}`);
    return 0;
  }
  for (const file of hits) {
    console.error(`check-run-logs: ${relative(process.cwd(), file)} contains ${JOURNAL_WARNING}`);
  }
  return 1;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await main(process.argv.slice(2));
}
