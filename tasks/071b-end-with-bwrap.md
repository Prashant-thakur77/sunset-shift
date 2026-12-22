# Task 071b: End the program with bwrap

Task 071 is in this clone, uncommitted. Its test "also ends the program under bwrap --die-with-parent"
was skipped in your sandbox. Run under `systemd-run --user`, where nights run, it fails: after the SIGKILL
at the time limit the program below `bwrap` goes on running.

Measured on this machine under `systemd-run --user`:

- `bwrap --dev-bind / / --unshare-net --die-with-parent sleep N`, then `kill -9` of bwrap: sleep survives.
- `bwrap --dev-bind / / --unshare-net --unshare-pid --proc /proc --die-with-parent sleep N`, then the same
  kill: sleep is gone. The network is cut ("Network is unreachable") and a Java 17 `java -Xmx512m -version`
  starts in 0.08 s with these arguments.

Change:

1. The `bwrap` arguments in `packages/challenger/src/jvm.ts` are
   `--dev-bind / / --unshare-net --unshare-pid --proc /proc --die-with-parent`. Correct the comments that say
   what ends the JVM: the process namespace ends with bwrap's first process.
2. The test: inside a process namespace `$$` is the namespace's own number, not the host's, so the test
   may not look for that number on the host. Let the stand-in be found another way: for example it appends to
   a file every 50 ms, and the test shows that the file stops growing after the kill. It must not pass when the
   stand-in never started.
3. The row in `docs/deviations.md` names the new arguments and why the process namespace is needed.

Run `pnpm lint`, `pnpm typecheck` and the tests of `packages/challenger`. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file.
