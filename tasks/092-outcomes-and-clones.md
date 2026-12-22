# 092: arm D reads the outcomes, and a large repository can be cloned

Two faults seen when arm D of the evaluation ran for the first time on the new sample.

1. `eval/arms/crew.ts` reads the outcomes from `<runsDir>/<date>/outcomes`. The night writes them
   below its state folder, `<SUNSET_HOME>/runs/<epoch>/outcomes` (`outcomeFile` in
   `packages/crew/src/night.ts`), so the arm never finds one, and since task 086 a normal parked
   module is called a machine fault. After a night that this arm ran, read them where the night
   wrote them; use the crew's own function for that folder, exported if needed, so both cannot drift
   apart. `--from-night` keeps reading what it reads today, and falls back to the state folder of
   that epoch when the runs folder holds none.
2. The Scout's `git clone` is stopped after 60 seconds (`ensureClone` in
   `packages/tools/src/git/worktree.ts` and the default time limit of its runner). A repository of
   145 MB needs longer, and then the whole repository is lost for the night: "no Scout report". Give
   a clone and a fetch a limit of ten minutes, and try a clone that failed for the network or the
   time limit once more after a short wait. Other git commands keep their limit. The partial folder
   is removed before the second try, as it is before the first.
3. A repository whose clone still fails is a machine fault of that repository, not a silent skip:
   the Morning Report and the log name it with the reason. If they do already, say where.
4. The clone's error text says that the time limit was reached when that was the reason.
5. Tests for each point, without network. Run the tests of the files you changed with
   `pnpm exec vitest run <files>`, then `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
