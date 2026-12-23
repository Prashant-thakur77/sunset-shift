# Task 209: Run the last gate's tests in the file sandbox

No command may take more than 90 seconds. Run only the neighbouring tests:
`pnpm vitest run packages/crew/src/wiring-gates.test.ts packages/crew/src/release-sandbox.test.ts`

## Why

Every Maven build of a target repository runs in the file sandbox of `packages/challenger/src/sandbox.ts`
(read-only file system, home folder and `/tmp` hidden). One does not: `releaseChecks` in
`packages/crew/src/wiring-gates.ts` starts plain `env ... mvn test`, so the repository's code can read the
user's home folder there.

## What to build

New file `packages/crew/src/release-sandbox.ts`:

```ts
/** Wraps a runner so that the command runs in the build sandbox when this machine has one. */
export function sandboxedRunner(options: {
  javaHome: string;
  env: EnvSource;
  /** Default `buildSandbox`. */
  find?: () => Promise<SandboxStatus>;
  /** Folders besides SUNSET_HOME a worktree may be in, for tests. */
  allowedRoots?: readonly string[];
}, run?: CommandRunner): CommandRunner
```

- `CommandRunner` and the default `runCommand` are the ones `knownFailureRunner` in `wiring-gates.ts` uses.
- Sandbox not active: call `run(file, args, options)` unchanged.
- Active: build the spec with `planSandbox` and the arguments with `sandboxArgs` (both exported by the challenger
  package), then `run(status.command, sandboxArgs(spec), options)`. The wrapped runner keeps the time limit, the
  output limit and the result.
- The command of the check is `/usr/bin/env JAVA_HOME=.. PATH=.. HOME=.. mvn ...`. Its program is `env`, but the
  sandbox must mount Maven's installation read-only. So look up the first argument after the leading
  `NAME=value` arguments: it is the real program. Resolve it with `resolveProgram(name, cwd, path)`, where `path` is the
  value of the leading `PATH=` argument (or of `options.env.PATH`), and pass `program: "/usr/bin/env"`-equivalent
  (`file`) with `readable: [installationOf(<resolved program>), and installationOf(interpreterOf(..)) when there is one]`.
  In the arguments given to the sandbox replace the bare program name by its resolved path, because a name on `PATH`
  may go through a link below the hidden home folder. Also replace `JAVA_HOME` and the first `PATH` entry by the
  real path of the JDK (`realpath`), for the same reason: `buildEnv` in `packages/challenger/src/maven.ts` does it so.
  A program that cannot be found: call nothing, return a result with exit code 127 in the shape `CommandRunner`
  returns and one line in `stdout` that names the program.
- `localRepo` is the value of the argument `-Dmaven.repo.local=`, else `sunsetPath(["m2"], env)`. `runDir` is the
  value of the leading `HOME=` argument (it must be writable; it is `<SUNSET_HOME>/release-gate-home`). `cwd` is
  `options.cwd`.
- The build may write to `/tmp` inside the sandbox: it is an empty tmpfs there. Nothing else is needed.
- A `SandboxRefusal` or another error from `planSandbox` is thrown on: the gate fails, it never runs the build outside.

`wiring-gates.ts`:

- `workerReleaseGate` uses `sandboxedRunner({ javaHome, env })` around `options.runCheck` when that is given is NOT
  wanted: a given `runCheck` (tests) is used as it is. When it is absent the gate gets
  `runCheck: sandboxedRunner({...})`, also inside `knownFailureRunner(known, emit, ...)`.
- `releaseChecks` adds `-Drat.skip=true` right after `--no-transfer-progress`, as `runMaven` does, for the same reason
  (a file of the crew's setup is not a licence fault of the module). Update the tests that hold the arguments.
- Update the comment of `releaseChecks`.

Tests (no network, no real Maven, no real bwrap: pass `find` and a fake `run`): not active passes through; active
starts `bwrap` with `--ro-bind / /`, hides the home folder, has the worktree, local repository and gate home writable,
the Maven folder readable, and the resolved Maven path in the arguments; a missing program gives exit code 127 and
no call; a plan that is refused throws and there is no call; the timeout and cwd options reach the wrapped
runner; `workerReleaseGate` without `runCheck` hands the gate a runner and with one hands that one over.

Use temporary folders under `SUNSET_HOME` of the test environment as the neighbouring tests do. New code needs at least
80% line coverage. Run `pnpm exec biome check` on the changed files at the end. Change nothing else.
