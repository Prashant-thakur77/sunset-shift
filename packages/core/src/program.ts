import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";

/** The only directories a system program is looked up in, in this order. Never `PATH`. */
export const SYSTEM_PROGRAM_DIRS: readonly string[] = [
  "/usr/bin",
  "/usr/local/bin",
  "/opt/homebrew/bin",
  "/bin",
];

/** A `PATH` value made of {@link SYSTEM_PROGRAM_DIRS}, for a child that runs a system program. */
export const SYSTEM_PROGRAM_PATH: string = SYSTEM_PROGRAM_DIRS.join(":");

const resolved = new Map<string, string>();

function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The absolute path of a system program, found once in {@link SYSTEM_PROGRAM_DIRS} and then
 * remembered. Throws a clear error when it is in none of them.
 */
export function systemProgram(name: string): string {
  if (name === "" || name.includes("/") || name === "." || name === "..") {
    throw new Error(`systemProgram: "${name}" is not a program name`);
  }
  const known = resolved.get(name);
  if (known !== undefined) return known;
  for (const dir of SYSTEM_PROGRAM_DIRS) {
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) {
      resolved.set(name, candidate);
      return candidate;
    }
  }
  throw new Error(
    `systemProgram: "${name}" is not installed in ${SYSTEM_PROGRAM_DIRS.join(", ")}; install it in one of them`,
  );
}

/** Forgets the remembered paths. For tests. */
export function resetSystemPrograms(): void {
  resolved.clear();
}
