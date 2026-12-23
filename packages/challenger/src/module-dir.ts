/**
 * The folder of a module inside its worktree. The frozen manifest is measured in this folder, so
 * the Challenger judges it there too. Everything that belongs to the whole repository (git, the
 * patch, snapshots, hooks) stays at the worktree root.
 */
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * `<worktree>/<modulePath>`, resolved once. `.` (or an empty path) is the worktree itself. Refuses
 * an absolute path, a `..` part and a path whose symbolic links lead out of the worktree. A folder
 * that does not exist yet is accepted when its existing part stays inside.
 */
export function resolveModuleDir(worktree: string, modulePath: string): string {
  if (modulePath === "" || modulePath === ".") return worktree;
  if (isAbsolute(modulePath) || /^[A-Za-z]:/.test(modulePath) || modulePath.startsWith("/")) {
    throw new Error(`module path ${JSON.stringify(modulePath)} must be relative`);
  }
  const parts = modulePath.split(/[\\/]/);
  if (parts.includes("..")) {
    throw new Error(`module path ${JSON.stringify(modulePath)} must not contain ".."`);
  }
  const dir = join(worktree, modulePath);
  let root: string;
  try {
    root = realpathSync(worktree);
  } catch (error) {
    // A worktree that does not exist holds no link that could lead out of it.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return dir;
    throw error;
  }
  // Resolve the longest existing prefix: a link anywhere on the way must stay inside the worktree.
  let existing = resolve(dir);
  const missing: string[] = [];
  for (;;) {
    try {
      existing = realpathSync(existing);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = resolve(existing, "..");
      if (parent === existing) break;
      missing.unshift(relative(parent, existing));
      existing = parent;
    }
  }
  const real = missing.length === 0 ? existing : join(existing, ...missing);
  const rel = relative(root, real);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`module path ${JSON.stringify(modulePath)} leaves the worktree`);
  }
  return dir;
}
