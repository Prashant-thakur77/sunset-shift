# How it differs from what people do today

Most ways of upgrading an old runtime end with a green build. Sunset Shift starts there: it asks whether the
new program still does what the old one did, and refuses the change when it does not.

It finishes fewer repositories than the simpler ways, and this page shows that number too.

## How it is done today

By hand, one developer reads the release notes and changes versions until the build is green. The care is
real, but it takes that person's week, and the next repository takes another.

Recipes alone are fast, free and the same every time. They do what they know. A project with an unusual
plugin or an old library stops halfway, and a recipe cannot see what it broke. In
[mapper#1](https://github.com/sunset-shift-fleet/mapper/pull/1) a recipe made a loop endless while all 86
tests passed.

One agent run on the whole repository gets further, because an agent reads the error and tries again. It is
also the one that says when it is done, and the same agent can edit the tests that judge it.

A dependency bot with CI raises one version at a time and lets the build decide. It does not write the code
change a new version needs, and CI only knows what the tests know.

| | What decides a merge | After a crash | Who can weaken the tests | What is left in the morning |
| --- | --- | --- | --- | --- |
| By hand | The build and a colleague | The developer remembers | The author; a reviewer may see it | A long pull request |
| Recipes alone | The build | Run it again | Nobody on purpose; a recipe may rewrite tests | A diff, and errors where it stopped |
| One agent run | The agent, or the build it ran | Start again, and pay again | The agent | A large diff to read in full |
| Dependency bot with CI | CI | The bot tries again | Nobody, but it cannot adapt code | A queue of version bumps, red where code must change |
| Sunset Shift | SonarQube, Gitar, frozen tests, behaviour checks and a release gate, on one commit; a yes from outside the crew for the first merge | Carries on from the journal | Not the author: edits are blocked, then checked again | Merged modules, refusals with evidence, and a report |

## What we measured

[MigrationBench](../README.md#measuring-it) scores a repository as migrated when the build passes on Java 17,
the classes are built for it and no test is lost. Its own evaluator scored every arm, on 20 repositories
drawn before any arm ran ([results](../results/eval-fresh-3-ABD.csv)):

| Arm | Migrated | Cost |
| --- | --- | --- |
| Recipes alone | 5 of 19 | $0 |
| One Tirion run without the crew | 6 of 18 | $5.43 |
| Sunset Shift | 2 of 19 | $4.17 |

The crew finishes the fewest. Both patches it was ready to merge pass the evaluator. For the other 17 it had
none ready:

- 8 were refused by its own checks, or it stopped trying.
- 4 have too few tests to judge a change. The crew wrote some and waits for a person to merge them, which
  nobody does in a benchmark.
- 3 have tests that do not run in its build on Java 8.
- 2 ran into the time limit.

So part of the gap is caution, and part is the crew's own limits.

Then we asked what the other two arms' patches are worth. All 11 that the benchmark accepted went through
the crew's checks, by a [plan](plans/passing-patches.md) written before the first result
([results](../results/passing-patches-fresh-3-ABD.csv)). Seven could be judged:

| Result | Patches |
| --- | --- |
| Accepted | 3 |
| Refused, rightly | 2, both for `simulator-google-sheets`: the build is green, and the application stops at its start on Java 17 |
| Refused, false alarm | 2, both for `ph-css`: Java 17 itself writes one odd number differently |

Two broken patches in seven is a small sample, and both are for one repository. It shows that a green build can
hide a dead program. It does not show how often.

## What is new here

### The tests are frozen before the work starts

A hook looks at each write Tirion tries and blocks one that touches a frozen test
([`frozen-paths.ts`](../packages/tools/src/guard/frozen-paths.ts#L160-L220)). The Challenger then compares the
tests again after the run. [Twelve patches](../README.md#cheat-patches-the-challenger-refuses), eleven that cheat
or change behaviour and one honest one, check that it gives the right answer.

### The author cannot touch the judges

The commands Tirion runs have no network and work in a throwaway copy. SonarQube and Gitar read the pull
request from outside, and a finding from either one refuses the merge
([`gatekeeper.ts`](../packages/crew/src/agents/gatekeeper.ts#L442-L474)). In
[apollo#1](https://github.com/sunset-shift-fleet/apollo/pull/1) 466 tests passed, but the patch told a
dependency check to ignore two libraries. It was refused and is still open.

### A refusal is the next instruction

The findings go back to Tirion with file and line
([`triage.ts`](../packages/crew/src/agents/triage.ts#L175-L185),
[`pipeline.ts`](../packages/crew/src/pipeline.ts#L1373-L1406)). In
[para#1](https://github.com/sunset-shift-fleet/para/pull/1) SonarQube refused 35 changed files twice. The
third patch has six, and the old and the new server gave the same answers to 299 requests. A written no from
outside the crew goes the same way: [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1) came
back two minutes later with the missing line.

### It can be killed at any point

Every outside write goes through [one gateway](../packages/core/src/effect.ts#L307-L374), which asks the remote
what already happened before it acts. In [200 forced kills](../results/chaos.csv) nothing was sent twice and no
module was lost. With that question switched off, [5 kills](../results/chaos-control.csv) sent 3 duplicates.
[JUDGES.md](../JUDGES.md) has the two-minute version to run yourself.

### Trust is earned for each kind of change

The first merge into a repository needs a yes from outside the crew. On our fleet the owner gave one, and the
coding assistant named in the README gave the others for the owner. After that, a recipe step on one type of
module must pass five times in a row before it may merge without asking, and one refusal sets it back to zero
([`autonomy.ts`](../packages/crew/src/learning/autonomy.ts#L49-L55)). Only the question goes away; every check
still runs. No step had earned it in the runs up to [`runs/2026-12-25/`](../runs/2026-12-25/): their events
hold 45 passes and 133 refusals.

### Merged is not the last check

`sunset recheck` builds the commit before and the merged one, calls both with the same arguments and lists
every answer that differs ([`recheck.ts`](../packages/challenger/src/recheck.ts#L80-L88)). On the 23 migrations
of 22 December it made [12,046 calls](../results/recheck.csv): 19 repositories answer the same, 2 have nothing
to call, and 2 differ, [with the reasons](../README.md#called-again-after-the-merge).

## What it does worse

- It finishes fewer repositories, as the table above shows.
- It is slow. One module can take five attempts, each with a build, a scan and a review.
- It needs tests. Where there are too few it writes some first, and a person has to merge those.
- It needs more setup than a recipe: two JDKs, Maven, a SonarQube project, Gitar and a model.
- It covers Java only. A dependency bot covers many languages today.
- Its checks have holes. On 22 December [11 patches](build-journal.md#what-every-check-missed) passed all of
  them and were refused after the programs were started outside the crew. Several of those faults are [checks
  now](../README.md#honest-patches-that-still-break), and the first merge still waits for a yes.
- Its false alarms cost time too, as `ph-css` shows.
