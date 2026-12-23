/**
 * The Challenger judges a module in its own folder, so test files of another module in the same
 * repository are out of its sight. This guard looks at the whole repository: a patch for one module
 * may not change a test file outside it.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { compareCodeUnits, type Refusal } from "@sunset-shift/core";

const run = promisify(execFile);

/** `git diff --name-only` and `git ls-files` read the index and the tree only: seconds suffice. */
const GIT_TIMEOUT_MS = 60_000;
/** Names of changed files, NUL separated: 16 MiB holds some hundred thousand paths. */
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

export interface RepoGuard {
  /** Root of the worktree (the repository), where git runs. */
  repoRoot: string;
  /** The base commit the patch is measured against. */
  baseCommit: string;
  /** Folder of the module from the repository root; `.` for the root. */
  modulePath: string;
}

const TEST_FILE = /(^|\/)src\/test\//;

const toPosix = (path: string): string => path.split("\\").join("/");

function insideModule(file: string, modulePath: string): boolean {
  let base = toPosix(modulePath);
  while (base.startsWith("./")) base = base.slice(2);
  while (base.endsWith("/")) base = base.slice(0, -1);
  return base === "" || base === "." || file === base || file.startsWith(`${base}/`);
}

async function names(guard: RepoGuard, args: readonly string[]): Promise<string[]> {
  const { stdout } = await run("git", [...args], {
    cwd: guard.repoRoot,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
  });
  return stdout.split("\0").filter((s) => s !== "");
}

/** One refusal per test file outside the module that differs from the base commit. */
export async function foreignTestRefusals(guard: RepoGuard): Promise<Refusal[]> {
  // A module at the root is the whole repository: the inventory already sees every test.
  if (guard.modulePath === "." || guard.modulePath === "") return [];
  let changed: string[];
  try {
    const tracked = await names(guard, ["diff", "--name-only", "-z", guard.baseCommit, "--"]);
    const untracked = await names(guard, ["ls-files", "--others", "--exclude-standard", "-z"]);
    changed = [...new Set([...tracked, ...untracked])];
  } catch (error) {
    const first = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
    return [
      {
        reason: "test_file_changed",
        evidence: `the files outside the module cannot be compared with the base commit: ${first}`,
      },
    ];
  }
  return changed
    .filter((file) => TEST_FILE.test(file) && !insideModule(file, guard.modulePath))
    .sort(compareCodeUnits)
    .map((file) => ({
      reason: "test_file_changed" as const,
      evidence: `${file} belongs to another module and was changed by a patch for ${guard.modulePath}`,
      file,
      line: 1,
    }));
}
