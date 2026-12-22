# Task 083: run every Maven build of a target repository in a file sandbox

Read `AGENTS.md` first. Do not commit. Do not edit docs.

The crew builds and tests code that a target repository, OpenRewrite or Tirion wrote, through `runMaven` in `packages/challenger/src/maven.ts`. The build gets an allow-listed environment without keys and a fresh `HOME`, but it runs with the full rights of the user: a test can read `/home/<user>/...`, including `.env` files, SSH keys and the crew's own state, and can write there. Gitar rates this as a security risk. Close it with `bwrap`, which the crew already uses to cut the network of the behaviour checks (`networkCutter` in `packages/challenger/src/jvm.ts`).

This was tried by hand on this machine with a real module, inside a systemd user unit, and works (5 seconds, same result as without; the project's `.env` does not exist inside):

```
bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --tmpfs $HOME
  --ro-bind <jdk> <jdk> --ro-bind <maven home> <maven home>
  --bind <worktree> <worktree> --bind <local repository> <local repository>
  --unshare-pid --unshare-ipc --die-with-parent --new-session --chdir <cwd> <mvn> ...
```

## What to build

- A module `packages/challenger/src/sandbox.ts` that turns a program, its arguments, a working directory and lists of readable and writable paths into the `bwrap` command, as an argument array. `runMaven` uses it for every run, online and offline.
- Hidden: the user's home folder (the real one, from `os.homedir()` or the passwd entry, not the build's `HOME`), `/tmp`, `/root`, and `SUNSET_HOME` wherever it is. Everything else is read-only.
- Writable: the root of the worktree that holds the working directory, the local repository, and this run's own directory (`withRunDir`). Readable: the JDK, the Maven installation (resolve symlinks of `command` or of `mvn` on `PATH`, then its installation folder), a second local repository named in `-Dmaven.repo.local.tail`, and the git data of the worktree. A worktree's `.git` is a file that names a folder in the clone: make that clone's `.git` readable, read-only, so that plugins which read the commit work.
- The order of the mounts matters: a path below a hidden folder must be mounted after the folder is hidden, and a parent before its child. Never mount a path that contains the home folder or `SUNSET_HOME` itself as writable. A path that is a symlink to somewhere else is resolved first; refuse a worktree that resolves outside `SUNSET_HOME` unless the caller's temporary test folder is used.
- Online runs (the codemod, `dependency:go-offline`) need name resolution: `/etc/resolv.conf` may point below `/run/systemd/resolve`, so leave `/run` readable or mount that folder, but hide `/run/user/<uid>` (it holds the session bus and sockets). `SSH_AUTH_SOCK` and `DBUS_SESSION_BUS_ADDRESS` are not in the environment already; keep it so.
- The network is not cut by this task: earlier recordings of old test results were made with the network open, and a changed rule would make old and new results differ. Say so in the module's comment.
- When `bwrap` is missing or cannot start (probe it once in the process, as `networkCutter` does), builds run as they do today and the crew says so once for each night: an event `build_sandbox` with `{ active: false, reason }` and a plain-log line; with the sandbox, `{ active: true }`. The setting `SUNSET_REQUIRE_SANDBOX=1` makes a missing sandbox an error at the start of a night, before any work. Add it to `.env.example`.
- The time limit still ends everything: killing the process group must end the whole process namespace. Test it with a child that ignores SIGTERM and starts a grandchild.
- `outputTail`, exit codes, report collection, test counts and the machine-fault detection stay as they are. A `bwrap` start failure is a machine fault, never a finding about the module.
- Look for other places that run a target's code or build outside `runMaven` (PIT, JaCoCo, Gradle if any, javac) and list them in the final text; route those that already go through `runMaven` and leave the rest.

## Tests

Pure tests for the argument list (order, hidden paths, spaces in paths, symlinks, refusals). Tests that really start `bwrap` run only where it works and are skipped with a clear name elsewhere: a program inside cannot read a file in the real home, cannot see `SUNSET_HOME/approvals`, cannot write outside the three writable places, can write in the worktree, can read the commit with `git -C <worktree> rev-parse HEAD`. No network in tests.

Then run two real builds on this machine and give their times with and without the sandbox in the final text: `packages/challenger/fixtures/java8-module` with JDK 8 (offline, local repository `~/.cache/sunset-shift/m2`).

Run `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run --maxWorkers=4 packages/challenger packages/crew packages/core`, and the Java tests with `JAVA8_HOME`, `JAVA17_HOME` and `JAVA21_HOME` set (`pnpm exec vitest run --config vitest.java.config.ts`). New code has at least 80% line coverage.
