# Six days of work

The repository was created on 16 December 2026 at 21:58 UTC. This page covers what was built from then to the
deadline day, 23 December: two hours on the first evening, six full days (17 to 22 December) and the last day.
In that time an empty folder became a crew that ran a night of 7 h 07 min without a restart and merged Java 17
migrations into our forks of 23 public repositories. Two full nights before that one merged nothing, and this page says why.

All dates and times are UTC. The details of every pull request are in the [build journal](build-journal.md).

## Work in numbers

| What | Figure | Source |
| --- | --- | --- |
| Pull requests merged | 144 | [pull requests](https://github.com/Prashant-thakur77/sunset-shift/pulls?q=is%3Apr+is%3Amerged) |
| Tirion runs that wrote the code | 493 in 390 sessions, $303.19 by Tirion's own estimate, failed runs included | [tirion-runs.md](tirion-runs.md) |
| Commits | 800 | [history](https://github.com/Prashant-thakur77/sunset-shift/commits/main) |
| Task files Tirion worked from | 241 | [`tasks/`](../tasks/) |
| Tests in the suite | 3,081 | [tests.md](tests.md) |
| Full-fleet nights | 3: 20, 21 and 22 December | [`runs/`](../runs/README.md) |
| Modules started in those nights | 265: 47, 60 and 158 | [journal](build-journal.md#fleet-night-22-december-2026-utc), one entry per night |
| Patches refused in the third night | 155 attempts: 72 before a pull request, 83 on one | [journal](build-journal.md#fleet-night-22-december-2026-utc) |
| Migrations merged | 62, in 61 repositories | [list in the README](../README.md#what-it-has-merged) |
| Pull requests stopped while building the crew | 15 by SonarQube's gate and 15 by CI, of the 144 read. Gitar raised findings on 92 | [EVIDENCE.md](EVIDENCE.md) |
| Review findings fixed | 144 journal rows with Gitar as the source have the result "Fixed", "Replaced" or "Removed". One row can hold several findings | [build-journal.md](build-journal.md) |
| Forced kills in the chaos test | 200, with 0 repeated writes and 0 lost modules | [`chaos.csv`](../results/chaos.csv) |
| Benchmark repositories drawn | 50 in two samples, 48 of them scored | [heldout](../results/eval-heldout-1-ABD.csv), [fresh](../results/eval-fresh-3-ABD.csv) |
| Problems in the tools themselves, written up for their teams | Omega's memory gate, which rewrites about 1 in 580 random ids, and a dozen smaller ones | [tool-notes.md](tool-notes.md) |

## 16 December, the last two hours

The build plan and the first task files came first, then Tirion's first runs: 29 before midnight. The workspace,
the pre-flight checks and the durable core were merged by 23:57
([#1](https://github.com/Prashant-thakur77/sunset-shift/pull/1),
[#2](https://github.com/Prashant-thakur77/sunset-shift/pull/2),
[#3](https://github.com/Prashant-thakur77/sunset-shift/pull/3)).

SonarQube refused the very first pull request, for a sort without a compare function. It also stopped #3 at
67.5% coverage. The helper programs of the kill test had been counted as product code; they were listed as test
sources, and the gate stayed as it was.

## 17 December: the crew's parts

22 pull requests and 125 Tirion runs. The [merge
saga](https://github.com/Prashant-thakur77/sunset-shift/pull/5), the [frozen
tests](https://github.com/Prashant-thakur77/sunset-shift/pull/6), the [supervised Tirion
worker](https://github.com/Prashant-thakur77/sunset-shift/pull/8), the [behaviour
checks](https://github.com/Prashant-thakur77/sunset-shift/pull/10), the
[Gatekeeper](https://github.com/Prashant-thakur77/sunset-shift/pull/17) and the [night
controller](https://github.com/Prashant-thakur77/sunset-shift/pull/25) all landed on this day.

Gitar earned its place on [#4](https://github.com/Prashant-thakur77/sunset-shift/pull/4). It saw that a default
time limit would cut the nightly worker off after two minutes. The first fix removed the limit, and Gitar then
pointed out that a worker that hangs could now hold the night for ever. The second fix ends it with the night
window.

## 18 December: kill it, then try it on real code

The [kill test and its control run](https://github.com/Prashant-thakur77/sunset-shift/pull/27), the [benchmark
harness](https://github.com/Prashant-thakur77/sunset-shift/pull/29) and [chaos for a whole
night](https://github.com/Prashant-thakur77/sunset-shift/pull/32) were merged. With the step that asks the
remote first turned off, 5 kills made 3 duplicate writes. With it on, 20 kills made none.

Then the crew met five real repositories for the first time and merged nothing. Tirion had no network and could
not build. A run with $0.07 reserved spent $0.72. The process did not even end when the night did.
[#35](https://github.com/Prashant-thakur77/sunset-shift/pull/35) repaired all three. The [journal
entry](build-journal.md#smoke-night-on-the-fleet-18-december-2026-utc) lists the rest.

## 19 December: short nights, small faults

Each role became [its own Omega agent](https://github.com/Prashant-thakur77/sunset-shift/pull/37). A short night
on three repositories ended after 4 minutes with all 5 modules parked, each for a different fault in the crew's
own code. [#38](https://github.com/Prashant-thakur77/sunset-shift/pull/38) fixed them, and three more short
nights checked the fixes. [#39](https://github.com/Prashant-thakur77/sunset-shift/pull/39) spread the budget
over the whole window.

## 20 December: the first full night

19 pull requests, among them [approval of a reviewed pull request instead of an unseen
patch](https://github.com/Prashant-thakur77/sunset-shift/pull/45) and [Scout reports that survive a
restart](https://github.com/Prashant-thakur77/sunset-shift/pull/50).

The night started 47 modules and opened no pull request at all. Nothing had pushed the patches to a branch, so
GitHub answered HTTP 422 seven times. A limit of 120 planned modules ended the night at 00:14, five hours early.
[#59](https://github.com/Prashant-thakur77/sunset-shift/pull/59) and
[#63](https://github.com/Prashant-thakur77/sunset-shift/pull/63) fixed both, and the log is in
[`runs/2026-12-20/`](../runs/2026-12-20/night-shift.log).

## 21 December: first benchmark, second night

27 pull requests were merged. The first benchmark results were published
([#73](https://github.com/Prashant-thakur77/sunset-shift/pull/73)): recipes alone 8 of 29, one Tirion run 11 of
29.

The second night ran its whole window, 6 h 44 min, without a restart, and again merged nothing. The crew had
worked for 92.6 minutes of it. At 23:05 the first approval made the approval store create an encryption key. The
store of Tirion's sessions had been opened without one, and after that no Tirion session could start.
[#89](https://github.com/Prashant-thakur77/sunset-shift/pull/89) settles the key once, and
[#93](https://github.com/Prashant-thakur77/sunset-shift/pull/93) stops a night when module after module fails
for one cause on our side.

## 22 December: the first merges, and the long night

The largest day: 41 pull requests and 130 Tirion runs. A daytime rehearsal on 19 repositories found 13 faults,
and each was fixed before the night. Two of them: a build could pass its tests and no longer make its JAR
([#101](https://github.com/Prashant-thakur77/sunset-shift/pull/101)), and Tirion was told "this test fails now"
48 times without the reason ([#102](https://github.com/Prashant-thakur77/sunset-shift/pull/102)). Eleven
migrations were merged by day. When the API credit ran out,
[#125](https://github.com/Prashant-thakur77/sunset-shift/pull/125) let the crew run without an API key.

The night opened at 22:02 and closed by itself at 05:10. It started 158 modules, merged 23 and refused 20. On
[para#1](https://github.com/sunset-shift-fleet/para/pull/1) SonarQube refused two patches of 35 files for
coverage, and Tirion came back with six files. The files are in
[`runs/2026-12-22/`](../runs/2026-12-22/night-shift.log) and the crew's own report is [issue
4](https://github.com/sunset-shift-fleet/night-reports/issues/4).

## 23 December: what the night had missed

Eleven patches of that night had passed every check and were refused at approval, after the coding assistant
named in the README, for the owner, outside the crew, had started the programs on Java 17. The day went into
turning those refusals into checks: the crew now [asks the project's own
Spring](https://github.com/Prashant-thakur77/sunset-shift/pull/131), [starts the finished program on both Java
versions](https://github.com/Prashant-thakur77/sunset-shift/pull/135) and [reads the Docker
images](https://github.com/Prashant-thakur77/sunset-shift/pull/141).

Then the crew was asked for the same repositories again, in four runs by day. Ten of the eleven came back with a
patch that works and were merged. The [day runs](build-journal.md#day-runs-23-december-2026-utc) are counted
apart from the nights, because checks were repaired between them.

## What we threw away or got wrong

### A check that checked nothing

In the long night, 15 of the 23 merged repositories had more than one module. The behaviour check looked at the
parent module, which has no classes, made 0 calls and still read as passed. It now runs in every module, and a
check that compared nothing is never a pass
([#132](https://github.com/Prashant-thakur77/sunset-shift/pull/132)). All 23 merges were compared again
afterwards, with [12,046 calls](tests.md#recheck-after-the-merge).

### Sixteen steps of a recipe

The standard Java 17 recipe also rewrites working code in a newer style. SonarQube counts those lines as new, no
test runs them, and 13 repositories were refused or held up for it in one night. The crew now has a recipe list
of its own without 16 of the steps ([#131](https://github.com/Prashant-thakur77/sunset-shift/pull/131)).

### Tests written seven times for a zero that was wrong

Coverage of `poli` read 0% because the project starts a coverage agent of its own. The crew wrote tests seven
times and never began the migration. Six of those requests were merged before anyone asked why the figure did
not move. The crew no longer reports a zero it did not measure ([the night's list of
faults](build-journal.md#what-the-crew-got-wrong)).

### A benchmark rule that had never applied

The harness looked for the text `first_merge`, and the crew writes a full sentence. Our test had made up an
event with the short text, so it passed. Two finished migrations were scored as empty patches until
[#127](https://github.com/Prashant-thakur77/sunset-shift/pull/127). With both counted, the crew still finishes
the fewest on that sample, 2 of 19, against 5 of 19 for recipes alone and 6 of 18 for one Tirion run.

### A first sample we had spoiled

Every scored repository of the first benchmark sample was in the nightly fleet too, so the crew had been
repaired on it. We drew [20 new ones](../eval/samples/fresh-3.json) and committed the list before any run
([#91](https://github.com/Prashant-thakur77/sunset-shift/pull/91)).

### Two merges with an old Java in the image

`fleetman-webapp` and `para` were merged with Dockerfiles on Java 8 and 11. The image check written on the last
day found them, and both are repaired
([fleetman-webapp#3](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/3),
[para#3](https://github.com/sunset-shift-fleet/para/pull/3)).
