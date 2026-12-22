/**
 * One characterization in a child process, for the kill test. Arguments: base dir, mode.
 * `die-in-capture` sends SIGKILL in the middle of the capture, `die-before-record` after the
 * manifest file is renamed and before the memory write, `normal` runs to the end. The result goes
 * to stdout as one JSON line.
 */
import { join } from "node:path";
import { createManifestMemory } from "@sunset-shift/core";
import { characterize } from "../agents/characterizer.js";
import { fakeManifest, fakeMaven } from "./characterizer.js";

const [base, mode = "normal"] = process.argv.slice(2);
if (base === undefined) throw new Error("usage: characterizer-child <base dir> [mode]");
const memory = createManifestMemory(join(base, "memory.json"));
const kill = (): never => {
  process.kill(process.pid, "SIGKILL");
  throw new Error("unreachable");
};
const result = await characterize(
  { name: "acme-shop", path: join(base, "repo"), baseCommit: "c".repeat(40) },
  { id: "com.acme:core", path: "." },
  {
    epoch: "e1",
    runDir: join(base, "runs", "e1"),
    emit: () => undefined,
    memory:
      mode === "die-before-record" ? { get: (k) => memory.get(k), putFirst: () => kill() } : memory,
    javaHome: "/jdk8",
    targetClassVersion: 61,
    runner: fakeMaven({ coverage: () => ({ covered: 9, missed: 1 }), calls: [] }),
    // A fixed checkout whose HEAD is the base commit; the real worktree is tested elsewhere.
    checkout: async () => join(base, "repo"),
    headOf: async () => "c".repeat(40),
    capture: async () => {
      if (mode === "die-in-capture") kill();
      return fakeManifest("child");
    },
  },
);
process.stdout.write(
  `${JSON.stringify({ state: result.state, hash: "hash" in result ? result.hash : null })}\n`,
);
