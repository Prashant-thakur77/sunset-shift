# Why it matters

Old runtimes stay in production because the upgrade is long, dull and risky, and nobody has a free week for it.

Sunset Shift does that work at night, one module at a time, and merges only what independent checks accept.
So far 62 migrations from Java 8 to Java 17 are merged, in our forks of 61 public repositories
([the list](../README.md#what-it-has-merged)).

## What happens to a system that stays behind

It keeps running, which is why the work is easy to put off. The things around it stop.

- Libraries move on. Spring Boot 3 and later need Java 17
  ([supported versions](https://endoflife.date/spring-boot)), so a service on Java 8 stays on the 2.x line,
  whose open source support ended with 2.7.18.
- Security fixes for those libraries go to the lines that are still supported. An old service must pay for
  extended support, patch by itself, or wait.
- Build images disappear. Docker Hub no longer has the tag `openjdk:8`, and nine projects of our fleet
  started a `Dockerfile` from an `openjdk` tag that is gone
  ([README](../README.md#honest-patches-that-still-break)). Nobody can build such an image on a new machine
  until that line is changed.
- Build services drop old systems. The workflow of
  [xsync](https://github.com/sunset-shift-fleet/xsync/pull/1) never starts, because GitHub retired the Ubuntu
  20.04 image it asks for ([journal](build-journal.md#who-approves)).
- The people who know why the code is as it is leave. What stays is the code and its tests, if it has any.

The longer the wait, the more versions have to be crossed in one step.

## Who has the problem, and who would run this

| Who | What the backlog looks like | How a night helps |
| --- | --- | --- |
| Platform teams | Dozens of services on one old version, owned by many teams | One roster and one budget, one pull request for each module |
| Banks and insurers | Every change needs a reason and a record | Each merge has its gate, its review and a log; each refusal has its evidence |
| Public bodies | Systems that outlive the contracts they were built under | The old behaviour is recorded before anything changes |
| Agencies | Many small client projects that nobody pays to modernise | Work outside office hours, under a cap set per repository |
| Maintainers | One or two people and no spare week | `sunset scan` shows the work without keys; the pull requests can wait |

These are the teams it is built for. None of them uses it yet: so far it has run on public repositories that
we forked for the purpose.

## How big it is

These are other people's figures and estimates, not ours. Each page was opened on 23 December 2026.

| Figure, as the source words it | Source |
| --- | --- |
| "Java 8 and Java 11 together still account for 16%" of services in production. Java 21 has 40% and Java 17 has 31% | [Datadog, State of Java](https://www.datadoghq.com/state-of-java/), data of 15 June 2026 |
| "the median Java 11 service is about 2.5 years out of date" on patches | The same report |
| "accumulated software technical debt" in the US "has grown to approximately $1.52 trillion" | [CISQ press release](https://www.it-cisq.org/press-releases/12-06-22), 6 December 2022 |
| Global technical debt grew "by approximately $6 trillion" from 2012 to 2023. Three industries hold 64% of the growth in the US, among them banking and government | [Oliver Wyman](https://www.oliverwyman.com/our-expertise/insights/2024/jul/reducing-technical-debt.html), 16 July 2024 |
| The US government spends "more than $100 billion" a year on IT, "about 80 percent" of it on operating and maintaining what exists | [GAO-25-107795](https://files.gao.gov/reports/GAO-25-107795/index.html), 17 July 2025 |

Technical debt is much wider than old runtimes, so the trillions are the size of the field and not of this
product. Datadog sees only services it monitors. Its report also says that an older Java version
"isn't a security problem in itself", and that falling behind on patches is. We agree: the cost of Java 8 is
mostly in everything around it that no longer comes for it.

The support dates are fixed:

| Runtime | Date | Source |
| --- | --- | --- |
| Java 8 | Oracle Premier Support until March 2022, paid Extended Support until December 2030 | [Oracle](https://www.oracle.com/java/technologies/java-se-support-roadmap.html) |
| Java 11 | Oracle Premier Support until September 2023 | The same page |
| Spring Boot 2.x | Open source support ended with 2.7.18, 23 November 2023 | [Spring](https://spring.io/blog/2023/11/23/spring-boot-2-7-18-available-now) |
| Node 18 and 20 | 30 April 2025 and 30 April 2026 | [Node.js schedule](https://github.com/nodejs/Release/blob/main/schedule.json) |
| Python 3.9 and 3.10 | 31 October 2025 and 1 October 2026 | [Python](https://devguide.python.org/versions/) |

Java 17 is not the end of the road. Oracle lists its Premier Support until "September 2026", with the note "or
later". The job comes back every few years, and packs for [Java 21](../recipes/java21/) and
[Spring Boot 3](../recipes/spring-boot-3/) are already in the repository.

## Why now

A coding agent can write this change today. In [our own benchmark](how-it-differs.md#what-we-measured) one
Tirion run brought 6 of 18 repositories to a green build on Java 17, for $5.43 in total.

The missing part is a reason to trust what it wrote. In the same benchmark, 2 of the 7 accepted patches that
could be judged leave an application that no longer starts. On the night of 22 December, 11 patches passed
every check we had, and were refused only after the programs were started outside the crew
([what every check missed](build-journal.md#what-every-check-missed)).

So the crew treats the patch as the start of the work. SonarQube, Gitar and the crew's own checks have to
accept the same commit before anything merges.

## What it means for the tools it runs on

Every migration that needs more than a recipe uses all four:

- Omega holds the run: one durable run for each module, with its journal, budget and approvals.
- Tirion writes the change, and writes it again when a check refuses it. In the night of 22 December that was
  379 runs ([journal](build-journal.md#fleet-night-22-december-2026-utc)).
- SonarQube Cloud scans the pull request, and its gate decides.
- Gitar reviews the same commit, and a blocking finding stops the merge.

The scan and the rules sit on the branch a migration merges into. In
[para](https://github.com/sunset-shift-fleet/para/tree/sunset-base) that branch holds the SonarQube workflow
and the Gitar rules, so both are there for the next change as well. More old code
moved this way means more code that is scanned and reviewed on every pull request.

## Where we want to take it

This part is the aim. None of it is built.

- Other runtimes: Node, ESLint and Python come first. The [task](../tasks/022-node-python-packs.md) is
  written, and each needs its own way to freeze tests and compare behaviour.
- A crew that stays after the migration. The recorded behaviour, the gate and the earned trust are already
  there, so the next version could be a quiet week of small pull requests instead of a project.
- More starts of the real program, with a database or a broker beside it. Today a program that needs one
  [stops at the same place on both versions](../README.md#what-does-not-work-yet), and a person has to look.
