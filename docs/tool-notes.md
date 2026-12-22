# Notes for the teams behind the tools

Sunset Shift ran Omega, Tirion, SonarQube Cloud and Gitar unattended, for whole nights, on
public repositories that were not written with any of them in mind. This page is what we would tell each team about that:
what we could rely on, what surprised us, how to see it, and the change that would have saved us
work. Everything here was seen with Omega 1.4.2, Tirion 0.5.0.983, the SonarQube MCP server 1.22.0
and Gitar as it ran between 16 and 22 December 2026. The full list of differences from our plan is
in [deviations.md](deviations.md).

## Omega

The durable run store and the journal did what they promise. The kill test in
`scripts/judge-kill.sh` stops the whole crew with SIGKILL at a seeded moment and counts what reached
the remote after the restart; [chaos.md](chaos.md) has the runs. The MCP client starts a server with
only the variables it was granted, which is the default we wanted.

`commitOnce` records a finished act once, but two workers can still be in the middle of the same act
at the same time, because nothing is written until it is done. We put a claim table in
front of it that knows whether the worker holding a claim is still alive
([`effect.ts`](../packages/core/src/effect.ts)), and ask the remote before acting again. A `claim` beside `commitOnce` would let every Omega user skip that part.

The memory write gate reads some ids as credit cards. Its detector accepts 13 to 19 digits with
dashes between them when the checksum fits, and a UUID sometimes begins that way:

```text
13258309-1080-461e-9df3-382232a384b3
[REDACTED:pii.credit-card]e-9df3-382232a384b3
```

Of 200,000 random UUIDs passed to `scanSecretsAndPii`, 344 were changed, about 1 in 580. We lost a
lesson's id this way and now keep ids in metadata, which the gate does not read. Leaving out matches
that sit inside a UUID would fix it.

`omega delegated-work code-worker-admit` writes its sessions to `.omega/` under the current folder
unless `--subagent-session-store` is given. We read the cost of the trial from another file, found
none, and charged the whole reservation. Printing the path it used would have shown us at once.

## Tirion

Tirion wrote the code of this repository and, at night, the patches the recipes cannot make. Every
run is listed with its cost in [tirion-runs.md](tirion-runs.md). Resuming a session after a crash
worked, the spending cap stopped runs where it should, and the hook that protects a repository's
tests was obeyed when we tried to get around it with `apply_patch` and with `sed`.

`--prompt-permission-mode fail-on-ask` ends the session at the first refused command. In a chat that
is right. At night it throws away paid work because of one stray `mktemp`. We resume the same session
with a note and count that separately from a failed attempt. A mode that answers "refused, go on"
would remove most of those restarts.

Maven writes to its local repository even with `-o`, so a shared, read-only library folder outside
the worktree does not work in the sandbox. This does, with Maven 3.9 or later:

```sh
mvn -o -B -Dmaven.repo.local=<worktree>/.m2 -Dmaven.repo.local.tail=<shared folder> test
```

It would be a good line for the documentation on Java projects.

The session cap counts everything the session has ever spent. A resumed session therefore needs what
it has already spent plus what it may still spend. We gave it only the second number at first, and
the run stopped before its first request.

For runs that must survive a crash, use `--format jsonl` together with `--result-file`. The session
id is in the first line of the stream, while `result-json` appears only at the end.

## SonarQube Cloud

The quality gate has never been changed or skipped for a night. It stopped pull requests here for
reasons the tests had not seen: sorts without a compare function, regular expressions that could
take very long, a program started through a writable `PATH`. [EVIDENCE.md](EVIDENCE.md) lists them.

A new project shows 0% coverage until its scan is told where the coverage report is. The gate then
refuses every change to Java code, however well it is tested. `Just-Evaluator` has 164 tests and was
refused at 0%. We had to add JaCoCo to the scan of 121 repositories. A gate message that says "no
coverage report was found" instead of "0.0%" would point straight at the cause.

When the scan job fails before it reaches SonarQube, the gate has nothing to say and a client that
polls it waits for its time limit. Read the CI job as well. We waited 20 minutes for a scan that had
failed in its third minute.

The MCP server offered 18 tools to this organisation. The ones for architecture, guidelines and
call flow were not in the list, and nothing said why. A client should read the list each time and not
assume the tools in the documentation. One line about which plan or setting a missing tool belongs
to would help.

## Gitar

Gitar found real bugs that every test had passed, and it changes its mind when it is shown evidence:
on one pull request it read our reply, changed the verdict and closed the thread in 44 seconds.

Its check on GitHub is `success` when the review is finished, whatever the review says. On
[scalecube-services#1](https://github.com/sunset-shift-fleet/scalecube-services/pull/1) the verdict is
"Changes requested", the check is green and its title and summary are empty. A branch rule that
requires the check would let that change through. We read the verdict from the comment. The verdict
in the check's title, or a neutral conclusion for a blocked change, would let any script or branch
rule use it.

The comment is replaced on every push, so the first verdict on a pull request cannot be looked up
later. We wanted to count how often a finding was fixed and had to work it out from commit times.

A reply that promises to fix something later also closes a finding. That is convenient for people. An
agent that writes replies could use it to talk its way past a review, so the crew removes such
sentences before it posts.

## If you build something similar

- Ask the remote before you repeat a write. A journal cannot know about a call that was sent and not
  recorded.
- Treat a service that is down differently from a patch that is wrong. Maven Central's 429 and a
  scanner's 502 cost us attempts until the crew read the job's log.
- When a score refuses a patch, measure again before you believe it. A busy machine once lost 28
  mutation results and made a good patch look like a weaker one.
- Two processes that run `git restore` in one repository collide on its index. Give each its own
  with `GIT_INDEX_FILE`.
