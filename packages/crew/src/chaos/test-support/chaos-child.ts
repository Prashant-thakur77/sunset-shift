/**
 * One fixture night for the kill driver. Argument: a JSON config (see `ChildConfig`). The remote is
 * the fake HTTP one, run by the parent. Prints `point <repo>:<point>` at every step; at the point
 * named by `hold` it prints `held` and waits for the parent's SIGKILL. When `tirion` names a repo,
 * that module's migrator step runs the Tirion stand-in as a child process of this one. The last
 * stdout line is the night's result as JSON. Test support only: the product never loads this file.
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { remoteRead, remoteWrite } from "@sunset-shift/core/test-support";
import { runNight } from "../../night.js";
import { nightFixture } from "../../test-support/night.js";

export interface ChildConfig {
  home: string;
  port: number;
  /** `<repo>:<point>` to hold at until killed. */
  hold?: string;
  /** Test only, fake remote only: skip the gateway's reconcile step. */
  noReconcile?: boolean;
  /** Run the Tirion stand-in in this repo's migrator step; `hang` leaves it running until killed. */
  tirion?: { repo: string; hang: boolean };
}

const FAKE_TIRION = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../tools/src/tirion/test-support/fake-tirion.mjs",
);
/** The stand-in hangs for 20 s at most, so a worker still alive after a minute is a bug. */
const WORKER_TIMEOUT_MS = 60_000;

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function runWorker(config: ChildConfig, hang: boolean): Promise<void> {
  const worktree = join(config.home, "chaos-tirion", "worktrees", "w");
  mkdirSync(worktree, { recursive: true });
  const child = spawn(
    process.execPath,
    [FAKE_TIRION, "--prompt", hang ? "hang-after-header" : "patched", "--cd", worktree],
    { stdio: "ignore", timeout: WORKER_TIMEOUT_MS },
  );
  say(`tirion ${child.pid}`);
  return new Promise((done) => {
    child.once("exit", (code, signal) => {
      if (signal !== null || (hang && code !== 0)) {
        // The worker died under us: the crew gives up the night and is started again.
        say("tirion-died");
        process.exit(75);
      }
      done();
    });
  });
}

async function main(): Promise<void> {
  const config = JSON.parse(process.argv[2] ?? "{}") as ChildConfig;
  const { options, deps } = nightFixture({
    home: config.home,
    remote: {
      has: async (key) => (await remoteRead(config.port, key)) !== undefined,
      post: async (key) => {
        await remoteWrite(config.port, key, "gatekeeper");
      },
    },
    ...(config.noReconcile === true ? { skipReconcile: true } : {}),
    at: async (repo, point) => {
      const id = `${repo}:${point}`;
      say(`point ${id}`);
      if (config.hold === id) {
        say(`held ${id}`);
        // A timer keeps the process alive; only the parent's SIGKILL ends it.
        setInterval(() => undefined, 1_000);
        await new Promise<never>(() => undefined);
      }
    },
    ...(config.tirion === undefined
      ? {}
      : {
          onCodemod: async (repo: string) => {
            if (config.tirion?.repo === repo) await runWorker(config, config.tirion.hang);
          },
        }),
  });
  const result = await runNight(options, deps);
  say(JSON.stringify(result));
}

await main();
