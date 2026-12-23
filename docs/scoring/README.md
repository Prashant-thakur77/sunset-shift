# How this entry answers each judging criterion

The event scores finalists out of 100 on five criteria, and the morning report has a bonus of its own. Each row
below gives our answer in one line, the strongest proof, and a page with the rest, including what falls short.
The criteria are quoted from the [event page](https://www.wemakedevs.org/hackathons/nightshift) as it stood on
23 December 2026.

| Criterion | Points | Our answer | Strongest proof | Page |
| --- | --- | --- | --- | --- |
| How well you used Tirion and SonarQube | 25 | Tirion wrote the crew's code in 493 logged runs, and SonarQube's gate judged the pull requests | [15 pull requests the gate refused before they merged](../EVIDENCE.md) | [1](1-tirion-and-sonarqube.md) |
| How well you used Omega | 25 | One durable run per module, five roles that hand work to each other, and a journal under every outside write | [200 forced kills, 0 repeated writes](../../results/chaos.csv) | [2](2-omega.md) |
| How well the two tools work together | 20 | Omega agents hand Tirion what recipes cannot do, and a failed gate goes back to Tirion with its findings | [para#1](https://github.com/sunset-shift-fleet/para/pull/1), refused twice by SonarQube, then merged | [3](3-tools-together.md) |
| Would a real team leave this running? | 20 | Every check must accept the same commit, spending has a cap, and the first merge into a repository waits for a yes | [7 h 07 min on 22 December, 23 repositories merged](../../runs/2026-12-22/night-shift.log) | [4](4-leave-it-running.md) |
| Demo video | 10 | A cut under 3 minutes and a longer one, both tools and the pull-the-plug test, real runs only | [The run of show](../DEMO.md) | [5](5-video.md) |
| Best Morning Report (bonus), and what is original | bonus | The report opens with what needs you and lists what went wrong | [The report for 22 December](https://github.com/sunset-shift-fleet/night-reports/issues/4) | [6](6-creativity-and-morning-report.md) |

If you have two minutes, run `scripts/judge-kill.sh --seed 12`. It needs no key and no network, and
[JUDGES.md](../../JUDGES.md) explains its output.

The largest weakness is on page 4: on the night of 22 December eleven patches passed every automatic check and were
broken when somebody ran the programs. None was merged. What was missed, and which parts are checks now, is in the
[journal](../build-journal.md#what-every-check-missed).

Background: [why it matters](../why-it-matters.md), [how it differs](../how-it-differs.md),
[the six days](../six-days.md), and a page for each tool: [Tirion](../sponsors/tirion.md),
[SonarQube](../sponsors/sonarqube.md), [Omega](../sponsors/omega.md) and [Gitar](../sponsors/gitar.md).
