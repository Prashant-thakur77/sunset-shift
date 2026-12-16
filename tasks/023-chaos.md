# 023 Chaos and the judge's kill test

Read `docs/plans/build.md`. Depends on 016. This is what judges run, so it has to work on a clean machine with Node and pnpm only.

## Build

1. `scripts/judge-kill.sh [--seed N]`: start the crew on the built-in fixtures with a local fake remote, SIGKILL the whole process group at a random moment, start it again, and print:

   ```
   killed at        <step> (<time>)
   steps finished before the kill   N
   steps read from the journal      N
   step resumed                     <step>
   repeated side effects            N
   ```
   Exit 1 if the last number is not 0. The number comes from the remote's own request log, not from the crew's. Prints that the remote and Tirion are local stand-ins. No keys or network, and under two minutes.
2. `scripts/judge-kill.sh --live`: the same on one real repository with real services, for people with keys.
3. `scripts/chaos-soak.sh --kills N [--seed N]`: random kills of the crew, of one agent, and of the Tirion worker. One line per kill in `results/chaos.csv`: number, seed, target, step, moment (before, during or after the write), seconds to recover, repeated effects, lost modules. The seed makes a run repeatable.
4. `--chaos <seed>` for the nightly run: a separate process kills on a schedule derived from the seed and writes its own log, so that each kill can be compared with the crew's log.
5. A control run, `--without-reconcile`, to show what the gateway prevents. It is available only with the fake remote, and its results go to a separate file.

## Accepted when

- 100 kills in a row with the fake remote give no repeated effect and no lost module.
- The control run does produce repeated effects. If it does not, the test is not testing anything, and that must be fixed first.
- CI runs ten kills on every pull request.
- It works from a clean clone in a path that contains a space.
