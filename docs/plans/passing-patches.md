# Do patches that pass the benchmark still behave like the old program?

Written on 22 December 2026, 19:50 UTC, before the script existed and before anyone had looked at a
result.

MigrationBench accepts a patch when `mvn clean verify` passes on Java 17, the classes are built for
Java 17 and no test is lost. The crew asks for more before it merges: the same answers from the old
and the new classes, tests that still catch planted bugs, and an archive that can still be built. This
study measures how often that difference matters.

## Patches

All 11 patches of arms A and B that pass minimal migration on the fresh sample
([`eval-fresh-3-ABD.csv`](../../results/eval-fresh-3-ABD.csv)). None is left out and none is made again.

| Arm | Repositories |
| --- | --- |
| A, recipes alone | `npm-proxy-adapter`, `simulator-google-sheets`, `elasticsearch-langfield`, `conversation-kit`, `ph-css` |
| B, one Tirion run without the crew | `simulator-google-sheets`, `elasticsearch-langfield`, `ph-css`, `ph-xpath2`, `ciftools-java`, `sonar-auth-openshift` |

## Method

Each patch goes through the crew's Challenger as it is on `main` when the study starts, including the
control run of [#126](https://github.com/Prashant-thakur77/sunset-shift/pull/126), which tells a change
made by the JDK from a change made by the patch. The old side is the base commit on JDK 8, the new side
the patched commit on JDK 17. No model is called.

## What is counted

- A patch is refused when the Challenger refuses at least one of its modules.
- A patch is accepted when every module that could be judged is accepted, and at least one could be.
- A patch is not judged when no module could be, for example because no test runs on JDK 8. It is
  reported and never counted as refused.

Every refusal is then read by hand. If the Challenger is wrong, the refusal is reported as a false
alarm, with its cause, and still shown in the table.

The result is published whatever it is. If all 11 are accepted, the README says that on this sample the
extra checks found nothing the benchmark had missed.
