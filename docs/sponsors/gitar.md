# Gitar in Sunset Shift

Gitar reviews pull requests and writes down what it thinks is wrong, with the file, the line and a way to fix it.
In Sunset Shift it has one job: read every change as a careful colleague would, and block the ones that are wrong.
It reviewed the pull requests that built the crew and every migration the crew proposes.
A green build does not outvote it. While Gitar has a blocking finding, nothing merges.

## How much we used it

| What | Figure | Source |
| --- | --- | --- |
| Pull requests in this repository with Gitar findings | 91 of the 143 read on 23 December 2026 | [EVIDENCE.md](../EVIDENCE.md) |
| Findings on them | 208, the sum of the table's column | same table |
| Last verdict on those 91 | 72 "Approved", 19 "Approved with suggestions", none blocked | same table |
| Verdicts the crew read on fleet pull requests | 256 in five stored runs: 163 passed, 93 blocked | `gatekeeper.check.gitar` events in [`runs/`](../../runs/README.md) |
| Of these in the last night, 22 December | 141: 85 passed, 56 blocked | [`events.jsonl`](../../runs/2026-12-22/events.jsonl) |
| Attempts that night which only Gitar refused | 22 | [journal](../build-journal.md#fleet-night-22-december-2026-utc) |
| Answers from the crew that Gitar accepted or kept open | 6 accepted, 20 kept open | `finding_answer_accepted` and `finding_answer_kept` events |

The five runs are the two nights and three day runs in which a pull request reached Gitar.

## How deeply we used it

Gitar is a GitHub app, so there is no package to import. The crew talks to it the way a developer does,
through the pull request, and reads its answers with its own parser.

| Gitar feature | Where | What it does for us |
| --- | --- | --- |
| Review instructions and rules for this repository | [`.gitar/review/crew.md`](../../.gitar/review/crew.md), [`.gitar/rules/`](../../.gitar/rules/idempotency.md) | Every outside write must go through `effect()`, frozen tests stay untouched, no secret in a log |
| Rules for the repositories we migrate | [`target-templates/.gitar/rules/`](../../target-templates/.gitar/rules/no-weakened-checks.md), pushed by [`templates.ts`](../../packages/tools/src/github/templates.ts#L57) | Four rules: no edited tests, no weakened checks, no suppressions, no changed quality gate |
| Instructions for each kind of migration | [`recipes/java17/gitar/java17.md`](../../recipes/java17/gitar/java17.md), and one each for Java 21, JUnit 5 and Spring Boot 3 | Tells the reviewer what is meant on purpose and what to look for |
| Verdict, findings and broken rules | [`gitar.ts`](../../packages/tools/src/github/gates/gitar.ts#L67-L86) | The crew reads the verdict from the comment, with each finding's place, reason and suggested fix |
| Review of one exact commit | [`gitar.ts`](../../packages/tools/src/github/gates/gitar.ts#L454-L507) | A verdict counts only for the commit at the head. An older comment is no verdict |
| Blocking | [`gates.json`](../../config/gates.json), [`gatekeeper.ts`](../../packages/crew/src/agents/gatekeeper.ts#L441-L471) | "Changes requested", "Blocked", an open bug or security finding, or a broken rule stops the merge |
| Finding back to the worker | [`triage.ts`](../../packages/crew/src/agents/triage.ts#L176-L185) | The whole finding goes to Tirion as the next thing to fix |
| Replies in a review thread | [`finding-answer.ts`](../../packages/crew/src/finding-answer.ts) | When Tirion can show a finding is wrong, the crew answers with evidence. Gitar decides, and the crew never closes a thread |

## The best things it did

### An endless loop that 86 tests had passed

In [mapper#1](https://github.com/sunset-shift-fleet/mapper/pull/1) a recipe rewrote a cast in a `while` loop
into a pattern variable. The variable never changes, so a value wrapped twice would loop for ever. The build
and all 86 tests passed. SonarQube refused the patch for its coverage and did not name the loop. [Gitar
did](https://github.com/sunset-shift-fleet/mapper/pull/1#discussion_r5025919355), with the reason and the fix.
The next patch, three minutes later, no longer had it. The migration was merged nine hours later as three
lines of a build file.

### Right against every other check

On [simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) the
crew's checks had passed and 32 tests were green. The crew told Gitar so four times. Gitar kept the finding
open each time and [named the
reason](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5#discussion_r5029586494): the
project skips its integration tests by default. Run by hand, all 24 passed on Java 8 and [all 24 failed on
Java 17](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5#discussion_r5033843356). One
line in the build file cures it. Gitar pushed that line itself, but in this project only Tirion writes
changes, so the pull request is still open.

### A start-up method that would have stopped without an error

In [spring-boot-hashids#1](https://github.com/sunset-shift-fleet/spring-boot-hashids/pull/1) an annotation
library got a scope that leaves it out of the finished JAR. Spring would then skip the method that fills the
list of members, without an error. SonarQube's gate had passed. Gitar added why tests may miss it: the library
is there when they run. Tirion fixed it and the migration was merged.

### A compiler that hid two interfaces

`String` has two more interfaces on newer Java versions, and a frozen test of
[lumen](https://github.com/sunset-shift-fleet/lumen/pull/1) counts them. Tirion made the test pass by hiding
the two from the compiler, and all 38 tests were green. Gitar said what that means: code that relies on them
would be rejected. It also found that the old ASM version cannot read newer class files. Both were fixed
before the merge.

### It looked again at the repair

In [#4](https://github.com/Prashant-thakur77/sunset-shift/pull/4) Gitar found a time limit that cut the
nightly worker off after two minutes. The fix removed the limit, and Gitar then saw that a hung worker could
hold the night's lease for ever. In [#32](https://github.com/Prashant-thakur77/sunset-shift/pull/32) it asked
four rounds long for a stricter check before the chaos test kills a process, because a reused process number
could belong to another program. [The journal](../build-journal.md) has each finding and what was done.

### It changes its mind for evidence

On
[jcommander-spring-boot-starter#1](https://github.com/sunset-shift-fleet/jcommander-spring-boot-starter/pull/1)
it had asked for a change that the base branch already had. Shown the commit, it checked the file and
[agreed](https://github.com/sunset-shift-fleet/jcommander-spring-boot-starter/pull/1#discussion_r5019425382)
within a minute.

It is not always right. In the last night three of its findings were wrong, and each was [checked by
hand](../build-journal.md#what-the-crew-got-wrong).

## What would break without it

In the last night 22 attempts were refused by Gitar and by nothing else on the pull request. Without it they
would have gone on to the last test run and the request for approval, with green checks beside them.

Three kinds of fault would have no automatic reader at all: code that is wrong in a case no test has, a
library that is present in the tests and missing in the program, and a test suite that does not run what it
seems to run. The incidents above are one of each. SonarQube measures the new code and the frozen tests hold
the old behaviour. Neither reads a change and asks what it means.

Gitar is not enough alone either. Eleven patches of that night passed it and every other check, and [failed
when they were started for real](../build-journal.md#what-every-check-missed). That is why the crew has
several independent checks.

## What we would like to see next

- The verdict in the GitHub check. The check is green when the review is finished, also when the verdict is
  "Changes requested", as on
  [scalecube-services#1](https://github.com/sunset-shift-fleet/scalecube-services/pull/1). A branch rule
  cannot use it.
- A history of verdicts. The comment is replaced on every push, so the first verdict cannot be looked up
  later.
- A new verdict after an accepted answer. On [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1)
  Gitar agreed in the thread, and the summary stayed at "Blocked" until a new commit came.
- A setting for promises. A reply that promises a later fix also closes a finding. An agent could misuse that,
  so the crew removes such sentences before it posts.

The [notes for the tool teams](../tool-notes.md#gitar) say how to see most of these.

## Why a team keeps using it

`gitar` is one of the required checks in [`gates.json`](../../config/gates.json). A team that runs Sunset
Shift needs Gitar on each repository, because a pull request without its verdict is parked and never merged.
The rules the crew pushes stay in the repository after the migration. The next pull request, written by a
person or an agent, is then read against the same four rules.
