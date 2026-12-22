# Task 071: Cut the Challenger's network with bubblewrap where `unshare` may not

The behaviour checks run the migrated code (golden inputs and fuzzing) with the network cut by
`unshare --net --map-root-user` (`packages/challenger/src/jvm.ts`). On Ubuntu with
`kernel.apparmor_restrict_unprivileged_userns=1` that works in some shells and fails under a systemd user unit, where
nights run: every check of the 21 December night says `the network was not cut (unshare --net is not available
here)`. `bwrap` is allowed there by its own AppArmor profile; this was tried on this machine under
`systemd-run --user`: `bwrap --dev-bind / / --unshare-net --die-with-parent <command>` starts, and a connection from
inside fails with "Network is unreachable".

In `packages/challenger/src/jvm.ts`:

1. Replace `canCutNetwork` with `networkCutter(): Promise<{ name: "unshare" | "bwrap"; command: string; args: string[] } | undefined>`,
   found once per process: probe `unshare` first, as today, then `bwrap` with the arguments above. A probe is a
   command that starts and ends at once, with today's limits. Both are found through `systemProgram` (extend it the way it
   is meant to be extended if it has a list). No shell, arguments as an array.
2. The harness runs as `<cutter> … java …`. The kill at the time limit must also end the JVM: check that with
   `bwrap --die-with-parent` (the harness is killed with `SIGKILL` on its parent), with a test that uses a small
   stand-in or skips when `bwrap` is missing.
3. The note for a check that could not be cut says `the network was not cut (neither unshare nor bwrap may do it
   here)`. When it was cut, `HarnessResult.isolated` stays true whichever tool did it.
4. A baseline recorded without the cut is still valid; do not record it again.

Tests with injected probes: unshare works; unshare fails and bwrap works; neither. Record the finding in
`docs/deviations.md` in one row in the style of the others, and correct any line of the docs that says the network
cannot be cut on this machine.

Run `pnpm lint`, `pnpm typecheck` and `pnpm exec vitest run packages/challenger packages/core`.
