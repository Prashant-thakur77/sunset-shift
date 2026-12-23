/**
 * Class file versions. The major version is bytes 6 and 7 (big-endian) after the 0xCAFEBABE magic.
 * Java 8 is 52, 17 is 61, 21 is 65. Multi-release directories under `META-INF/versions` are skipped.
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { compareCodeUnits, SCRATCH_DIR } from "@sunset-shift/core";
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

/** The class with the highest major version (the first of equals), or undefined for an empty list. */
export function highestClass(classes: readonly ClassVersion[]): ClassVersion | undefined {
  return classes.reduce<ClassVersion | undefined>(
    (a, b) => (a === undefined || b.major > a.major ? b : a),
    undefined,
  );
}

export interface ClassScan {
  /**
   * Production classes: below a `target/classes` directory (of the module or of a reactor module
   * below it) and not a copy of a source file. Test classes and other `target` output are not listed.
   */
  classes: ClassVersion[];
  /** `.class` files of the source tree (outside `target`), such as test data. Never checked. */
  sourceClasses: string[];
}

const SKIP_DIRS = new Set([".git", "node_modules"]);

export interface ScanOptions {
  /**
   * Whether the crew's scratch folder (`SCRATCH_DIR`) is read. False by default: Tirion unpacks
   * libraries there, and none of it is part of the patch. True only when the repository itself
   * tracks a folder of that name (see `scratchTracked`).
   */
  scanScratch?: boolean;
}
/** Production output: a `target/classes` directory at any depth of the reactor. */
const PRODUCTION_DIR = /(^|\/)target\/classes\//;

/**
 * Every production `.class` file below `root` (see {@link ClassScan}), multi-release variants
 * excluded. A production class whose SHA-256 equals a `.class` file of the source tree was copied
 * there by the resources plugin and is not counted. Other `target` output is not read for versions.
 */
export async function scanClasses(root: string, options: ScanOptions = {}): Promise<ClassScan> {
  const skipScratch = options.scanScratch !== true;
  const built: { file: string; bytes: Buffer }[] = [];
  const source = new Map<string, string>();
  const visit = async (dir: string, inTarget: boolean): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const rel = toPosix(relative(root, full));
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || /(^|\/)META-INF\/versions$/.test(rel)) continue;
        if (skipScratch && entry.name === SCRATCH_DIR) continue;
        await visit(full, inTarget || entry.name === "target");
      } else if (entry.name.endsWith(".class")) {
        const bytes = await readFile(full);
        if (!inTarget) source.set(rel, sha256(bytes));
        else if (PRODUCTION_DIR.test(rel)) built.push({ file: rel, bytes });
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
export async function scanClassVersions(
  root: string,
  options: ScanOptions = {},
): Promise<ClassVersion[]> {
  return (await scanClasses(root, options)).classes;
}
