# Would a real team leave this running? (20 points)

> The chore is a real one, and the work your agents do can be trusted.

Judged by WeMakeDevs. Source: the [event page](https://www.wemakedevs.org/hackathons/nightshift).

The chore is moving Java 8 services to Java 17: wide, dull work that teams put off every quarter. The crew has merged
62 migrations into 61 public repositories, each after every check that applies had accepted the same commit. A
team can leave it running because it stops when it is unsure: the first merge into a repository waits for a yes, and
a patch that fails a check is not merged.

## What we did

| What it asks | What we did | Proof you can open |
| --- | --- | --- |
| A real chore | 156 public Java 8 repositories, none written for this project | [the fleet](https://github.com/sunset-shift-fleet) |
| Work that can be trusted | SonarQube, Gitar, the frozen tests, the behaviour checks and a last test run accept the same commit | [What decides a merge](../../README.md#what-decides-a-merge) |
| It cannot cheat | The old tests are frozen. Eleven cheat patches are each refused with the right reason | [the table](../../README.md#cheat-patches-the-challenger-refuses) |
| It still works after the merge | 12,046 calls to the old and the new build of the night's 23 migrations: 19 repositories answer the same, 2 differ, 2 have nothing to call | [recheck.csv](../../results/recheck.csv) |
| It asks first, where you already are | 79 approval requests and 5 morning reports posted to Discord over the stored runs, and a Discord error that did not stop the night | [the messages](../../README.md#it-reports-to-discord) |
| It cannot overspend | With no cap set, the crew refuses to start. New modules stop at 80% of the cap. The long night spent $65.36 of $250 | [report.txt](../../runs/2026-12-22/report.txt) |
| It survives a crash | 200 forced kills, nothing sent twice. Two real restarts on GitHub, with five modules picked up from their checkpoints | [chaos.csv](../../results/chaos.csv), [the restarts](../chaos.md#two-real-restarts) |

On [apollo#1](https://github.com/sunset-shift-fleet/apollo/pull/1) all 466 tests passed, but the patch told a dependency
check to ignore two libraries. The rule that checks are never weakened refused it.

## Check it yourself

See what a night would do with a repository of yours. It needs no key:

```sh
pnpm sunset scan <folder, owner/name or https://github.com/owner/name>
```

Compare a merged migration with the version before it. This needs JDK 8 and 17 and Maven:

```sh
pnpm sunset recheck <owner/name> --base <sha before> --head <merged sha>
```

## Where we fall short today

- Eleven patches of the long night passed every automatic check and were broken when the programs were run. The
  approval step stopped them, and that step was the coding assistant named in the README, for the owner, outside the
  crew. A team that approves without running the program would have merged them.
- That night the behaviour check compared nothing in 15 of the 23 merged repositories and still read as passed. It looked
  at the parent module, which has no classes. [#132](https://github.com/Prashant-thakur77/sunset-shift/pull/132) fixed it,
  and `recheck` was then run on all 23.
- Most of what the eleven patches showed is a check now ([#135](https://github.com/Prashant-thakur77/sunset-shift/pull/135),
  [#136](https://github.com/Prashant-thakur77/sunset-shift/pull/136),
  [#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141)). A program that needs a database still stops at the
  same place on both Java versions, so its start stays unchecked. The approval request says so.
- The crew runs the tests a default build runs. On
  [simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) that left out 24
  integration tests, and all 24 failed on Java 17. Gitar's review held the patch back.
- It finishes little. On a fresh sample of MigrationBench it had 2 of 19 repositories ready, where recipes alone passed 5
  of 19 and one Tirion run 6 of 18 ([results](../../results/eval-fresh-3-ABD.csv)). It asks for more than the benchmark
  does.
- On the long night 409 modules were parked, a good part of them through
  [the crew's own faults](../build-journal.md#what-the-crew-got-wrong).
- The fleet is made of forks we set up. The record here holds no run by an outside team.

## What more time and model credit would have changed

The benchmark samples are small, 30 and 20 repositories, so the figures are a first reading. The API credit ran out on
22 December, and the last two repositories of the crew's arm ran on a Claude plan. More credit would pay for a larger
sample that no fix has been shaped by. More nights would show whether the new checks hold on code the crew has never seen.

## What comes next

1. A check that notices when a default build skips some of a project's tests.
2. Start a database or message broker beside the program, so the start check covers services that need one.
3. Start the services of one project together. Seven that need each other stop at once when started alone, so the check
   cannot judge them today.
4. A trial with one team, on its own repositories and with its own reviewers giving the yes.

Why the chore matters: [why-it-matters.md](../why-it-matters.md). How this compares with doing it by hand or with recipes:
[how-it-differs.md](../how-it-differs.md). The external review: [Gitar](../sponsors/gitar.md).
