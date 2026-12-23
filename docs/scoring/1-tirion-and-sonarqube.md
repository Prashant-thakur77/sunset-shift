# How well you used Tirion and SonarQube (25 points)

> Tirion is central to how the project was built, SonarQube issues are found and fixed where you can see it, and
> the quality gate passes on real code, not on a nearly empty repo.

Judged by Sonar. Source: the [event page](https://www.wemakedevs.org/hackathons/nightshift).

Tirion wrote the crew's code, one task file at a time, and every run is logged with its session id and cost.
SonarQube Cloud scanned the pull requests, refused some of them, and the fixes are commits you can open. The gate on
`main` passes on about 56,700 lines with 92.3% coverage, and it was never changed.

## What we did

| What it asks | What we did | Proof you can open |
| --- | --- | --- |
| Tirion is central to the build | 493 runs in 390 sessions, $303.19 by Tirion's own estimate, failed runs included. They worked from {{TASKS}} task files | [tirion-runs.md](../tirion-runs.md), [tasks/](../../tasks/) |
| Issues found | SonarQube's gate failed 15 of our pull requests before they merged | [EVIDENCE.md](../EVIDENCE.md), read from GitHub's check runs |
| Issues fixed where you can see it | Each row of that table links the pull request, the Tirion fix runs where there were any, and the commits after the stop | [EVIDENCE.md](../EVIDENCE.md) |
| The gate passes on real code | Gate passed, 92.3% coverage, 0 bugs, 0 vulnerabilities, about 56,700 lines on 23 December | [SonarQube Cloud project](https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift) |
| The same gate on the migrated code | Passed on 56 of the 56 migrations read, with 0 new issues in 902 new lines | [merged-sonar.csv](../../results/merged-sonar.csv) |

## Three refusals worth opening

- [#60](https://github.com/Prashant-thakur77/sunset-shift/pull/60): the gate gave security rating C, because a file path
  was built from command-line arguments. It took four rounds. In the end the folder name is rebuilt from the parsed
  year, month and day. Nothing was suppressed.
- [#59](https://github.com/Prashant-thakur77/sunset-shift/pull/59): 3.2% duplicated new lines, where the limit is 3%. Two
  functions repeated the same commit step. They now share one method, and duplication is 0.0%.
- [#91](https://github.com/Prashant-thakur77/sunset-shift/pull/91): a vulnerability in the script that draws the benchmark
  sample. The path no longer comes from the command line.

The [journal](../build-journal.md) has the finding and the fix for each.

## Check it yourself

Open the [project page](https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift) for the gate. For the
build, pick any row of [tirion-runs.md](../tirion-runs.md), open its task file, then the pull request in the journal.
To run the project's own checks:

```sh
pnpm lint && pnpm typecheck && pnpm test:coverage && pnpm build
```

## Where we fall short today

- The last commit of [#102](https://github.com/Prashant-thakur77/sunset-shift/pull/102) was never scanned by itself. Its
  CI run failed twice at the test step, and the commit reached `main` inside #103, which passed the gate.
- Vortex, SonarQube's checks inside Tirion, is wired in but not available for this organisation. The organisers
  confirmed that the event does not need it. The gate therefore speaks only after a push, not while Tirion writes.
- Of the 15 pull requests SonarQube stopped, 8 have a Tirion fix run matched to them in the evidence table. The others
  show commits after the stop, without a matched run.
- Tirion did not plan its own work. The task files, these docs and the website came from the coding assistant named
  in the [README](../../README.md#tools-and-models-used-to-build-it).

## What more time and model credit would have changed

The API credit ran out on 22 December. [#125](https://github.com/Prashant-thakur77/sunset-shift/pull/125) moved the crew
to a Claude plan that same day, so building went on, but the plan's usage limit is shared with everything else that
runs on it. A plan bills no single run, so the costs since then are Tirion's estimates. With more
credit we would have given each change a second Tirion session that reads the diff before the push. The gate and Gitar
would then have had less to find.

## What comes next

1. Turn Vortex on as soon as the organisation has it. The code already asks for it before each run.
2. Record the Tirion session id in the pull request itself, so no fix has to be matched afterwards.
3. Build the Node and Python packs from their [task file](../../tasks/022-node-python-packs.md), under the same gate.

More on each tool: [Tirion](../sponsors/tirion.md), [SonarQube](../sponsors/sonarqube.md).
