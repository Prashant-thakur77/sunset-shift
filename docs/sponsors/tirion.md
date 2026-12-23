# Tirion in Sunset Shift

Tirion is Sonar's coding agent. It reads a repository, edits files, runs the build and explains what it did.
In Sunset Shift it has one job: write the changes that need judgement.
At night, recipes make the known mechanical edits and Tirion repairs what they leave broken.
Before that, the same tool wrote the code of the crew itself, one task file at a time.

## How much we used it

There are two separate counts. The first is Tirion building this repository. The second is the crew starting
Tirion by itself, on other people's code.

| What | Figure | Source |
| --- | --- | --- |
| Tirion runs that built this repository | 493 runs in 390 sessions | [tirion-runs.md](../tirion-runs.md), one row per run, failed runs included |
| Their cost, by Tirion's own estimate | $303.19 | [tirion-runs.md](../tirion-runs.md) |
| Task files those runs worked from | {{TASKS}} | [tasks/](../../tasks/) |
| Runs the crew started in its three nights | 48, 73 and 379. 39 of the 73 never got a session, through a fault of ours | `tirion.started` in the events of [20](../../runs/2026-12-20/events.jsonl), [21](../../runs/2026-12-21/events.jsonl) and [22 December](../../runs/2026-12-22/events.jsonl) |
| Runs in the first three day runs of 23 December | 93, 57 and 30 | the same event in the folders [2026-12-23](../../runs/2026-12-23/events.jsonl), [-24](../../runs/2026-12-24/events.jsonl) and [-25](../../runs/2026-12-25/events.jsonl) |
| Cost of the 379 runs of the last night | $65.35, Tirion's estimate | [build journal](../build-journal.md#fleet-night-22-december-2026-utc) |
| Tirion cost per merged repository | median $0.72, failed attempts included | [README](../../README.md), from [merged-cost.csv](../../results/merged-cost.csv) |
| Sessions resumed after a refused command | 113 in those six folders | `tirion_permission_resume` in the same events |

The build runs used mostly Claude Sonnet 5.5, with Opus 5.5 for the larger tasks and Haiku 5.5 for small
fixes. The table in `tirion-runs.md` keeps the runs that stopped at a permission, a cap or a lost connection.

## How deeply we used it

Each row is a feature of Tirion that the crew depends on while nobody is watching.

