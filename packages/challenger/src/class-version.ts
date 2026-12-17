/**
 * Class file versions. The major version is bytes 6 and 7 (big-endian) after the 0xCAFEBABE magic.
 * Java 8 is 52, 17 is 61, 21 is 65. Multi-release directories under `META-INF/versions` are skipped.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { compareCodeUnits } from "@sunset-shift/core";
import { sha256, toPosix } from "./inventory.js";

export const JAVA_MAJOR: Readonly<Record<number, number>> = { 8: 52, 11: 55, 17: 61, 21: 65 };

export function classMajor(bytes: Uint8Array): number {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0xca ||
    bytes[1] !== 0xfe ||
    bytes[2] !== 0xba ||
    bytes[3] !== 0xbe
  ) {
    throw new Error("not a class file");
  }
  return ((bytes[6] ?? 0) << 8) | (bytes[7] ?? 0);
}

export interface ClassVersion {
  file: string;
  /** Major version, or -1 when the file is not a class file. */
  major: number;
}

export interface ClassScan {
  /** Classes the build compiled: below a `target` directory and not a copy of a source file. */
  classes: ClassVersion[];
  /** `.class` files of the source tree (outside `target`), such as test data. Never checked. */
  sourceClasses: string[];
}

const SKIP_DIRS = new Set([".git", "node_modules"]);

/**
 * Every `.class` file below `root`, multi-release variants excluded. A class below `target` whose
 * SHA-256 equals a `.class` file of the source tree was copied there by the resources plugin and
 * is not counted.
 */
export async function scanClasses(root: string): Promise<ClassScan> {
  const built: { file: string; bytes: Buffer }[] = [];
  const source = new Map<string, string>();
  const visit = async (dir: string, inTarget: boolean): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = toPosix(relative(root, full));
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || /(^|\/)META-INF\/versions$/.test(rel)) continue;
        await visit(full, inTarget || entry.name === "target");
      } else if (entry.name.endsWith(".class")) {
        const bytes = await readFile(full);
        if (inTarget) built.push({ file: rel, bytes });
        else source.set(rel, sha256(bytes));
      }
    }
  };
  await visit(root, false);
  const copied = new Set(source.values());
  const classes: ClassVersion[] = [];
  for (const { file, bytes } of built) {
    if (copied.has(sha256(bytes))) continue;
    let major = -1;
    try {
      major = classMajor(bytes);
    } catch {
      major = -1;
    }
    classes.push({ file, major });
  }
  return {
    classes: classes.sort((a, b) => compareCodeUnits(a.file, b.file)),
    sourceClasses: [...source.keys()].sort(compareCodeUnits),
  };
}

/** The compiled classes of {@link scanClasses}. */
export async function scanClassVersions(root: string): Promise<ClassVersion[]> {
  return (await scanClasses(root)).classes;
}
