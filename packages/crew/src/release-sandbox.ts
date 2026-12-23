/**
 * The release gate's Maven check in the build sandbox of the Challenger. The check starts
 * `env NAME=value.. mvn ..`; the sandbox must know the real program (`mvn`), not `env`, to mount its
 * installation read-only below the hidden home folder.
 */
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  buildSandbox,
  installationOf,
  interpreterOf,
  planSandbox,
  resolveProgram,
  type SandboxStatus,
  sandboxArgs,
} from "@sunset-shift/challenger";
import {
  type CommandResult,
  type CommandRunner,
  type EnvSource,
  runCommand,
  SYSTEM_PROGRAM_PATH,
  sunsetPath,
} from "@sunset-shift/core";

export interface SandboxedRunnerOptions {
  javaHome: string;
  env: EnvSource;
  /** Default `buildSandbox`. */
  find?: () => Promise<SandboxStatus>;
  /** Folders besides SUNSET_HOME a worktree may be in, for tests. */
  allowedRoots?: readonly string[];
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const REPO_FLAG = "-Dmaven.repo.local=";

const argValue = (args: readonly string[], name: string): string | undefined =>
  args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);

const real = (path: string): Promise<string> => realpath(path).catch(() => path);

/** Wraps a runner so that the command runs in the build sandbox when this machine has one. */
export function sandboxedRunner(
  options: SandboxedRunnerOptions,
  run: CommandRunner = runCommand,
): CommandRunner {
  return async (file, args, runOptions) => {
    const status = await (options.find ?? buildSandbox)();
    if (!status.active) return run(file, args, runOptions);

    let split = 0;
    while (split < args.length && ASSIGNMENT.test(args[split] ?? "")) split += 1;
    const assignments = args.slice(0, split);
    const name = args[split];
    const rest = args.slice(split + 1);
    const cwd = runOptions.cwd ?? process.cwd();
    const path = argValue(assignments, "PATH") ?? options.env.PATH ?? SYSTEM_PROGRAM_PATH;
    const resolved = name === undefined ? undefined : await resolveProgram(name, cwd, path);
    if (name === undefined || resolved === undefined) {
      const result: CommandResult = {
        exitCode: 127,
        stdout: `build sandbox: program not found: ${name ?? "(none)"}\n`,
        stderr: "",
        timedOut: false,
      };
      return result;
    }
    const interpreter = await interpreterOf(resolved);

    // A link below the hidden home folder is not visible inside: use the real JDK, as `buildEnv`.
    const realJdk = await real(options.javaHome);
    const jdkBin = join(options.javaHome, "bin");
    const mapped = assignments.map((a) => {
      if (a.startsWith("JAVA_HOME=")) return `JAVA_HOME=${realJdk}`;
      if (a.startsWith("PATH=")) {
        const [first, ...others] = a.slice("PATH=".length).split(":");
        return `PATH=${[first === jdkBin ? join(realJdk, "bin") : first, ...others].join(":")}`;
      }
      return a;
    });

    const localRepo =
      rest.find((a) => a.startsWith(REPO_FLAG))?.slice(REPO_FLAG.length) ??
      sunsetPath(["m2"], options.env);
    const runDir = argValue(assignments, "HOME") ?? sunsetPath(["release-gate-home"], options.env);

    // Errors, `SandboxRefusal` included, are thrown on: the build never runs outside the sandbox.
    const spec = await planSandbox({
      bwrap: status.command,
      program: file,
      args: [...mapped, resolved, ...rest],
      cwd,
      javaHome: options.javaHome,
      localRepo,
      runDir,
      path,
      env: options.env,
      ...(options.allowedRoots === undefined ? {} : { allowedRoots: options.allowedRoots }),
      readable: [
        installationOf(resolved),
        ...(interpreter === undefined ? [] : [installationOf(interpreter)]),
      ],
    });
    return run(status.command, sandboxArgs(spec), runOptions);
  };
}