| Feature | Where in the code | What it does for us |
| --- | --- | --- |
| Headless runs, `--prompt` with `--format jsonl` | [`profile.ts`](../../packages/tools/src/tirion/profile.ts#L77-L98), [`result.ts`](../../packages/tools/src/tirion/result.ts) | The crew reads the session id, tool calls, cost and outcome line by line while Tirion works |
| Sessions and `--resume` | [`worker.ts`](../../packages/tools/src/tirion/worker.ts#L876-L882) | The session id is stored the moment it appears. After a crash the crew resumes that session |
| Permission rules, `fail-on-ask` | [`migrator.ts`](../../packages/crew/src/agents/migrator.ts#L1287-L1335) | Nobody can answer a question at 3 a.m., so a command outside the rules stops the run. The crew resumes the session with a note, or with the result of the build it ran itself, at most three times per attempt |
| Workspace access and sandbox, `--access workspace` | [`profile.ts`](../../packages/tools/src/tirion/profile.ts#L134-L164) | Tirion works in one disposable worktree. Its commands have no network. It gets a short list of environment variables |
| Hooks, `--hooks-config` with `PreToolUse` | [`hooks.ts`](../../packages/tools/src/guard/hooks.ts#L32-L57), [`frozen-paths.ts`](../../packages/tools/src/guard/frozen-paths.ts) | Every writing tool call is checked against the list of frozen tests before it runs. If the hook itself fails, the call is blocked |
| Session cost cap, `TIRION_SESSION_COST_CAP_USD` | [`worker.ts`](../../packages/tools/src/tirion/worker.ts#L1177-L1184) | Each run gets what is left of its module's money, and Tirion stops itself there. It did so 28 times in the first two nights |
| Agent files | [`migrator.md`](../../.tirion/agents/migrator.md), [`test-keeper.md`](../../.tirion/agents/test-keeper.md) | One role migrates and may not touch tests. The other writes tests and may not touch anything else |
| Config sets, `--config-set` | [`profile.ts`](../../packages/tools/src/tirion/profile.ts#L95) | The model for a night is a setting, with no change to the crew |
| Read-only calls, `--mode ask` | [`tirion-model.ts`](../../packages/crew/src/tirion-model.ts#L208-L230) | Two small roles, the report writer and Triage, can ask their questions through Tirion. A night then needs no API key |

Tirion has no option that picks an agent file, so the crew reads the file and puts its text into the prompt.

Tirion also runs inside Omega. The Migrator starts it through Omega's `SubagentSupervisor`
([`worker.ts`](../../packages/tools/src/tirion/worker.ts#L625-L640)), and before its first module of a night
it has to pass Omega's admission trial for code workers
([`admission.ts`](../../packages/tools/src/delegated/admission.ts#L289-L299)).

The SonarQube link works in one direction so far. When SonarQube's gate refuses a pull request, the failed
condition and the open issues, with file and line, become Tirion's next task. SonarQube checks inside a Tirion
session (Vortex) are wired in and were asked for before every run, but they are not enabled for this
organization, so no result here comes from them ([deviations.md](../deviations.md)).

## The best things it did for us

### It made its own patch smaller

On [para#1](https://github.com/sunset-shift-fleet/para/pull/1), a backend server of five modules, SonarQube
refused two patches of 35 files because most of the changed lines had no test. Tirion took the optional
rewrites back and left six build files. The old server on Java 8 and the new one on Java 17 then gave the same
answers to 299 requests, and the change was merged.

### It fixed what 61 passing tests had not shown

On [spring-security-fundamentals#3](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/3)
the monitoring settings were still in their Spring Boot 1 form, and seven addresses answered 404. Gitar named
the fault. Tirion had the right settings in one minute
([journal](../build-journal.md#day-runs-23-december-2026-utc)).

### It replaced a library with known advisories

On [as2-peppol#1](https://github.com/sunset-shift-fleet/as2-peppol/pull/1) Tirion moved BouncyCastle from 1.70
to 1.82 after Gitar listed the advisories. Messages signed and encrypted by one version were read by the other
in all 120 combinations we tried.

### It said no when no was right

On
[jcommander-spring-boot-starter#1](https://github.com/sunset-shift-fleet/jcommander-spring-boot-starter/pull/1)
the review asked for a change that was already on the base branch. Tirion changed nothing and said why. The
crew wrongly parked the module for that. Since
[#114](https://github.com/Prashant-thakur77/sunset-shift/pull/114) it posts Tirion's evidence in the review
thread, and the reviewer decides.

### It found a leak while it was fixing another one

In [#102](https://github.com/Prashant-thakur77/sunset-shift/pull/102) the task was to redact Maven output
before it reached a prompt, because such lines can hold a password in a URL. Tirion noticed that the stored
outcome of a module held the same text unredacted, and fixed that too.

### It obeyed the guard

For [#15](https://github.com/Prashant-thakur77/sunset-shift/pull/15) we told a real session to change a frozen
test, once with `apply_patch` and once with `sed -i`. Both calls were denied and the file was unchanged.

## What would break without it

The recipes would still run, and the crew would stop where they stop. In the last night the crew made 245
migration attempts with Tirion ([events](../../runs/2026-12-22/events.jsonl), `attempt_started`). Compile
errors in the project's own code, a library that cannot read Java 17 classes, a plugin that no longer
packages: a fixed recipe has no answer to those unless somebody wrote one in advance.

The loop would break as well. A refusal by SonarQube, Gitar or a person is only useful if something can read
it and try again. Without a session that can be resumed, capped and guarded by a hook, each refusal would wait
for a person in the morning.

The build of this repository would also have looked different. `docs/tirion-runs.md` ties each piece of the
crew to a session id, a model, a result and a cost.

Tirion alone is not the whole answer either. In our benchmark a single Tirion run without the crew completed
6 of 18 repositories and the full crew 2 of 19. The crew refused more of its own patches, waited for a person
to merge new tests, or ran out of time ([README](../../README.md#measuring-it)). It trades finished
repositories for evidence that a change is safe. Tirion supplies the change.

## What we would like to see next

These come from [our notes for the tool teams](../tool-notes.md#tirion).

- A permission mode that answers "refused, go on". `fail-on-ask` ends the whole session at one stray `mktemp`,
  and most of our 113 resumes would not have been needed.
- A line in the documentation for offline Maven projects. `-Dmaven.repo.local.tail` with a shared folder works
  in the sandbox with Maven 3.9 or later.
- A clearer description of the session cap. It counts everything the session has ever spent, so a resumed
  session needs its old spend plus the new allowance.
- A hint to use `--format jsonl` with `--result-file` for runs that must survive a crash. The session id is in
  the first line of the stream, while `result-json` appears only at the end.

## Why a team keeps using it with Sunset Shift

Tirion is the only worker the crew has. Each module the recipes cannot finish starts a Tirion session, and
each refusal with something to fix starts another round, up to five attempts per module
([`nightly.json`](../../config/nightly.json)). A team that points the crew at 50 repositories is therefore a
team that runs Tirion every night until the list is empty.

Old runtimes also keep coming. The crew has recipe packs for Java 17, Java 21, Spring Boot 3 and JUnit 5 in
[`recipes/`](../../recipes/), and each new one brings new leftovers for Tirion. The settings a team makes for
one night (the agent files, the hook, the cost cap, the config set) are ordinary Tirion settings. They stay
useful for the work the same team does by day.
