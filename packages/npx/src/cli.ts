/**
 * `sunset-shift scan <folder | owner/name | github url> [--json]`: the read-only scan of the night
 * crew as a standalone command. It changes nothing, sends nothing and needs no key.
 *
 * Exit codes are those of the scan: 0 finished, 1 the repository could not be read or cloned. A wrong
 * command line exits with 2.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appendEvent, type CrewEvent, type EnvSource, sunsetPath } from "@sunset-shift/core";
import type { Cloner } from "../../crew/src/scan-command.js";
import { runScanWired } from "../../crew/src/scan-wiring.js";

export const VERSION = "1.0.0";
export const EXIT_USAGE = 2;

export const USAGE = [
  "Usage: sunset-shift scan <folder | owner/name | https://github.com/owner/name> [--json]",
  "       sunset-shift --help",
  "       sunset-shift --version",
  "",
  "Nothing is changed or sent, and no key is needed.",
].join("\n");

export interface CliIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface CliHooks {
  env?: EnvSource;
  io?: CliIo;
  /** Replaces the CrewEvent sink of a failed command line; default `<SUNSET_HOME>/scan/events`. */
  emit?: (event: CrewEvent) => void;
  /** Replaces the shallow `git clone` of a GitHub name, for tests. */
  clone?: Cloner;
}

const stdio: CliIo = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
};

/** Records a usage failure as a CrewEvent; an event that cannot be written never hides the usage text. */
function usageFailure(message: string, env: EnvSource, hooks: CliHooks, io: CliIo): number {
  const now = new Date();
  const event: CrewEvent = {
    ts: now.toISOString(),
    epoch: now.toISOString().slice(0, 10),
    agent: "controller",
    kind: "npx_usage",
    data: { message },
  };
  try {
    if (hooks.emit === undefined) appendEvent(sunsetPath(["scan", "events"], env), event, env);
    else hooks.emit(event);
  } catch {
    // The usage text below is the answer; a lost event changes nothing for the user.
  }
  io.err(`${message}\n${USAGE}\n`);
  return EXIT_USAGE;
}

export async function main(argv: readonly string[], hooks: CliHooks = {}): Promise<number> {
  const env = hooks.env ?? process.env;
  const io = hooks.io ?? stdio;
  const [first, ...rest] = argv;
  if (first === undefined || first === "--help" || first === "-h") {
    io.out(`${USAGE}\n`);
    return 0;
  }
  if (first === "--version" || first === "-v") {
    io.out(`${VERSION}\n`);
    return 0;
  }
  if (first !== "scan") return usageFailure(`unknown command: ${first}`, env, hooks, io);
  let json = false;
  const repositories: string[] = [];
  for (const arg of rest) {
    if (arg === "--json") json = true;
    else if (arg.startsWith("-")) return usageFailure(`unknown option: ${arg}`, env, hooks, io);
    else repositories.push(arg);
  }
  const repository = repositories[0];
  if (repository === undefined || repositories.length !== 1) {
    return usageFailure("scan takes exactly one repository", env, hooks, io);
  }
  return await runScanWired({
    repository,
    json,
    env,
    out: io.out,
    err: io.err,
    standalone: true,
    ...(hooks.clone === undefined ? {} : { clone: hooks.clone }),
  });
}

/** True when this file is the program that node started; `npx` starts it through a symlink. */
function isEntry(): boolean {
  const started = process.argv[1];
  if (started === undefined) return false;
  try {
    return realpathSync(started) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  process.exitCode = await main(process.argv.slice(2));
}
