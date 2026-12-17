/**
 * Child process of the kill test: clones the repository given as the first argument under the name
 * given as the second, with `SUNSET_HOME` from its environment. The clone is slow on purpose: after
 * git has written the working copy into `<name>.partial` the process prints `cloning` and waits, so
 * the test can kill it with SIGKILL while the clone is not yet finished.
 */
import { createGitRunner, type GitRunner } from "../git/run.js";
import { ensureClone } from "../git/worktree.js";

const [origin, name] = process.argv.slice(2);
if (origin === undefined || name === undefined)
  throw new Error("usage: clone-child <origin> <name>");

const real = createGitRunner({ allowLocal: true });
const slow: GitRunner = async (call) => {
  const result = await real(call);
  if (call.args[0] === "clone") {
    process.stdout.write("cloning\n");
    // Keeps the process alive until it is killed; the rename into place never runs.
    await new Promise<never>(() => setInterval(() => undefined, 60_000));
  }
  return result;
};

await ensureClone({ name, url: origin }, { run: slow, emit: () => undefined });
process.stdout.write("done\n");
