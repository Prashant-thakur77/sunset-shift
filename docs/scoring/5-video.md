# Demo video (10 points)

> Clear in 3 minutes or less, showing both tools and the pull-the-plug test.

Judged by WeMakeDevs. Source: the [event page](https://www.wemakedevs.org/hackathons/nightshift). Two more passages say what
the film has to contain. From the list of what to submit:

> A demo video of 3 minutes or less. It should show Tirion building your project, your agents at work, and the
> pull-the-plug test.

From the [rules](https://www.wemakedevs.org/hackathons/nightshift/rules):

> Your demo video must be 3 minutes or less and show Tirion, the agents running and the pull-the-plug test.

There are two cuts from the same scenes: one under 3 minutes, which meets this rule, and a longer one of up to 4 minutes with
more on each tool. Both show Tirion at work on this repository, SonarQube refusing a change, the Omega crew
during a real night, and a kill with its restart. Every figure on screen comes from a file in this repository.

## What each part shows, and what proves it

| Part | What it must show | What proves it |
| --- | --- | --- |
| Opening and problem | Java 8 code that keeps running because nobody has a free week for the upgrade | [why-it-matters.md](../why-it-matters.md) |
| Tirion building the project | A Tirion run on a real task file, and the count of runs | [tirion-runs.md](../tirion-runs.md), [tasks/](../../tasks/) |
| SonarQube's gate refusing | A pull request with a failed gate, the finding, and the fix that passes | [EVIDENCE.md](../EVIDENCE.md), [#59](https://github.com/Prashant-thakur77/sunset-shift/pull/59) |
| How the system works | One module's way through the eight stations, and the question it asks on Discord before the first merge | [How a night works](../../README.md#how-a-night-works), [the message](../../README.md#it-reports-to-discord) |
| The Omega crew at work | Roles handing a module to each other in the night's log | [night-shift.log](../../runs/2026-12-22/night-shift.log), [omega-map.md](../omega-map.md) |
| Gitar's finding | The endless loop that 86 passing tests did not show | [mapper#1](https://github.com/sunset-shift-fleet/mapper/pull/1), [journal](../build-journal.md#what-the-checks-caught) |
| Pull-the-plug test | The kill in the middle of a job, the restart, and `repeated side effects 0` | [JUDGES.md](../../JUDGES.md), [chaos.csv](../../results/chaos.csv) |
| Results | 7 h 07 min without a restart, 23 repositories merged that night, and what was refused | [journal](../build-journal.md#fleet-night-22-december-2026-utc), [merged-sonar.csv](../../results/merged-sonar.csv) |
| Morning report | The report of that night as it arrived in Discord, with what needs a person and what went wrong | [the report](https://sunset-shift.prashantthakur.dev/reports/2026-12-22/), [report.html](../../runs/2026-12-22/report.html) |

## How it answers the criterion

| What it asks | Where it is |
| --- | --- |
| 3 minutes or less | The shorter cut |
| Both tools | Tirion in the parts on the build and on the refusal, Omega in the crew and the pull-the-plug parts |
| The pull-the-plug test | Its own part, with the kill, the restart and the count of repeated writes |
| The morning report, for the bonus | The last part before the close |

## Check it yourself

The kill in the film is a command you can run. The seed fixes where it lands, so a second run with the same seed kills at
the same point:

```sh
scripts/judge-kill.sh --seed 12
```

The figures of the night can be recomputed from the stored files:

```sh
pnpm night:stats --runs-dir runs --epoch 2026-12-22
```

## Where it falls short

- Seven hours do not fit in three minutes. The film can show moments of the night, and the whole of it is only in the
  [log](../../runs/2026-12-22/night-shift.log).
- The kill runs against local stand-ins for GitHub and Tirion, so that anyone can repeat it without keys. The long night
  had no crash to show.
- Three minutes leave little room for the refused and parked modules, and there were far more of them than merged ones. The
  [journal](../build-journal.md#what-the-crew-got-wrong) names the faults one by one.

## What more time and model credit would have changed

A kill during a real night, with real Tirion sessions, would have been the better scene. It needs a night and the model
credit for it, and the credit ran out on 22 December.

## What comes next

1. Record a kill and restart on a real repository with `scripts/judge-kill.sh --live`.
2. Record a longer walk through one module, from the first refusal to the merge, for teams that want to try the crew.
