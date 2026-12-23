# What is original, and the morning report (bonus)

The scorecard has no points for creativity. The nearest thing is the bonus for the report:

> Judged separately by WeMakeDevs. We look for a report that's clear, useful, honest about what went wrong and fun
> to read.

The Prizes section adds:

> Keep it short and honest. A report that admits what went wrong beats one that only shows the wins.

Source: the [event page](https://www.wemakedevs.org/hackathons/nightshift).

The idea is a night shift whose main skill is saying no: one agent writes, and everything around it looks for a reason to
refuse the patch. The report follows from that: it opens with what needs you and has a section for what went wrong.

## What is original in the idea and the design

| Idea | Why it is there | Proof you can open |
| --- | --- | --- |
| Record the old program before touching it | Tests say what somebody once thought to check. The crew also calls the old code on Java 8 and holds the new code to its answers | [recheck.csv](../../results/recheck.csv) |
| Ask who caused a difference | When old and new answers differ, the old classes run on Java 17 too. This tells a change by the patch from a change by the JDK | [#126](https://github.com/Prashant-thakur77/sunset-shift/pull/126) |
| A crash test that must be able to fail | The control run switches the protection off and has to produce duplicates. If it does not, the script fails | [chaos-control.csv](../../results/chaos-control.csv) |
| Judge patches that a benchmark accepts | 11 accepted patches went through the crew's checks. Of the 7 that could be judged, 2 have a green build and an application that does not start | [results](../../results/passing-patches-fresh-3-ABD.csv), [plan written first](../plans/passing-patches.md) |
| A refusal becomes the next task | A written "no" goes to Tirion in the same run. [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1) came back two minutes later with the missing line | [#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141) |
| The night as a station board | One line per repository, one lamp per module, nine stations from the yard to main | [Night Control](https://night.prashantthakur.dev), [#96](https://github.com/Prashant-thakur77/sunset-shift/pull/96) |

## The morning report

This is how the report of 22 December opens:

> Good morning. While you slept (22:02 to 05:10 UTC; scouting from 19:38), the crew moved 23 of 600 modules to Java 17,
> and 65 things went wrong, see below.

| What it asks | What the report does |
| --- | --- |
| Clear | A verdict first, then "Needs you", then the night in five lines |
| Useful | Groups modules by cause, and says what to do, how many others wait for it and how long it has waited |
| Honest about what went wrong | Names its own weakest result: 11 of 20 refusals had no evidence attached |
| Waiting when you wake up | Posted by the crew at 05:10 UTC as a [GitHub issue](https://github.com/sunset-shift-fleet/night-reports/issues/4) and as a short message on Discord |

This is the message as it arrived in Discord:

![The morning report of 22 December in Discord](../img/discord-report.png)

Earlier reports made it better. The one for 21 December showed estimates as money spent and did not say that the fault was
the crew's own. [#88](https://github.com/Prashant-thakur77/sunset-shift/pull/88) and
[#120](https://github.com/Prashant-thakur77/sunset-shift/pull/120) repaired that.

## Check it yourself

Read [the report on the website](https://sunset-shift.prashantthakur.dev/reports/2026-12-22/) or as
[an issue](https://github.com/sunset-shift-fleet/night-reports/issues/4), then compare it with the
[log](../../runs/2026-12-22/night-shift.log). To check the stored files against their checksums:

```sh
pnpm night:stats --runs-dir runs --epoch 2026-12-22 --verify
```

## Where we fall short today

- The full report is too long. The text version of that night has 582 lines. The Discord message is the short one.
- "65 things went wrong" is a poor count. 58 of them are the same line, that Vortex is not enabled, once for each time it
  was skipped.
- "The night in five lines" spends two of its five on the same refused module. The best stories of that night, `para` and
  `mapper`, are not in it.
- It is plain more than it is fun.

## What more time and model credit would have changed

The report's wording is built from the night's records, and a model may write only a summary line. That keeps it true
and a little dry. With more credit the Clerk could draft the five lines from the whole log and have every sentence checked
against an event before it is printed.

## What comes next

1. Count a repeated cause once, so the number of things that went wrong means something.
2. Pick the five lines by what a reader would retell: a loop found, a cheat refused, a patch that came back right.
3. Attach evidence to every refusal, and fail the night's own check when one has none.
4. Put the station board of the night at the top of the report.

More: [why-it-matters.md](../why-it-matters.md), [how-it-differs.md](../how-it-differs.md), [six-days.md](../six-days.md).
