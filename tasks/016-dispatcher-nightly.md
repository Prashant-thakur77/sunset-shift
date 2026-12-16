# 016 Dispatcher and the nightly controller

Read `docs/plans/build.md` and the Omega recipes `40-*` and `41-*`. Depends on 003 to 015.

## Build, in `packages/crew`

1. `src/agents/dispatcher.ts`: read `config/roster.yml`, carried-over modules, budget and lessons. Order repositories by readiness and risk with a written formula, and log the score of each. A module starts only when everything it depends on is merged, or had nothing to migrate.
2. `src/night.ts`: the controller for one epoch, as an Omega workflow over `DurableRunController` and `DurableRunWorker`. One durable run per module, with a limit on parallel modules from `config/` (default 2, since each one runs Maven).
3. Each module ends as `merged`, `refused`, `parked` or `skipped`, always with a reason. No error ends a module without a state, and one repository's failure never stops another.
4. The night ends when there is no work left, at the hard budget stop, or at its end time. It stops at a checkpoint, writes what is carried over, and then calls the Clerk.
5. `sunset` command line: `night --epoch <date> [--repos a,b] [--compressed] [--chaos <seed>]`, `status`, `resume`. `--compressed` skips waiting for the start time and nothing else. No check can be switched off from the command line.
6. A heartbeat event every 60 seconds with the steps in progress, so that a gap in a long log can be explained.
7. A real crash of this process is recovered by starting it again with the same epoch. `scripts/supervise.sh` does this, with a limit on restarts per hour.

## Accepted when

- A night over three fixture repositories, with fake GitHub, SonarQube, Gitar and Tirion, gives one merged, one refused and one parked.
- The same night with a kill every few seconds gives the same end states and effects.
- The budget stop leaves modules carried over, and the next epoch starts with them.
- `scripts/real-night.sh` runs one real repository from `config/roster.yml`. It is not part of the unit tests.
