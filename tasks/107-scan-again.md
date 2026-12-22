# 107. A scan that failed on a download is started again, not blamed on the patch

## What happened (22 December, day run)

`kotlin-aspectj-maven-example`: the scan job on GitHub ended in `failure` because Maven Central answered
its runner with HTTP 429 three times. The log lines the crew read:

```
2026-12-22T15:31:19.1195761Z [ERROR] Plugin org.jacoco:jacoco-maven-plugin:0.8.13 or one of its dependencies could not be resolved:
2026-12-22T15:31:19.1197454Z [ERROR] 	The following artifacts could not be resolved: org.jacoco:jacoco-maven-plugin:pom:0.8.13 (absent): Could not transfer artifact org.jacoco:jacoco-maven-plugin:pom:0.8.13 from/to central (https://repo.maven.apache.org/maven2/): status code: 429, reason phrase: Too Many Requests
2026-12-22T15:31:19.1199167Z [ERROR] -> [Help 1]
```

`SonarGate` gives `failed` with `scan_failed`, `gatekeeper.ts` hands it back like a failed quality gate
("A failed scan job is handed back like a failed quality gate"), and Triage answers `reprompt`: Tirion got a
finding no patch can fix, an attempt was used, and the returned patch was the same. `Just-Evaluator` was
parked that way earlier the same day.

A failed scan job can also be the patch's fault (the job builds the project; PMD refused three patches of
`liquibase-linter` there). That path stays as it is.

## What GitHub does (measured on `jcommander-spring-boot-starter#1`)

The crew's token may not re-run jobs, and that stays so. Closing and reopening the pull request
(`PATCH /repos/{repo}/pulls/{n}` with `state: "closed"`, then `state: "open"`) starts the scan job again on
the same head commit within 15 seconds: a second check run named `scan` with a later `started_at`. The old
`scan` check run stays in the list. Gitar's approval stays.

## Build

1. **Tell the two apart.** In `packages/tools/src/github/gates/sonar.ts` (or a small module beside it), a
   pure function says whether a failed scan job's log lines show a download or service fault: `Could not
   transfer artifact` with HTTP 429 or 5xx, `Too Many Requests`, a connection reset, refused or timed out,
   an unknown host, or the runner's own loss (`The runner has received a shutdown signal`, `lost
   communication with the server`). `Could not find artifact` (404) is not one: a version that does not exist
   is the patch's fault. If the log also shows a compiler error, a rule violation or a test failure that ended
   the build, it is the patch's fault. Reuse `packages/core/src/build-log.ts` where it fits. Read lines, no
   unbounded regular expression.
2. **Start it again.** On such a fault the gate's wait does not end as `failed`. The crew closes and reopens
   the pull request through `effect()` and waits for the new scan of the same head, at most twice for each
   head commit, with a pause of 2 minutes before the first and 5 minutes before the second (the pauses are
   parameters; tests use none).
   - `effect()` needs a trace the remote can be asked about: the trace is a `scan` check run for the head
     whose `started_at` is later than the failed run's. A crash between closing and opening must end with the
     pull request open: `reconcile` finds a closed, unmerged pull request of the crew and opens it. Never
     reopen a pull request a person closed: only one the crew closed itself, shown by its own journal record.
   - The scan verdict is read from the newest `scan` check run of the head; an older failed one no longer
     counts once a newer one exists.
   - The Gitar gate and the approval keep working while the pull request is closed for a moment (a read then
     is "no verdict yet", never a refusal). The head must be the same after reopening; if not, stop as when
     the head moved.
3. **After two tries** the module is parked as a machine fault of the outside service
   (`machineFault: true`, reason starting with `scan_download_failed:` and naming the host and status), uses
   no attempt, and is carried over. It must not count towards the three faults in a row that end a night when
   other modules' scans pass; look at how the fault counter works and say in your report what you chose.
4. **Events**, each with a plain-log line: `scan_download_failed` (host, status, head), `scan_started_again`
   (try number), and the park. The Morning Report's "needs you" text for this reason says that nothing is
   wrong with the patch and that the module is tried again the next night.

## Tests

No network. The log above as a fixture; a 404 artifact; a PMD violation; a mixed log; the second scan passes;
the second scan fails on a rule (then today's refusal); two download faults, then the park, with no attempt
used; restart after closing and before opening; a pull request a person closed stays closed; the old failed
check run is ignored. At least 80% line coverage on new code.

Run only the test files you touch with `pnpm vitest run <file>`, then `pnpm typecheck` and `pnpm lint`. No
command substitution. Do not touch docs, `.env.example` or `.tirion/`. Do not commit.
