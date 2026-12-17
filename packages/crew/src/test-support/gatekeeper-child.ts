/**
 * Runs the Gatekeeper once against a file-backed fake GitHub and fake merge remote in `<dir>`.
 * With a second argument, the process sends itself SIGKILL right after that remote write
 * (`open_pull_request`, `merge` or `comment`). Prints the report as the last stdout line.
 */
import { join } from "node:path";
import { DEFAULT_GATES } from "@sunset-shift/core";
import { runMergeSaga } from "@sunset-shift/saga";
import { GithubClient } from "@sunset-shift/tools";
import { FilePrRemote } from "../../../saga/src/test-support/pr-remote.js";
import { FakeGithub } from "../../../tools/src/test-support/github-fake.js";
import { testSagaContext } from "../../../tools/src/test-support/saga-context.js";
import { gatekeep } from "../agents/gatekeeper.js";

const [dir = "", killAt] = process.argv.slice(2);
const die = (op: string) => {
  if (op === killAt) process.kill(process.pid, "SIGKILL");
  return false;
};
const fake = new FakeGithub(join(dir, "github.json"));
fake.killAfter = die;
const ctx = testSagaContext(dir);
const remote = new FilePrRemote(join(dir, "remote.json"), {
  onCall: (op, phase) => {
    if (phase === "after") die(op);
  },
});
const passed = { status: "passed" as const, detail: "ok" };
const report = await gatekeep(
  {
    ctx,
    github: new GithubClient({
      repo: "fork/repo",
      token: "t",
      fetch: fake.fetch,
      visibilityWindowMs: 200,
      pollIntervalMs: 20,
    }),
    gates: DEFAULT_GATES,
    sonar: async () => passed,
    gitar: async () => passed,
    challenge: async () => ({ ok: true, checks: [] }),
    releaseGate: async () => ({ consolidated: true, stage: "consolidated" }),
    merge: (m) =>
      runMergeSaga(ctx, { repo: "fork/repo", module: "core", baseBranch: "main", ...m }, remote, {
        visibilityWindowMs: 200,
        pollIntervalMs: 20,
      }),
    reattempt: async () => {},
  },
  {
    repo: "fork/repo",
    module: "core",
    patchHash: "p1",
    branch: "mig",
    base: "main",
    title: "Migrate core",
    body: "Migration of core.",
    patchSource: "worker",
    workerSessionId: "worker-session-1",
  },
);
ctx.close();
process.stdout.write(`${JSON.stringify(report)}\n`);
