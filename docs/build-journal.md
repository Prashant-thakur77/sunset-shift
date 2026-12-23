# Build journal

One entry for each merged pull request: what the checks found, what was done about it, and what Tirion used. Costs are the amounts Tirion reports. They include runs that failed.

Vortex is not enabled for this SonarQube organization, so there are no Vortex rows. SonarQube runs in CI on every pull request instead.

How the work ran: Tirion worked in up to three separate clones at once, one task and one pull request each. When several runs finished together, their work was committed within seconds of each other, so some commits share a time. Pull request branches were rebased onto main after each merge, so some commits have a committer date hours after their author date. Every one of those commits went through its own pull request, SonarQube analysis and Gitar review, linked in each entry below.

SonarQube's comment on a pull request is edited in place, so it shows only the latest result. Where an entry says the gate failed first, the failure is on the SonarQube check of that earlier commit in the pull request's commit list. For #1 that is commit 2328fb8 (gate failed), then ae5ad21 (gate passed). Each Tirion run, with its session id, is in `docs/tirion-runs.md`.

## [#1](https://github.com/Prashant-thakur77/sunset-shift/pull/1) Workspace, CI and core package

| Source | Finding | Result |
| --- | --- | --- |
| SonarQube | Gate failed. Bug S2871: a sort without a compare function in `scripts/check-run-logs.ts` | Fixed, with a test for the order |
| Own review | A fresh `.env` made the loader demand every Future AGI and SMTP variable | Fixed, with a test that uses the shipped defaults |
| Own review | The budget could be set in two places that ignored each other | One rule: the lower cap wins, and no cap is an error |
| Gitar | Approved, no findings | |

Tirion: 5 runs, 4.20M input and 56K output tokens, $3.35. Four earlier attempts stopped at a permission prompt within minutes. Three of them cost $0.48 together, and the cost of the fourth was not recorded.

## [#2](https://github.com/Prashant-thakur77/sunset-shift/pull/2) Pre-flight checks

| Source | Finding | Result |
| --- | --- | --- |
| Run against the real service | The SonarQube MCP server has no `list_organizations` tool, and a check that timed out left its container running | Fixed. The check lists projects and always removes the container |
| Gitar, quality | A test opened a real connection | Fixed |
| SonarQube | Gate passed, 98.3% coverage on new code | |

Tirion: 4 runs, 2.05M input and 42K output tokens, $0.98.

## [#3](https://github.com/Prashant-thakur77/sunset-shift/pull/3) Durable core

| Source | Finding | Result |
| --- | --- | --- |
| Own review | When asking the remote failed, the claim on the write was never given up, so the crew would have blocked itself for ten minutes | Fixed, with tests for each way out |
| SonarQube | Gate failed at 67.5% coverage, because helper programs for the kill test counted as product code | They are now listed as test sources. The gate was not changed |
| Gitar, rule | A write answered from the ledger after a restart left no event | Fixed. The kill test now checks for it |

Tirion: 9 runs, 3.77M input and 59K output tokens, $2.61.

## [#4](https://github.com/Prashant-thakur77/sunset-shift/pull/4) Nightly budget, schedule, approvals and tracing

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The nightly worker was cut off after two minutes by a default time limit | Fixed |
| Gitar, bug | Two processes starting together on an empty store could write two different keys | Fixed |
| Gitar, bug | The first fix removed the time limit, so a hung worker could hold the night's lease for ever | Fixed. The worker stops at the end of the night window, and the run resumes the next night |
| Gitar, security | A failing worker's error text was written to `night.log` and could hold a key | Fixed for every event, at the one place where events are written |
| Gitar, security | The new redactor skipped secrets shorter than 8 characters | Fixed. The limit came from the task brief, not from Tirion |
| SonarQube | S2871 sorts, and S8786, a slow regular expression | Fixed |
| CI | Maven Central failed a download and the Java job died | Three tries and a cache |

Tirion: 12 runs, 7.71M input and 132K output tokens, $4.62. One more run died when the laptop ran out of memory; its cost was not recorded.

## [#5](https://github.com/Prashant-thakur77/sunset-shift/pull/5) Merge saga

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A revert was always opened against the default branch, whatever branch had been merged into | Fixed |
| Gitar, rule | Skipped and failed steps left no event | Fixed |
| CI | Two tests hit their 30 second limit on a slow runner; they took 13 to 26 seconds when they passed | The limit is now 120 seconds, and a test fails at once if its child process dies |
| SonarQube | Gate passed, 94.5% coverage on new code | |

Tirion: 5 runs, 3.81M input and 65K output tokens, $1.77.

## [#6](https://github.com/Prashant-thakur77/sunset-shift/pull/6) Frozen test oracle

| Source | Finding | Result |
| --- | --- | --- |
| Own review | Secrets from the environment reached the target's Maven build | Fixed |
| Own review | Honest changes such as `--add-opens` were refused | Fixed |
| SonarQube | Gate failed: S2871 sorts and slow regular expressions | Fixed |
| Gitar, security, twice | The Java parser brought in `lodash` and `lodash-es` with known advisories | Both pinned to the patched 4.18.1 |
| Gitar, bug | Old class files in a submodule's `target/` survived and were checked | Fixed |
| Gitar, rule | Deleting `target/` should go through `effect()` | Not changed. It is local build output that the next line rebuilds. Explained on the pull request, and the reviewer closed it |
| Local run | A test read a log line while another process was still writing it | Fixed |

Tirion: 6 runs, 6.57M input and 151K output tokens, $5.06. One more run died when the laptop ran out of memory; its cost was not recorded.

## [#8](https://github.com/Prashant-thakur77/sunset-shift/pull/8) Supervised Tirion worker

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A crash between a non-final `finished` line and the settlement left the budget reservation open | Fixed. Each run has its own reservation key, and a restart settles the open one |
| Gitar, bug | A worker that kept failing was charged its whole reservation again on every call | Fixed. A run is charged once |
| Gitar, quality | Resetting and cleaning the worktree did not go through `effect()` | Not changed in code. Worktrees are disposable copies under `SUNSET_HOME`, not external writes; `AGENTS.md` and the review rules now say so, and the reviewer closed it |
| Gitar, security | The fake Tirion of the tests wrote the worker's environment values to a file | Fixed. It writes the names of all variables and the values of three that are not secrets |
| SonarQube | S4036: a program was started by name through `PATH` | Fixed. System programs are looked up only in fixed directories, never through `PATH` |
| SonarQube | Gate passed, 91.3% coverage on new code | |
| Real run | One task through the real Tirion: patched, exit 0, $0.085, journaled and settled | |

Tirion: 5 sessions, 7.74M input and 116K output tokens, $5.22.

## [#9](https://github.com/Prashant-thakur77/sunset-shift/pull/9) Scout

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | No error listener on the MCP child's stdin, so an `EPIPE` could end the process | Fixed. A dead MCP server makes that part of the report `unavailable` |
| Gitar, edge case | A passing git failure in `keep` mode deleted a worktree that held resumable work | Fixed. The worktree is kept and the error reported |
| Gitar, edge case | `keep` mode never replaced a worktree that git reports as broken | Fixed. A broken worktree is set aside and a new one made |
| Own review | Module paths from POM files could leave the repository | Refused: `..`, absolute paths and links that leave it |
| SonarQube | S8786 (slow regular expression) and S2699 (test without assertion) | Fixed |
| SonarQube | Gate passed, 90.8% coverage on new code | |

Tirion: 6 sessions, 6.39M input and 122K output tokens, $2.73.

## [#11](https://github.com/Prashant-thakur77/sunset-shift/pull/11) Recipe packs and the Java 17 codemod step

| Source | Finding | Result |
| --- | --- | --- |
| Local run | OpenRewrite skipped files ignored by the surrounding git repository, and a second run on a migrated project failed to compile on JDK 8 | Fixed. A copy gets its own `.git`; compilation is skipped only when the module is already above the step's JDK |
| Local run | The recipe has to run on JDK 8: `javax.xml.bind` does not exist on JDK 17 | The step runs on JDK 8 and the build after it on JDK 17. Recorded in `docs/deviations.md` |
| Negative result | The recipe leaves `InaccessibleObjectException` (reflection on `String.value`) and the removed `Pack200` | Reported as residue for the Migrator; the fixture keeps both on purpose |
| Gitar, security | `codemod()` changed and deleted files without checking that its directory is a worktree under `SUNSET_HOME` | Fixed, with a test that a directory outside it is left untouched |
| SonarQube | S7737: an object literal as a parameter default | Fixed |
| SonarQube | Gate passed, 90.5% coverage on new code | |

Tirion: 5 sessions, 6.96M input and 110K output tokens, $3.65.

## [#10](https://github.com/Prashant-thakur77/sunset-shift/pull/10) Golden output, mutation score and fuzz checks

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, security | `entryTaint` missed calls through interfaces and overrides, so an entry point that reaches files could be run | Fixed. Calls are followed through every override below the owner, and a security manager in the harness refuses files, processes, sockets and `exit` as a second guard |
| Gitar, edge case | A refusal from a thread left over from an earlier call was blamed on a later call | Fixed. Each call runs in its own thread group |
| Gitar, rule | The checks could be run without an event sink, so a run could leave no `CrewEvent` | Fixed. The sink is required |
| Local run | A Java test gave `pit:not_run` when `/tmp` was full: Java ignores `TMPDIR`, and PIT wrote its jars to `/tmp` | Fixed. Every JVM gets a temporary directory under `SUNSET_HOME`, removed after the run. A full disk or missing memory is reported as `cause: "environment"` |
| Gitar, bug | Text alone decided a machine failure, so a test printing "No space left on device" was retried instead of refused, and refusals that need no build were dropped | Fixed. The cause is confirmed on the machine with a probe, refusals that need no build always win, and a module is retried for the machine at most twice a night |
| Gitar, edge case | Work handed to a pooled thread made in an earlier call was not refused | Fixed. Such a call is run again alone in a fresh JVM, which decides |
| Gitar, performance | One noisy leftover thread made every later call start a fresh JVM | Capped at five reruns per batch; past that the check is `not_run` and the patch is not passed |
| SonarQube | Gate passed, 89.2% coverage on new code | |

Tirion: 12 runs in 9 sessions, 15.40M input and 231K output tokens, $10.21. One run lost its connection to the provider and was resumed.

## [#12](https://github.com/Prashant-thakur77/sunset-shift/pull/12) Worker admission, release gate and recovery

| Source | Finding | Result |
| --- | --- | --- |
| Real run | `pnpm admit` admitted the real Tirion: all seven admission gates passed, and the trial patch reached `consolidated` | |
| Gitar, bug | A second admission with the same identity reused the first budget reservation, so the paid trial was not checked against the caps | Fixed. Each attempt has its own reservation key, kept across a crash |
| Gitar, edge case | The output limit counted UTF-16 units, not bytes | Fixed. Bytes are counted before decoding |
| SonarQube | Gate passed, 84.0% coverage on new code | |

Tirion: 4 runs in 2 sessions, 9.47M input and 71K output tokens, $4.25.

## [#14](https://github.com/Prashant-thakur77/sunset-shift/pull/14) Java 21 and Spring Boot 3 packs

| Source | Finding | Result |
| --- | --- | --- |
| Local run | The Spring Security recipe writes into `~/.rewrite` | OpenRewrite steps get their own `user.home` under `SUNSET_HOME` |
| Negative result | `UpgradeToJava21` turns `Thread.stop()` into an explicit `UnsupportedOperationException` that still fails its test, and leaves the `getFirst()` clash with sequenced collections | Left for the Migrator; the fixture keeps both |
| Own review | Installing JDK 21 last made it the default in CI | Steps reordered, 17 stays the default |
| SonarQube | Gate failed at 62.6%: the Java files of the new fixtures counted as product code | Fixtures are now test files in the analysis, like `test-support`. The gate was not changed. Then 99.1% |
| Gitar | Approved, no findings | |

Tirion: 10 runs in 4 sessions, 7.88M input and 75K output tokens, $2.28.

## [#15](https://github.com/Prashant-thakur77/sunset-shift/pull/15) Migrator, injection scan and frozen-test hook

| Source | Finding | Result |
| --- | --- | --- |
| Real run | Tirion with the hook: `apply_patch` on a frozen test and `sed -i` on it were both denied, and the file was unchanged | |
| Gitar, bug | Two local injection rules fired on ordinary README text such as `### System Requirements` and "override the test task", which would park a module for the night | Fixed, with near-miss tests for each |
| Own review | A new dependency left `protobufjs` with an install script pnpm reports as ignored | Recorded as ignored in `pnpm-workspace.yaml`; the script never runs |
| SonarQube | Gate passed, 93.4% coverage on new code | |

Tirion: 4 runs in 3 sessions, 4.94M input and 75K output tokens, $3.60, plus $0.06 for the two hook test sessions.

## [#16](https://github.com/Prashant-thakur77/sunset-shift/pull/16) Characterizer

| Source | Finding | Result |
| --- | --- | --- |
| Own review | The test-keeper did not run through `runTirion`, so it had no budget reservation, and its state was kept per night, so a later night could open a second pull request | Fixed. State is kept per repository, module and base commit |
| Gitar, rule | Opening the test-keeper pull request did not go through `effect()` | Fixed, with a crash test that leaves one pull request |
| Gitar, bug | A manifest from an earlier night was returned with a path that did not exist | Fixed. It is copied into the current night |
| Gitar, edge case | A test under a package named `target` was dropped as build output, and a `./` in a module name hid real build output | Fixed |
| SonarQube | S8786, a slow regular expression | Replaced with string code |
| SonarQube | Gate passed, 92.8% coverage on new code | |

Tirion: 6 runs in 4 sessions, 8.45M input and 99K output tokens, $2.88.

## [#17](https://github.com/Prashant-thakur77/sunset-shift/pull/17) Gatekeeper

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The test-migration marker was written into the pull request body only after the Gitar gate, so Gitar's first review never saw it, and a body edit makes no new check run | Fixed. The marker comes from the pack's `challengeMode` and is in the body when the pull request is created |
| Own review | When the marker has to be added to an existing pull request, an earlier Gitar verdict could still be read as current | A verdict counts only if its comment is newer than GitHub's `lastEditedAt` for the body. This holds after a crash and with clock skew |
| Own review | A late-marking fallback after the gates was still there | Removed. A verdict whose mode differs from the pack's is refused as `challenge_mode_mismatch`, and nothing is edited |
| SonarQube | Gate passed, 93.0% coverage on new code, no new issues | |

Tirion: 9 runs in 5 sessions, 11.46M input and 125K output tokens, $5.63.

## [#18](https://github.com/Prashant-thakur77/sunset-shift/pull/18) Triage, failure memory and autonomy

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A lesson expired right after it was activated, and an expired lesson could be activated again | Fixed. Activation restarts the unused count, an expired lesson must be proven again, and candidates have their own 60-night limit |
| Gitar, bug | Which module used which lesson was kept only in memory, so a refusal after a restart did not demote the lesson | Fixed. Each use is saved in the store, with a test on a new store instance |
| Gitar, bug | A demotion did not restart the candidate's 60 nights | Fixed, with a test |
| SonarQube | S8786, a slow regular expression in the failure signature | Replaced with string code |
| SonarQube | Gate passed, 94.2% coverage on new code | |

Tirion: 4 runs in 4 sessions, 3.24M input and 61K output tokens, $1.45.

## [#20](https://github.com/Prashant-thakur77/sunset-shift/pull/20) Clerk and the sunrise report

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The email's `effect()` key used the report hash, which changes between Clerk runs (a rephrased summary, new evaluation scores), so a restart could send a second email | Fixed. The key is the epoch, and the first report of the night is saved and reused on a restart, with a test using stubs that answer differently on each call |
| SonarQube | Gate passed, 93.8% coverage on new code, no new issues | |

Tirion: 4 runs in 2 sessions, 4.20M input and 81K output tokens, $1.67.

## [#21](https://github.com/Prashant-thakur77/sunset-shift/pull/21) JUnit 5 pack and the test-migration mode

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, security | The test-plugin allow-list matched plugins by `artifactId` only, so a same-named plugin from another group was dropped before the POMs were compared | Fixed. Plugins match on `groupId:artifactId`, executions bound outside the test phases are refused, and plugin dependencies must be known JUnit 5 provider coordinates |
| Gitar, security | An attribute on `groupId` or `phase` parsed to a node that read as "not set", which reopened the same hole | Fixed. A value that is not plain text (attributes, children, a repeated element) is refused |
| Own review | This repository's review rule treated the crew's own test fixtures as frozen tests | The rule now allows changes to `packages/**/fixtures/**` when the pull request is not a migration of a target repository |
| Own review | After #17 merged, the verdict carried both `mode` and `requiresApproval` | Both kept. A test-migration verdict carries `mode: "test-migration"`, so the Gatekeeper accepts it |
| SonarQube | Gate passed, 88.2% coverage on new code, no new issues | |

Tirion: 20 runs in 8 sessions, 16.80M input and 165K output tokens, $7.72. One recipe run was repeated by hand outside the sandbox to confirm the result: 9 tests passed and 1 was skipped.


## [#23](https://github.com/Prashant-thakur77/sunset-shift/pull/23) Chat approvals

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, rule | A chat post left no trace the chat service could be asked about, so after a crash the crew could not tell whether an approval request had already been posted | Fixed. Every post carries an `ss:<12 hex>` marker from its `effect()` key. With `SLACK_BOT_TOKEN` and `SLACK_CHANNEL_ID`, or `DISCORD_BOT_TOKEN`, the reconcile step reads the channel back and finds the marker. Without a bot token it records `chat.reconcile_local_only` |
| Gitar, edge case | The webhook waited for the `response_url` update, up to 15 s, before answering Slack, so Slack could time out and show the press as failed | Fixed. The webhook answers 200 first and updates the message afterwards |
| SonarQube | S8786, a slow regular expression in the chat delivery code | Replaced |
| Own review | A Java test failed now and then: harness input files sat in a shared cache folder that a concurrent compile could delete | Fixed in the product. Input files are written in each run's own folder |
| SonarQube | Gate passed, 88.3% coverage on new code | |

Tirion: 6 runs in 2 sessions, 4.28M input and 80K output tokens, $1.96.

## [#24](https://github.com/Prashant-thakur77/sunset-shift/pull/24) Night Control dashboard

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The burn-down counted every terminal event, so a module refused once and then merged lowered the count twice | Fixed. One terminal time per module, the last one |
| Gitar, bug | The 5 s refresh and each new log line rebuilt the tiles and buttons, so keyboard focus fell back to the top of the page | Fixed. The focused control is found again after each redraw |
| Gitar, bug | `pnpm dashboard` served a page whose `/app.js` had never been built | Fixed. The script builds the browser files first |
| Gitar, security | No `Host` header check, so a page on another site could read the night data through DNS rebinding | Fixed. Requests whose `Host` is not the loopback name or the configured host get 421 |
| Gitar, bug | With `--host 0.0.0.0` the new check refused every request | Fixed. A wildcard bind needs an explicit allowed host, or the server refuses to start |
| Gitar, rule | External writes go through `effect()` | Passed. The approval write uses the gateway |
| Own review | The dashboard read three event kinds the crew never emits (`heartbeat`, `night_finished`, `step_resumed`) | Fixed. It reads `controller.heartbeat`, `controller.night_ended` and `controller.resubmitted`. The module in progress is found by looking up `repo/module` in the night's modules, never by splitting on `/` |
| SonarQube | Gate passed, 92.8% coverage on new code | |

Tirion: 7 runs in 4 sessions, 7.91M input and 125K output tokens, $2.80.

## [#25](https://github.com/Prashant-thakur77/sunset-shift/pull/25) Dispatcher, night controller and the `sunset` command

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | Merged modules were planned again every night: the plan read only the skip list and the last night's carry-over | Fixed. A done ledger in `SUNSET_HOME/state/done/<repo>.json`, keyed by repo, module and pack, records merged and skipped modules, and the plan leaves them out |
| Own review | The release gate could be passed as `not_applicable` by a module whose patch did not come from a codemod | Fixed. `not_applicable` is accepted only for `patchSource: "codemod"`, and a worker patch without a Tirion session id is refused |
| Own review | The before-snapshot of a module was taken from the working tree, which could hold changes from an earlier attempt | Fixed. The snapshot is restored from the base commit with `git restore --source` |
| SonarQube | S8707, path traversal through the `--runs-dir` argument | Fixed. The folder must be inside the repository or `SUNSET_HOME` |
| Test | The controller was killed with SIGKILL at 7 points of a night and started again | Each restart finished the night with every module ending once and no effect repeated |
| SonarQube | Gate passed, 90.7% coverage on new code | |

Tirion: 11 runs in 6 sessions, 36.02M input and 314K output tokens, $9.14. One session was stopped by the memory limit and resumed.

## [#27](https://github.com/Prashant-thakur77/sunset-shift/pull/27) Judge kill test, chaos soak and control run

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, edge case | On the restart run, a Tirion stand-in that crashed counted as a success, and a failed spawn had no error handler | Fixed. Any non-zero exit or signal from the stand-in is a dead worker, and a spawn error is handled |
| Gitar, rule | External writes go through `effect()` | Passed |
| Soak | 20 kills, seed 7 | 0 side effects repeated, 0 modules lost, slowest recovery 5.7 s |
| Control | 5 kills, seed 7, reconcile turned off | 3 side effects repeated. The reconcile step is what stops them |
| Own review | 17 of the 20 soak kills landed before a write, and no kill landed inside an agent step | Open. Task 023 part 2 spreads the kills evenly before, during and after writes |
| Own review | The judge's summary counts the start of a step as a finished step, so seed 12 prints 2 finished and 1 read from the journal | Open. Task 023 part 2 counts only recorded steps and fails when a finished step runs again |
| SonarQube | Gate passed, 89.9% coverage on new code, 0 new issues | |

Tirion: 3 runs in 2 sessions, 2.83M input and 43K output tokens, $1.03.

## [#28](https://github.com/Prashant-thakur77/sunset-shift/pull/28) Repository overrides from `.sunset.yml`

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, quality | No test reached the alias check: every alias case also declared an anchor, and the anchor was refused first | Fixed. A case with an alias and no anchor is refused with a message that names aliases and the line |
| Own review | After #27 merged, the branch conflicted in `docs/deviations.md` | Rebased, both sets of notes kept, 1,270 tests passed again before the merge |
| SonarQube | Gate passed, 92.3% coverage on new code, 0 new issues | |

Tirion: 2 runs in 2 sessions, 5.33M input and 44K output tokens, $1.35.

## [#30](https://github.com/Prashant-thakur77/sunset-shift/pull/30) Plain night log and the morning report

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, edge case | Writing the plain night log could throw after the event was already saved, so a retry would save it twice | Fixed. The plain-log write is best-effort and records `plain_log_failed` instead of failing the event |
| Gitar, bug | The queued count added every `controller.planned` event, so a restarted night counted its modules twice | Fixed. The report takes the largest plan, not the sum |
| Gitar, bug | A merged module was counted toward every pack the repository moved | Fixed. Merges are counted per pack |
| Gitar, bug | The log-order check accepted any single step backwards as a midnight wrap | Fixed. Only an evening-to-morning wrap is accepted |
| Own review | The plain-log guard test found event kinds with no plain line: the chaos kinds, `overrides_applied` and `dispatcher.repo_parked` | Fixed. Each has a plain line or is on the quiet list |
| Own review | CI could not find the golden `night-shift.log` because `*.log` is ignored | Fixed. The golden log is tracked with a `.gitignore` exception |
| Own review | After #28 merged, the branch conflicted with main and CI did not run | Rebased. One push went out before the rebased suite had finished; its failing test was fixed in the next commit |
| SonarQube | Gate passed, 94.7% coverage on new code, 0 new issues | |

Tirion: 4 runs in 3 sessions, 14.02M input and 129K output tokens, $3.38.

## [#29](https://github.com/Prashant-thakur77/sunset-shift/pull/29) Evaluation harness: seeded sample, three arms and the oracle

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | With `--from-night`, the crew arm read its outcomes from the cell's empty home, so the needs-a-person, state and finding counts came out empty | Fixed. Outcomes are read from the night being read back |
| Gitar, security | The fake crew pushed with plain `git push`, outside `effect()`, and with the default remote base could reach github.com | Fixed. Fake mode refuses any remote that is not a local path, and the push goes to the validated remote |
| Gitar, bug | Tirion's spend was recorded as $0 when the diff step failed, so the run's hard cost cap undercounted | Fixed. The infrastructure failure keeps the cost |
| Gitar, quality | The harmless-patch and empty-patch oracle tests passed even when the patch never applied | Fixed. Those tests assert that the oracle reported no error |
| Gitar, security | pytest 8.3.4 has a published CVE | Upgraded to 9.0.3 |
| Gitar, later rounds | Oracle inputs, paths and arguments were not validated, oracle stderr and errors could carry secrets, and remote URLs could carry credentials | Fixed over three rounds: one path check for every evaluation input, stderr and `oracle.json` errors redacted, URL credentials redacted and refused |
| SonarQube | Gate failed twice on the security rating: the night's child process got a `PATH` that included a writable folder (rule S4036) | Fixed. Node starts tsx by its absolute path, and the child `PATH` holds only the fixed system folders |
| Own review | The real MigrationBench scorer needs Docker, which Tirion's sandbox does not have, so "the oracle wrote no report" could not be reproduced there | Tested with a stand-in scorer; the real scorer runs outside the sandbox |
| Own review | After #30 merged, the branch conflicted in `docs/deviations.md` | Rebased, both sets of notes kept, 1,348 tests and the Python evaluation tests passed again |
| SonarQube | Gate passed, 94.6% coverage on new code, 0 new issues | |

Tirion: 8 runs in 6 sessions, 16.11M input and 164K output tokens, $4.33.

## [#32](https://github.com/Prashant-thakur77/sunset-shift/pull/32) Chaos mode for a supervised night, the live kill test and the soak

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The chaos soak's exit code ignored steps that ran again after a restart, unlike the judge kill test | Fixed. The soak fails when any finished step runs again, and its summary says how many |
| Gitar, security | The crew's pid was checked with a loose substring match, so a reused pid could get an unrelated process killed | Fixed over four rounds. The program must be `node` or `tsx`, the crew's entry must be followed by `night` or `resume`, an entry path with spaces is read whole, an unlisted Node option before the entry no longer hides it, and the monkey never kills its own pid |
| Gitar, bug | The restart time was taken from any later event, which could be the dying crew's own last line | Fixed. Recovery is measured to the restarted crew's first event |
| Gitar, bug | The CSV dropped the repeated and lost flags when no kill landed | Fixed |
| Gitar, bug | A crew that never restarted was written as 0.0 s recovery | Fixed. It is written as no restart |
| Own review | On main, the kill test could print more finished steps than steps read from the journal, which reads as a redone step | Fixed. The run fails if a finished step runs again, and the summary counts only recorded steps |
| Soak, on main after the merge | 20 kills, seed 7: 6 of the whole crew, 7 of one agent, 7 of the Tirion worker; 11 before a write, 4 during, 5 after | 0 side effects repeated, 0 modules lost, 0 finished steps run again, recovery median 3.9 s and slowest 4.1 s. One line per kill in `results/chaos.csv`. This closes the two open items of #27 |
| Control, on main after the merge | 5 kills, seed 7, reconcile turned off | 3 side effects repeated, in `results/chaos-control.csv`. The reconcile step is what stops them |
| SonarQube | Gate passed, 85.5% coverage on new code | |
| Gitar | Approved, 10 of 10 findings closed | |

Tirion: 9 runs in 6 sessions, 13.26M input and 126K output tokens, $3.48.

## [#33](https://github.com/Prashant-thakur77/sunset-shift/pull/33) Sunrise report and approval requests posted to chat

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, edge case | A failed chat post after an approval was filed made the filed request look like a failure | Fixed. The approval stays filed, the failure is caught and logged as `chat_approval_failed`, and the store stays the source of truth |
| Gitar, bug | The dashboard read `config/nightly.json` from the working directory and fell back to port 4180 without a word | Fixed. The file is found from the repository root, and a missing or broken file prints one line before the fallback |
| Full check | Install, typecheck, lint, coverage and build | All passed; `chat-wiring.ts` at 96.9% line coverage |
| SonarQube | Gate passed, 90.0% coverage on new code | |
| Gitar | Approved, 2 of 2 findings closed | |

Tirion: 2 runs in 2 sessions, 1.94M input and 27K output tokens, $0.78.

## [#34](https://github.com/Prashant-thakur77/sunset-shift/pull/34) Judges' guide, architecture, operating guide and the run record

| Source | Finding | Result |
| --- | --- | --- |
| SonarQube | Gate passed | |
| Gitar | Approved, no findings | |

Docs, results and configuration only; no Tirion runs.

## Smoke night on the fleet, 18 December 2026 (UTC)

Before the first long night, the crew ran on five small fleet repositories (`enumstatemachine`,
`TLVCodec`, `fhnw-verneauth`, `javasist-demo`, `a-vaadin-helper`) with a $0.60 cap and Tirion on
Claude Haiku 5.5. Scout, Characterizer, codemod, Migrator, Challenger and Clerk all ran on real
code, and the sunrise report reached Discord. Nothing merged. What it showed:

| Finding | Result |
| --- | --- |
| The Migrator's Tirion profile named a config set that did not exist, so admission failed in under a second | Config set added on the machine; the admission trial then passed |
| Tirion built against `~/.m2` with no network, so it could not verify a dependency bump, and a permission stop was parked as `same_patch` | Fixed in the next pull request: the crew resolves dependencies itself, outside the sandbox |
| A parent POM (packaging `pom`) was parked for missing coverage, and every module depending on it with it | Fixed in the next pull request |
| The night process stayed alive after the night ended | Fixed in the next pull request |
| The plain log printed each parked module twice | Fixed in the next pull request |
| The mutation tester's jar was missing from the crew's Maven repository | `scripts/prime-maven.sh` run on the machine |

Tirion in the smoke night: 5 Migrator and Test Keeper runs plus the admission trial; the night recorded $0.23 spent.

A second smoke run on the fixed branch (`fleetman-webapp`, `spring-boot-hashids`, `contargo-types`) got
further: on `fleetman-webapp` the codemod build compiled and passed on JDK 17, the Test Keeper wrote
characterization tests, and the Gatekeeper opened them as a test-only pull request on the fork
([sunset-shift-fleet/fleetman-webapp#1](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/1)),
which the fork's SonarQube scan passed and Gitar approved. The process exited on its own. It also
found two more problems, fixed on the same branch:

| Finding | Result |
| --- | --- |
| The Test Keeper's Tirion run reserved $0.07 and spent $0.72, so the night ended at $0.94 against a $0.80 cap | Each Tirion run now gets `TIRION_SESSION_COST_CAP_USD` set to its reservation |
| The Characterizer's Java reader rejected a valid JUnit 4 file in `contargo-types` | Fixed in the parser, with a fixture of our own |

## [#35](https://github.com/Prashant-thakur77/sunset-shift/pull/35) What the first fleet night showed: offline builds, hard per-run caps and the fleet roster

| Source | Finding | Result |
| --- | --- | --- |
| Smoke night | Tirion could not build: no network, and Maven writes into its repository even offline | Fixed. Tirion builds with a repository inside its worktree and the crew's repository as a read-only tail (`-Dmaven.repo.local.tail`), measured to work inside the sandbox; the crew downloads new dependencies itself |
| Smoke night | A run stopped by a sandbox permission prompt was parked as a repeated patch | Fixed. It is an environment retry |
| Smoke night | Parent POMs were parked for missing coverage; the Scout's packaging never reached the pipeline | Fixed |
| Smoke night | The night process stayed alive after the night ended | Fixed. Measured: the next smoke run exited on its own with code 0 |
| Smoke night | A Tirion run spent $0.72 against a $0.07 reservation | Fixed. Each run gets `TIRION_SESSION_COST_CAP_USD`; a real cap stop was measured and matches what the crew detects |
| Smoke night | The Java reader took `toString` for a closing bracket | Fixed |
| Gitar, bug | A cap-stop text on a successful run would have dropped its patch | Fixed. Only failed runs count as cap stops |
| Gitar, bug | A resumed run could spend its whole reservation again after an estimated settlement | Fixed. An estimate counts as fully spent |
| Gitar, bug | A cap stop before launch settled nothing that the call had already spent | Fixed |
| Gitar, edge case | A failed write of `info/exclude` decided whether a worktree was healthy | Fixed. It is its own event |
| Gitar, quality | A constant split a function from its doc comment | Fixed |
| SonarQube | Gate passed, 91.1% coverage on new code | |
| Gitar | Approved, 5 of 5 findings closed | |

Tirion: 4 runs in 4 sessions, 12.09M input and 105K output tokens, $2.74 (the review fixes ran on Claude Haiku 5.5 for $0.03).


## [#36](https://github.com/Prashant-thakur77/sunset-shift/pull/36) Journal for #35, task briefs 028-030 and the run record

| Source | Finding | Result |
| --- | --- | --- |
| SonarQube | Gate passed | |
| Gitar | Approved, no findings | |

Docs and task briefs only; no Tirion runs.

## [#37](https://github.com/Prashant-thakur77/sunset-shift/pull/37) Each crew role as its own Omega agent

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The handoff journal was keyed by a counter that restarts with the process, so a restart that took another path could replay a handoff or hide a new one | Fixed: each handoff is keyed by `from`, `to`, `attempt`, patch hash and gate pass |
| SonarQube | Gate passed, 95.1% coverage on new code | |
| Own check | `defineTeam` with `handoff: "previous"` is a straight line and cannot express refusal, Triage, then another Migrator attempt | The retry loop stays in `runModule`; each role is its own agent call. Recorded in deviation 016 |

Tirion: 2 runs, 2.61M input and 39K output tokens, $0.73 (Sonnet for the task, Haiku for the review fix).

## [#38](https://github.com/Prashant-thakur77/sunset-shift/pull/38) Four module stops found on a measured fleet night

A short night on three fleet repositories ended after 4 minutes with all 5 modules parked, each for a different reason in the crew's own code. Three more short nights checked the fixes.

| Source | Finding | Result |
| --- | --- | --- |
| Measured night | The manifest lookup read `runs/README.md` as an epoch (`ENOTDIR`) | Fixed: only epoch-named folders are read |
| Measured night | A module with no tests has no `jacoco.xml` and parked | Fixed: it counts as 0% coverage and goes to the Test Keeper, with the module's classes listed |
| Measured night | OpenRewrite's warning about the reactor's own module failed a build that succeeded | Fixed |
| Measured night | A command outside the worktree stopped Tirion, and the crew restarted it three times | Fixed: the same session resumes with a note, at most twice per attempt |
| Probe | Tirion's sandbox refuses even `mktemp` in `/tmp` | Tirion gets `TMPDIR` inside the worktree, in `.sunset-tmp`, kept out of patches |
| Measured night | The Test Keeper ran on Tirion's default model, not the night's; one run had cost $0.72 | Fixed |
| Gitar, bug | The reactor match had no boundary, so `com.acme:core-extra` could hide behind `com.acme:core` | Fixed |
| Gitar, edge case | An unreadable source tree escaped as an exception | Fixed: it stops with `coverage_unavailable` |
| SonarQube | Gate passed, 94.6% coverage on new code | |

Tirion: 6 runs, 7.43M input and 87K output tokens, $1.11 (Sonnet for the four fixes, Haiku for the five follow-ups at $0.01 to $0.03 each).

## [#39](https://github.com/Prashant-thakur77/sunset-shift/pull/39) Pace a night's budget across its window

A night used to spend as fast as modules finished, so a long queue reached the 80% soft stop early and then sat idle until the window closed. With `paceBudget` on in `config/nightly.json`, the night starts a new module only while `spent + reserved < nightCap × f + repoCap`, where `f` is the share of the window already gone. The soft stop and the hard cap are unchanged and still win. Each hold is logged as `budget_paced` and its end as `budget_unpaced`, so the morning report shows how long pacing held work back.

The same pull request adds the second fleet batch: 80 more repositories set up in the fleet organisation from the benchmark sample, each with its SonarQube project. One sampled repository was left out because its base commit no longer exists upstream.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A pacing hold kept the idle round from forcing the dependency gate, so a real dependency cycle ran until `window_end` instead of parking | Fixed: the gate decision no longer depends on pacing |
| Gitar, bug | After a restart of a compressed night, the window start reset to the restart time | Fixed: the start comes from the run's first `night_started` event |
| Gitar, edge case | A hold that ended without a new module (the held module parked) never logged `budget_unpaced` | Fixed: logged at the first round with nothing held |

SonarQube gate passed at 89.2% coverage on new code.

Tirion: 2 runs, 2.65M input and 58K output tokens, $0.64 (Sonnet for the feature, Haiku for the three fixes at $0.03).

## [#40](https://github.com/Prashant-thakur77/sunset-shift/pull/40) Let Night Control answer at a configured public address

Night Control listens only on `127.0.0.1:4180`, so the approval links in Discord and Slack could not be opened from a phone. The dashboard is now reached through a Cloudflare Tunnel at an `https://` address on the owner's domain, set in `DASHBOARD_PUBLIC_URL`. The server's DNS-rebinding check accepts that host, and that host's `https` origin, besides the loopback names; chat messages link to the public address when it is set. The Approve and Reject buttons still need `DASHBOARD_APPROVAL_TOKEN`. Before this change the tunnel had to rewrite the `Host` header to pass the check.

Tirion's sandbox may not edit `.env*` files, so the two new variables were added to `.env.example` in a separate commit by hand.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, security | A plain `http://` origin was accepted for the public host | Fixed: plain `http` is the same origin only on a loopback name |
| Gitar, bug | `chatConfigFromEnv` threw on a malformed `DASHBOARD_PUBLIC_URL` | Fixed: the night refuses it at startup, naming the variable but not its value, and chat links fall back to loopback |
| Gitar, test | The secret-leak assertion could never fail | Fixed |
| Gitar, test | A test title promised a fallback the test did not check | Fixed, with tests for the unset and Discord cases |

SonarQube gate passed at 97.8% coverage on new code.

Tirion: 2 runs, 2.43M input and 29K output tokens, $0.05 (Haiku).

## [#42](https://github.com/Prashant-thakur77/sunset-shift/pull/42) Pace toward the soft stop

A paced night held its allowance to the cap times the share of the window that had passed. The crew stops starting modules at 80% of the cap, so a paced night could reach the soft stop only in the window's last minutes and left most of its budget unused. The allowance is now the repository cap plus the rest of the soft-stop line, spread over the window, so a night that keeps working reaches the soft stop as the window ends.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, quality | The new `runNight` test could not reach the soft stop and also passed on the old formula | Replaced with a test whose outcome differs between the two formulas |

SonarQube gate passed at 100% coverage on new code.

Tirion: 2 runs, 1.06M input and 24K output tokens, $0.04 (Haiku).

## [#43](https://github.com/Prashant-thakur77/sunset-shift/pull/43) SonarQube sources for the Scout and the Characterizer

The night's Scout had the SonarQube MCP client in its type but was never given one, and the Characterizer never received the open issues it can use. The wiring now starts the SonarQube MCP server in Docker for the Scout's coverage and gate, and fetches each module's open issues through the Web API for the Characterizer, falling back to the Web API when the MCP server is not available. A live probe through the same wiring listed 18 MCP tools, read the gate and returned coverage for 122 files.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | When the reactor could not be read, issues already fetched for the module were dropped | Fixed: the fetched issues are kept, with a test |

SonarQube gate passed at 87.7% coverage on new code.

Tirion: 2 runs, 2.39M input and 55K output tokens, $0.09 (Haiku).

## [#44](https://github.com/Prashant-thakur77/sunset-shift/pull/44) Production classes only, and modules already on the target

A development night refused a correct patch with `class_version_wrong`: the check read Groovy test classes that the build compiles for an older release. The class-version check now reads only production output under `target/classes`. A module whose build already targets the release asked for is skipped with a reason that names that release, instead of an empty patch that later failed as `same_patch`.

| Source | Finding | Result |
| --- | --- | --- |
| Development night | A correct patch refused because of test classes | Fixed |
| Development night | A module already on Java 17 produced an empty patch and a misleading refusal | Fixed: skipped as already on the target release |
| Gitar, quality | A test created the same `core/target/classes` directory twice | Replaced with a reactor case that has test classes, so the test checks what it names |

SonarQube gate passed at 100% coverage on new code.

Tirion: 2 runs, 1.49M input and 22K output tokens, $0.04 (Haiku).

## [#45](https://github.com/Prashant-thakur77/sunset-shift/pull/45) Ask a person to approve a reviewed pull request, not an unseen patch

A merge that needed a person filed its approval before the Gatekeeper opened the pull request, before SonarQube analysed it and before Gitar reviewed it. The person was asked to say yes to a change they could not see. Now the crew opens the pull request, runs every check, and only then asks, with the link and the results. A later night merges only the head that was approved; a push after the approval files a new approval for the new head.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A module parked because its head moved lost the state that carries it to the next night | Fixed: the park keeps the approval, the carry-over and the verdict |
| Gitar, bug | A pending approval for a moved head was requested and announced again every night | Fixed: it is reported as pending, not requested again |

SonarQube gate passed at 93.6% coverage on new code.

Tirion: 2 runs, 2.21M input and 23K output tokens, $0.71 (Sonnet).

## [#46](https://github.com/Prashant-thakur77/sunset-shift/pull/46) Give the Clerk and Triage a real model through Omega within the night's budget

Every crew role was an Omega agent, but none had a real model: two hooks built for one, the Clerk's summary line and Triage's call on a refusal no rule matches, were never wired. Both now call Claude Haiku 5.5 through Omega's provider, wrapped so each call reserves in and settles into the night's spend ledger. A refused, failed or timed-out call falls back to the template line or to `park`, and says so in an event. One live call outside the test suite rewrote a report line in 5.6 s with every number kept; the ledger recorded $0.0005.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A signal already aborted before the call was ignored, and the abort listener was never removed | Fixed: an aborted signal stops the call before the provider or the budget is reached, and the listener is removed when the call settles |
| Merge with main | `wiring.ts` changed on both sides | Resolved by Tirion, keeping both changes |

SonarQube gate passed at 86.2% coverage on new code.

Tirion: 4 runs, one lost its connection, 5.17M input and 48K output tokens, $0.89 (Sonnet and Haiku).

## [#47](https://github.com/Prashant-thakur77/sunset-shift/pull/47) Make the morning report a verdict, grouped actions and honest counts

A real development night showed where the morning report left the reader to do the work: it printed the configured window instead of the night's real times, said nothing was refused after the Challenger refused two attempts, listed one parked dependency five times under "Needs you", and filled "What went wrong" with two missing optional keys. The report now opens with a verdict built from the facts, groups "Needs you" by root cause, counts refused attempts as well as refused modules, moves missing optional keys to one "Not configured" line, and gives each pull request one card with its checks, Tirion's cost and its tokens.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The cost of a session with a permission resume was recorded as a partial sum when an earlier call was only estimated | Fixed: when any call of the session was estimated, the cost is left out and the report says "not recorded" |
| Gitar, bug | A second approval for the same parked module became a separate item | Fixed: every approval for a parked module attaches to it |
| Gitar, bug | A window configured in a zone other than UTC was always replaced by the real UTC times | Fixed: the real times are shown in the configured zone |
| Gitar, bug | The verdict counted only approvals when any approval existed | Fixed: it also counts the other needs |
| Gitar, bug | Token counts just under a million printed as "1000K" | Fixed: they print as "1.0M" |
| Review before merge | The merged and pull request sections repeated each check row | Fixed: each pull request's checks are shown once |

SonarQube gate passed at 90.8% coverage on new code.

Tirion: 3 runs, one stopped on a permission prompt and was resumed, 11.52M input and 113K output tokens, $1.63 (Sonnet).

## [#50](https://github.com/Prashant-thakur77/sunset-shift/pull/50) Save each Scout report and reuse it after a restart

The first real night of 2026-12-20 found a step that did not carry on after a crash. The controller ran out of heap while scouting repository 106 of 109; the supervisor restarted it, and the restart scouted all 109 again from the first one, about 27 minutes of finished work. The Scout now writes each repository's report to `SUNSET_HOME/scout/<epoch>/` as soon as it is made, with the commit it describes, and a restart reuses it when the clone's `HEAD` is unchanged (`scout.reused`). `realReports()` also closes any MCP transport still open after each repository.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The size limit on a saved report was checked after the whole file had been read into memory | Fixed: the file's size is checked first and an oversized file is never read |
| Gitar, quality | A saved report had no format version, so an older shape could be reused after an upgrade | Fixed: reports carry `version: 1`, and a missing or different version is ignored with `scout.cache_ignored` |

SonarQube gate passed at 95.3% coverage on new code.

Tirion: 3 runs, the first got no task because the prompt file path was wrong, 0.81M input and 17K output tokens, $0.47 (Sonnet).

## [#51](https://github.com/Prashant-thakur77/sunset-shift/pull/51) Skip Java test files whose annotations nest too deep to parse

The same night then ran out of heap three more times, with 5 GB as well as 2 GB, always on `springdoc-openapi`. One of its test files nests annotations seven deep inside an array, and the Java parser's cost roughly doubles with each level: for one annotation, 252 ms and 210 MB at depth 4, 2985 ms and 1025 MB at depth 7. The test inventory now measures annotation nesting with a single-pass scanner before parsing, and a file nested deeper than 4 is not parsed. It is still listed with its sha256, so the frozen-test hash check still refuses any change to it, and it gets an inventory error that says why. The whole springdoc inventory now finishes: 6,019 files, 744 test methods, 51 files not parsed.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, suggestion | After an unterminated string literal the scanner skipped a newline without counting it, so the reported line could be one too low | Merged so the night could restart on the fix before its window; given to Tirion as task 042 |

SonarQube gate passed at 98.2% coverage on new code.

Tirion: 1 run, 0.53M input and 10K output tokens, $0.24 (Sonnet).

## [#52](https://github.com/Prashant-thakur77/sunset-shift/pull/52) Count the newline after an unterminated literal in the annotation scanner

The Gitar review of #51 found that the annotation depth scanner stepped over a newline without counting it after an unterminated string or character literal, so the line reported for a file over the nesting limit could be one too low. The newline is now left for the main loop to count, and a backslash just before a newline inside a literal no longer hides it either. Both cases only arise in files that do not compile.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, suggestion | The backslash-before-newline path had no test | Added: a test with a backslash at the end of a line, then an annotation nested over the limit, checks the exact line |

SonarQube gate passed at 100% coverage on new code.

Tirion: 2 runs, 0.26M input and 3K output tokens, $0.17 (Sonnet).

## [#53](https://github.com/Prashant-thakur77/sunset-shift/pull/53) Post each morning report as a GitHub issue

The morning report lived in `runs/<epoch>/` and in an email, so there was no link anyone else could open. The Clerk now also renders it as GitHub Markdown and opens one issue per night, `Morning report: <epoch>` with the label `morning-report`, on the repository named by `reportIssueRepo` in `config/nightly.json`. The write goes through `effect()`, keyed by repository and epoch, and its reconcile step lists the labelled issues and matches the title, so a crew killed after GitHub accepted the issue finds it instead of opening a second one. A missing token, a refusal or a network error emits `report.issue_failed` and the night carries on.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, security | The Markdown copied each refused module's code hunk into an issue that may be public | Fixed: a refused module is one line with its check and evidence, the diff stays in the local `report.html`, and absolute local paths are replaced; a test checks both stay out of the Markdown while the HTML keeps the hunk |

SonarQube gate passed at 93.6% coverage on new code.

Tirion: 2 runs, 2.21M input and 32K output tokens, $0.77 (Sonnet).

## [#56](https://github.com/Prashant-thakur77/sunset-shift/pull/56) Post the morning report to the night-reports repository

The night's GitHub token belongs to the `sunset-shift-fleet` organization, so GitHub refused it on this repository with 403 and the report issue could not be posted. `reportIssueRepo` in `config/nightly.json` now names the public repository `sunset-shift-fleet/night-reports`, where the token may open issues, and the README links it.

SonarQube gate passed (configuration and docs only).

Tirion: 1 run, 0.14M input and 1K output tokens, $0.08 (Sonnet).

## [#57](https://github.com/Prashant-thakur77/sunset-shift/pull/57) Add a report command that posts a finished night's issue

`sunset report --epoch <date> [--post-issue]` renders a finished night's report again from its stored files and, with `--post-issue`, posts or finds its morning-report issue through `effect()`. It exits 0 when the issue is posted or found, 1 on a failure and 2 on a usage error. A night whose report issue failed (as on 20 December, before #56) can be posted afterwards without running the night again.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A usage error returned exit 2 whenever any argument was the word `report`, not only for the `report` command | Fixed: only the command name decides; a test runs `night` with `report` as a repository name |
| Gitar, bug | A failure writing the report files after a successful post was reported as a failed post | Fixed: the post has its own failure path; a later write failure emits `clerk.report_write_failed` and the command still exits 0, because the issue exists |
| CI | `plain-log.test.ts` found `clerk.report_write_failed` without a plain-log line | Fixed: the event has a formatter and a test |

SonarQube gate passed at 88.6% coverage on new code.

Tirion: 3 runs, 1.14M input and 23K output tokens, $0.86 (Sonnet, then Opus for the fixes).

## [#58](https://github.com/Prashant-thakur77/sunset-shift/pull/58) Map each Omega part the crew uses to its code

`docs/omega-map.md` lists every Omega part the crew calls (durable runs and stores, the tool journal, the side-effect ledger under `effect()`, the merge saga, the schedule and recovery commands, `SubagentSupervisor` and the delegated-work release gate for Tirion, the spend ledger, the permission controller, proof receipts and the promotion ledger, memory and Future AGI tracing), with the file and lines and what each does in a night. The README's judges table links it and notes that CI runs the ten-kill chaos soak on every push.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, suggestion | Several links pointed at a neighbouring line instead of the symbol named in the row | Fixed: each link is a line range that holds every part named in its row |

SonarQube gate passed (docs only). Written without Tirion: documentation only.

## [#59](https://github.com/Prashant-thakur77/sunset-shift/pull/59) Push the migration commit before opening its pull request

On the 20 December night every module that reached the Gatekeeper parked with `POST /pulls answered HTTP 422`. Nothing pushed the module's patch to its branch: the worktree held the change uncommitted, and the GitHub fake accepted a pull request for a branch that did not exist, so no test caught it. The fake now refuses a missing head branch and a head equal to its base. `pushPatch` in the GitHub client creates the branch at the base commit and commits the patch with the git data API inside `effect()`, and its reconcile reads the branch head and the marker in the commit message. The Gatekeeper pushes before it opens the pull request. An empty patch now ends the module as skipped with no GitHub write.

| Source | Finding | Result |
| --- | --- | --- |
| Review before the PR | The first version wrote each commit under a fixed author address that belongs to someone else's GitHub account | Fixed: GitHub sets the author from the token; a retry after a crash still leaves one commit on the branch |
| CI | `module_unchanged` and `gatekeeper.patch_pushed` had no plain-log line | Fixed: formatters and tests |
| Gitar, bug | The push read every changed file, but the approved patch's hash skips `target/`, `node_modules/` and the scratch folders, so build output could park the module or change the pushed commit | Fixed: the push uses the same skip list as the hash; a test with an untracked `target/classes/A.class` pushes only `pom.xml` |
| SonarQube gate | 3.2% duplicated new lines (limit 3%): `pushFiles` and `pushPatch` repeated the commit step | Fixed: one shared private method; duplication 0.0% |

SonarQube gate passed at 95.1% coverage on new code after the duplication fix.

Tirion: 5 runs, 4.18M input and 52K output tokens, $2.91 (Opus).

## [#60](https://github.com/Prashant-thakur77/sunset-shift/pull/60) Add night stats and a checksum check for stored nights

`pnpm night:stats --runs-dir runs --epoch <date>` reads a stored night's `events.jsonl` and prints when the night started and ended, its span, the longest stretch with no restart, the restart times, the largest gap between events inside the night, the minutes a module was running, each module's outcome counted once, the pull requests, the spend and the restarts. `--write-sums` writes a `SHA256SUMS` file for the night folder, and `--verify` names every changed, missing or added file and exits 1 if any differ, so a judge can check that `runs/` was not edited after the night.

| Source | Finding | Result |
| --- | --- | --- |
| First real run | `largest gap` was measured over the whole file and reported a gap before the night started | Fixed: only gaps between events inside the night count |
| First real run | Parked modules were counted three times, because the controller, the pipeline and the migrator each emit the end event | Fixed: one outcome per module, from the pipeline's last end event |
| Gitar, bug | Module time ran through a crash, so downtime counted as active minutes | Fixed: a running module's time stops at a restart and starts again at its next `module_started` |
| Gitar, bug | Symlinks were skipped, so `--verify` missed an added link | Fixed: `--write-sums` refuses a folder with a symlink and `--verify` reports one as added |
| Gitar, bug | Any read error under `--verify` was reported as a missing `SHA256SUMS` | Fixed: only a missing sums file gives that message; other errors name their file |
| Gitar, bug | A file name starting with two dots, such as `..env`, was rejected as unsafe | Fixed: only a `..` path segment is rejected |
| Gitar, security | A symlinked `--runs-dir` could point outside the allowed roots | Fixed: the folder is resolved before the check and the real folder is used |
| Gitar, suggestions | The night folder was returned before symlinks were resolved, and a bad folder name had a misleading message | Fixed |
| SonarQube gate | Security rating C: `tssecurity:S8707`, a file path built from command-line arguments | Fixed in four rounds: checked dates and folders, then known roots, then paths rebuilt from a trusted root and checked names, and last the night folder name rebuilt from the parsed year, month and day. Nothing was suppressed and the gate was not changed |

SonarQube gate passed at 93.2% coverage on new code, with no open issues.

Tirion: 7 runs, 2.59M input and 87K output tokens, $3.66 (Opus).

## [#61](https://github.com/Prashant-thakur77/sunset-shift/pull/61) Generate an evidence table of checks and Tirion fixes

`pnpm evidence --repo <owner/name>` reads every pull request's commits, check runs and Gitar verdicts through `gh`, maps the fix runs in `docs/tirion-runs.md`, and writes `docs/EVIDENCE.md`: one summary line built only from counts it computed, and one row per pull request that a check stopped or Gitar commented on. `--save-cache` and `--from-cache` let the page be rebuilt offline.

| Source | Finding | Result |
| --- | --- | --- |
| First real run | The script only looked for `gh` in the system folders | Fixed: `--gh <path>` and `EVIDENCE_GH` |
| First real run | 28 pull requests with Tirion fix runs showed no fix commits, because Gitar deletes and reposts its comment on each push, so its first verdict cannot be dated | Fixed: commits are counted after the first reviewed commit, and the page says so |
| Gitar, edge case | A cache with `"entries": null` fell back to live `gh` calls | Fixed: the cache shape is checked and a missing answer is an error |
| Gitar, bug | The Gitar label was written into a table cell without escaping | Fixed: every cell is escaped |
| SonarQube, code smell | A regular expression could backtrack | Fixed |

SonarQube gate passed at 92.4% coverage on new code.

Tirion: 4 runs, 1.13M input and 36K output tokens, $1.50 (Opus).

## Fleet night, 20 December 2026 (UTC)

The first full-fleet night, on `main` at e2381b5 (before #57 to #66), with a $12 night cap, a $1.20
repository cap and Tirion on the `value` config set (Claude Sonnet 5.5). Its files are in
[`runs/2026-12-20/`](../runs/2026-12-20/), and `pnpm night:stats --runs-dir runs --epoch 2026-12-20` prints the figures
below from them.

The controller started at 17:49 so the Scout could read 109 repositories before the window. Before
the window it ran out of heap three times while scouting (18:17, 19:09, 19:43) and `scripts/supervise.sh`
restarted it each time; three more restarts (18:37, 19:54, 20:38) were ours, to raise the heap limit to
5 GB and to pick up fixes from `main`. Each start reused the Scout reports already saved
(`runs/2026-12-20/supervise.log` lists every start and exit). The last start, at 20:38, planned the
night at 22:01 and ended it with `no_work` at 00:14, after 2 h 13 min with no restart and events at
most a minute apart. No one touched it from 20:38 until it ended.

| Figure | Value |
| --- | --- |
| Planned | 120 modules in 45 repositories; 417 more carried over by `maxModulesPerNight` |
| Started | 47: 0 merged, 39 parked, 8 skipped |
| Parked before starting | 73, because a module they depend on parked |
| Pull requests opened | 0 |
| Spend | $2.97 (the spend ledger and the `night_ended` event; this entry first said $2.79, the last `budget_checked` event, before the last runs settled) |

What it showed, and what changed:

| Finding | Result |
| --- | --- |
| No pull request was opened: the 7 modules that reached the Gatekeeper parked with `POST /pulls answered HTTP 422`, because nothing pushed the patch to its branch | #59 pushes the commit first. A compressed run on `enumstatemachine` with `main` on 21 December pushed the branch, opened [sunset-shift-fleet/enumstatemachine#1](https://github.com/sunset-shift-fleet/enumstatemachine/pull/1), saw the fork's SonarQube gate pass and Gitar approve, and asked for the first-merge approval |
| The night ended five hours before the window closed: `maxModulesPerNight` was 120, so the controller planned 120 modules and carried the other 417 over | #63 raises it to 600; the window and the budget caps still end a night |
| All 9 `same_patch` parks matched an earlier attempt whose Tirion run had failed or hit the session cost cap, so the patch had never been challenged | #65: a repeat counts only against a patch the Challenger refused |
| 8 of 9 Test Keeper runs and 13 of 26 Migrator runs stopped at the session cost cap: $1.20 / (3 attempts × 2) = $0.20 a run | The next night runs with a larger repository cap |
| `mvp4g2` failed to build on the old JDK with Maven 3.10.3, which rejects a duplicate dependency declaration that Maven 3.9.6 accepts | Nights and the evaluation now run Maven 3.9.6, MigrationBench's own version (`docs/deviations.md`) |
| 2 modules parked `manifest_tampered: manifest file is missing`: Omega memory held a manifest hash captured in another runs folder, and this folder had no copy | The check did its job; the launch seeds the manifests into the night's folder first |
| The morning report issue was refused (403): the night's token belongs to the fleet organisation | #56 moved the reports to [sunset-shift-fleet/night-reports](https://github.com/sunset-shift-fleet/night-reports); #57 posts a stored night's report, #64 and #66 hide local paths in it |

The morning report was posted at 01:25 UTC on 21 December with
`pnpm sunset report --epoch 2026-12-20 --post-issue` on `main` after #66, as
[sunset-shift-fleet/night-reports#2](https://github.com/sunset-shift-fleet/night-reports/issues/2).
That command appends its own events to `events.jsonl` and `night.log`. `SHA256SUMS` was written after
it, when the folder was copied into this repository, so `pnpm night:stats --runs-dir runs --epoch 2026-12-20 --verify`
checks the folder as committed. Tirion's own session store (`tirion-subagent-sessions.json` and
`tirion-subagent-sessions.json.encrypted`) stays out of the repository, as `.gitignore` says;
`tirion-sessions.jsonl`, the crew's record of each Tirion session it started, is included.

## [#63](https://github.com/Prashant-thakur77/sunset-shift/pull/63) Let a night plan every module the fleet has

On 20 December `maxModulesPerNight` was 120, so the controller planned 120 modules, carried the other 417 over and ended the night with `no_work` at 00:14 UTC, five hours before the window closed. The limit is now 600; the window and the budget caps still end a night, and `docs/operating.md` says so.

SonarQube gate passed (configuration and docs only).

Tirion: 1 run, 0.16M input and 2K output tokens, $0.19 (Opus).

## [#64](https://github.com/Prashant-thakur77/sunset-shift/pull/64) Hide local paths inside words in the report

The 20 December report showed a home-folder path in a park reason taken from Maven output (`-Djava.io.tmpdir="..."`), because only a word that starts with a path was hidden. A path that starts after `=`, `:`, `(` or a quote inside a word is now replaced with `<local path>`; addresses, repository names and Maven coordinates are unchanged.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, edge case | A word holding a local path and then an address (`--x=/home/u/a,https://h/a`) was skipped whole | Fixed: only the part before the address is searched |

SonarQube gate passed at 100% coverage on new code.

Tirion: 2 runs, 0.34M input and 10K output tokens, $0.48 (Opus).

## [#65](https://github.com/Prashant-thakur77/sunset-shift/pull/65) Count a repeated patch only against one the Challenger refused

All 9 `same_patch` parks on 20 December matched an earlier attempt whose Tirion run had failed or hit the session cost cap, so the repeated patch had never been challenged. `same_patch` now applies only when the earlier attempt with that hash was refused by the Challenger; a failed or cost-capped run counts as a failed attempt and the loop goes on to the attempt limit. The rule gives the same answer after a restart, from the journal's existing records.

SonarQube gate passed at 100% coverage on new code.

Tirion: 1 run, 0.75M input and 9K output tokens, $0.53 (Opus).

## [#66](https://github.com/Prashant-thakur77/sunset-shift/pull/66) Render a stored night's report with the current renderer

`sunset report` wrote and posted the Markdown rendered during the night, so #64 never reached the 20 December report. Every output is now rendered again from the saved facts; `report.saved.json` is unchanged, and a file that cannot be rendered falls back to the stored text with a `clerk.report_fallback` event. With it the 20 December report was posted as [sunset-shift-fleet/night-reports#2](https://github.com/sunset-shift-fleet/night-reports/issues/2).

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | After one failed render every later write used the stored text, so the issue link was lost from the files written after the post | Fixed: each write renders again, and the fallback event is emitted once |

SonarQube gate passed at 98.3% coverage on new code.

Tirion: 2 runs, 1.04M input and 16K output tokens, $0.91 (Opus).

## [#68](https://github.com/Prashant-thakur77/sunset-shift/pull/68) Score a verified pull request that waits for the first-merge approval in arm D

On a fleet's first night every repository's first merge waits for a person, so arm D of the benchmark found nothing merged and would have scored every repository at zero. The arm now takes each module that parked verified and waiting for the first-merge approval, fetches its pull request head, checks the SHA against the `approval_requested` event and merges it into the arm's own local clone before taking the diff. Nothing is pushed; a SHA mismatch, a failed fetch or a failed merge skips that pull request, and the result's notes name each one scored or skipped.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | Any approval wait qualified, not only the first-merge one | Fixed: only `first_merge` approvals are merged |
| Gitar, bug | A merge that failed without a conflict ran `git merge --abort`, which throws and failed the whole arm | Fixed: abort only when a merge is in progress; otherwise skip as `merge failed` and go on |

SonarQube gate passed at 97.0% coverage on new code.

Tirion: 2 runs, 1.01M input and 17K output tokens, $0.96 (Opus).


## [#70](https://github.com/Prashant-thakur77/sunset-shift/pull/70) Group the morning report's needs by cause and shorten its reasons

The 20 December report listed 40 "Needs you" bullets, each ending in raw Maven output. They are now grouped by the code that starts the reason, approvals first; each group has a heading with its count, one sentence on what it means and what to do, and one short line per module. Reasons are cut before the raw Maven output and at 160 characters; GitHub API paths are no longer hidden as local paths. The summary line names only states that are not zero, the greeting's window starts at the night's start event, and the five-line excerpt keeps the night's start line and drops restarts from before it.

Gitar approved with no findings. SonarQube gate passed at 92.5% coverage on new code.

Tirion: 1 run, 2.11M input and 30K output tokens, $1.50 (Opus).

## [#71](https://github.com/Prashant-thakur77/sunset-shift/pull/71) Group cost-cap stops and skipped modules in the morning report

Rendering the 20 December report again after #70 showed four more noisy spots. Stops at a Tirion run's cost cap have their own group with the role and the cap figures; "Skipped" is grouped by cause; a reason that starts with a local file path shows only the file name and position, and a Maven goal failure reads `maven-surefire-plugin test failed: ...`; repeated names and long hashes are shortened. A first run cut the reason at 160 characters before hiding the path, which left lines like `<local path> package…`; a second run fixed the order before the pull request was opened.

Gitar approved with no findings. SonarQube gate passed at 98.2% coverage on new code.

Tirion: 2 runs, 2.26M input and 31K output tokens, $1.60 (Opus).

## [#72](https://github.com/Prashant-thakur77/sunset-shift/pull/72) Score minimal migration as the headline and report maximal beside it

Scoring arms A and B gave 0 of 58 scorable cells. The logs showed why: `eval/score.py` called MigrationBench's `run_eval.py` without `--is_maximal_migration`, which defaults to 1, so each patch also had to raise every dependency to MigrationBench's reference versions. `Contargo/contargo-types` built on Java 17 with 272 tests and still failed because `slf4j-api` stayed at 1.7.25. The crew's goal is the move to Java 17, MigrationBench's minimal migration. `passed` is now the minimal result; `passed_maximal` is the maximal result, run only after a minimal pass, and the maximal scores already taken are reused.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A maximal run that failed returned before the oracle and turned a minimal pass into an infrastructure failure | Fixed: the maximal error is kept apart and the oracle still runs |

Tirion's sandbox has no pytest, so the eval tests (43 passed) ran outside it before each push. SonarQube gate passed at 100% coverage on new code.

Tirion: 2 runs, 1.03M input and 16K output tokens, $0.97 (Opus).

## [#74](https://github.com/Prashant-thakur77/sunset-shift/pull/74) Ask the Migrator for the smallest change that builds on Java 17

Arm B of the benchmark failed `fleetman-webapp` and `TLVCodec`, which the recipes alone passed, because it raised Spring Boot and other versions further than Java 17 needed and broke the build. The Java 17 pack's guide, which every Migrator task file includes, now asks for the smallest change: raise a version only when the build or tests fail without it, and to the lowest version that works. The rule went in after arms A and B were scored and before arm D ran; `docs/deviations.md` says so. Tirion's permission guard refused the first attempt, which edited the Migrator's agent file under `.tirion/agents/`; the rule went into the pack guide instead.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, quality | The guide's "Surefire 2.22.2 or later (3.x preferred)" contradicted the lowest-version rule | Fixed: the line names only the minimum |

SonarQube gate passed (no new code to cover).

Tirion: 4 runs in 3 sessions, $0.49 (Opus; the fix on Haiku).

## [#75](https://github.com/Prashant-thakur77/sunset-shift/pull/75) Report the night's final spend in night-stats

`pnpm night:stats` took the spend from the last `budget_checked` event, which comes before the last runs settle: for 20 December it printed $2.79 while the morning report, which reads the spend ledger, said $2.97. It now takes the `spentUsd` of the controller's `night_ended` event and falls back to the last budget check only when there is none. The 20 December entry above is corrected.

CI failed once on this pull request in a test it did not touch; the cause was a real bug, fixed in #76. The re-run passed.

SonarQube gate passed at 94.7% coverage on new code; Gitar approved with no findings.

Tirion: 1 run, $0.24 (Opus).

## [#76](https://github.com/Prashant-thakur77/sunset-shift/pull/76) Keep lesson ids intact through Omega memory's secret guard

Omega memory's write guard redacts any run of 13 to 19 digits, spaces and dashes that passes the Luhn check, as a possible card number. A random lesson id sometimes contains one (`mem_c1ce9c14-7544-4009-8805-54aef56ea051` became `mem_c1ce9c[REDACTED:pii.credit-card]aef56ea051`), and the crew stored each use of a lesson with the id as the record's content. When that happened, a refused module could not send the lesson it used back to `candidate`. The guard screens a record's `content` and only `metadata.fact`, so a use record now keeps the lesson id in `metadata.lessonId`; records written the old way are still read. The test uses that exact id with the real Omega store and guard.

SonarQube gate passed at 100% coverage on new code; Gitar approved with no findings.

Tirion: 1 run, $0.76 (Opus).

## [#78](https://github.com/Prashant-thakur77/sunset-shift/pull/78) Report whether a night's timestamps are in order

`pnpm night:stats` now says whether the log was written as the night happened: it counts, in file order, every event whose time is earlier than the line before it, and prints `timestamps in order: yes` or the count with the first step back. `--json` carries the same `outOfOrder` field. It is a report, not a check: `--verify` and the exit codes are unchanged. The 20 December log (8,841 events) is in order.

This run was recorded for the demo video. The brief file was given to Tirion by a relative path the wrapper could not read, so the session received only the standing rules; it found `tasks/060-night-stats-order.md` in the clone and followed it. The wrapper now resolves the path.

SonarQube gate passed at 100% coverage on new code (9 lines); Gitar approved with no findings.

Tirion: 1 run, $0.30 (Opus).

## [#79](https://github.com/Prashant-thakur77/sunset-shift/pull/79) Open Night Control on the night written to last

Night Control opened on the run folder with the latest date name. The night clone also holds folders for test nights dated 27, 28 and 30 December, which the launcher seeds with manifests the crew needs, so during the 21 December night the page, and every approval link sent to chat, would have opened on a test night. Nights are now listed by when their `events.jsonl` was last written; folders without one come last, and ties keep date order. `?epoch=` is unchanged.

Found while checking the launch: the 20 December logs committed in #67 also sat untracked in the night clone, which would have stopped the launcher's fast-forward. The clone's copy (identical apart from `SHA256SUMS` and two local Tirion session files) was archived before the launch.

SonarQube gate passed; Gitar approved with no findings.

Tirion: 1 run, $0.27 (Opus).

## [#83](https://github.com/Prashant-thakur77/sunset-shift/pull/83) Find foreign coordinates without a backtracking pattern

SonarQube Cloud had one open issue left on main, a major `typescript:S8786` in `codemod.ts`: the pattern that looks for a `group.id:artifact` coordinate in a Maven output line was not anchored, so a long line of dotted words with no `:` made it retry from every position. It is now a single pass over the line that checks the run of characters before each `:`. Before merging, the old pattern and the new check were compared on 2,000,000 random short strings built from the characters that matter (letters, digits, `_`, `-`, `.`, `:`, spaces and brackets), with no difference. A test runs a 50,000-character line in under 200 ms.

SonarQube gate passed at 96.9% coverage on new code (15 lines); Gitar approved with no findings and marked it medium risk, because it changes how the codemod reads Maven output.

Tirion: 1 run, $0.12 (Sonnet).

## Fleet night, 21 December 2026 (UTC)

The second full-fleet night, on `main` at 0f8e911, with a $40 night cap, a $4 repository cap and Tirion
on the `default` config set. Its files are in [`runs/2026-12-21/`](../runs/2026-12-21/), and
`pnpm night:stats --runs-dir runs --epoch 2026-12-21` prints the times, the module counts and the park reasons.

The supervisor started the controller once, at 18:00:29, so the Scout could read 109 repositories. The
night opened at 22:01:30 and stopped by itself at 04:46:16, after 6 h 44 min 45 s with no restart, no
error exit, events at most a minute apart and timestamps in order. No one touched it. The crew was
busy for 92.6 minutes of that time.

| Figure | Value |
| --- | --- |
| Started | 60 modules: 0 merged, 52 parked, 1 refused, 7 skipped |
| Parked before starting | 54, because a module they depend on parked |
| Pull requests opened | 4, all in the fleet organisation |
| Challenger refusals | 7 attempts |
| Spend | $32.51 on the ledger. $6.51 was reported by Tirion; $26.00 is the estimate for 39 sessions that never started |

The crew ran the whole window and merged nothing. The reasons, in the order they cost the most:

| Finding | Result |
| --- | --- |
| At 23:05 the first merge approval made the approval store create an encryption key and put it in the process environment. The Tirion session store had been opened without one, so every Tirion session after that failed to open it | [#89](https://github.com/Prashant-thakur77/sunset-shift/pull/89): the key is settled once, before either store opens |
| Those failed starts were each charged $0.67, the session cap. The pacer saw money going out, slowed the crew down, and modules used up their three attempts | #89: a session that never started costs nothing and uses no attempt |
| At least 6 finished migrations were thrown away as "unchanged": the patch was measured against the worktree the night before had left, not against the base commit, and the module was then recorded as done | [#90](https://github.com/Prashant-thakur77/sunset-shift/pull/90): measured against the base commit, and those modules are tried again |
| Build output (`target/`) in a repository without an ignore rule for it counted as part of the patch, so "the checks changed the patch" | #90: build output stays out of the patch |
| A frozen test file that did not exist at the base commit broke the checkout that restores it; a recipe that edited `.github/workflows/` got HTTP 403, because the crew's token may not change workflows | #90 handles both |
| Nothing noticed that one module after another failed for the same cause on our side | [#93](https://github.com/Prashant-thakur77/sunset-shift/pull/93): after a run of faults of our own the night stops, and the supervisor starts it again |
| The morning report showed the estimates as money spent, and did not say that 39 sessions never started or that the cause was the crew's own | [#88](https://github.com/Prashant-thakur77/sunset-shift/pull/88): the report names the machine's faults and restarts, and splits estimates from reported cost |
| One change passed every check, waited 5 h 40 min for a person, and could only have gone on the next night | [#95](https://github.com/Prashant-thakur77/sunset-shift/pull/95): a module goes on the same night when its approval arrives |

Some parks were right: `keti`, `neba`, `nalu`, `simple-json-rpc`, `copybook4java` and `lsql` do not
build or run a test on Java 8 as they stand, so there is nothing to compare a migration with.

The morning report was posted by the crew at 04:46 as
[sunset-shift-fleet/night-reports#3](https://github.com/sunset-shift-fleet/night-reports/issues/3).
`events.jsonl` holds one event from after the night: the approval of `mock-spring-bean`'s first merge at
09:38 UTC on 22 December. The owner approved that merge and asked for the crew's later merge requests to
be reviewed and approved on their behalf. `SHA256SUMS` was written after that event.

## [#88](https://github.com/Prashant-thakur77/sunset-shift/pull/88) Report the shift's real hours, restarts and machine faults

The 20 December report opened with "While you slept (17:50 to 00:14 UTC)", because it took the controller's first event, hours before the window, for the start of the shift. The 21 December report showed $32.51 as spent and did not name the fault behind most of its parks. The report now takes the shift's hours from the plan and the night's own end, says since when the crew was reading repositories, counts the supervisor's restarts from `supervise.log`, names sessions that never started, and splits the spend into what Tirion reported and what was estimated. Read over the raw logs of both nights, the new code found 39 sessions that never started and $26.00 of estimates on 21 December.

| Source | Finding | Result |
| --- | --- | --- |
| Check on the real logs, before the review | An approval given at 09:38 the next morning moved the end of the shift to 09:43 | Fixed: the shift ends at the night's end event |
| Gitar, bug | A night that was resumed and then killed was reported as ending when its first run ended, and an approval asked for later had a negative wait | Fixed: when a run started after the last end event, the latest event is the end |

## [#89](https://github.com/Prashant-thakur77/sunset-shift/pull/89) Keep one store key per process and charge nothing for sessions that never started

The fault that cost the 21 December night. Omega encrypts its stores with a key from `OMEGA_STORE_KEY`, or from its own key file when that is not set. The first merge approval of the night set the variable an hour in, and from then on the process could not read the Tirion session store it had written with the other key: 39 sessions failed before they started, each was charged its whole reservation, and the pacer slowed the crew down for money nobody had spent. The key is now set once, before any store opens. A run that ends without a session id settles at 0 and counts as a fault of the machine, not as one of the module's three attempts.

| Source | Finding | Result |
| --- | --- | --- |
| CI | The admission trial was settled at its reservation, because its cost was read from the session record with another key: the same fault in a second place | Fixed: every store and child process of the admission uses the one key |
| CI | Three new event kinds had no line in the plain-language log | Fixed |
| Gitar, quality | Only `night` and `resume` settle the key first; `status` and `report` do not | Checked: those two open no encrypted store. The manifest memory has a key file of its own |
| Gitar, quality | No test shows that the Migrator does not count such a run as an attempt | Added in [#93](https://github.com/Prashant-thakur77/sunset-shift/pull/93) |

Tirion: 2 runs, $3.20 (Opus).

## [#90](https://github.com/Prashant-thakur77/sunset-shift/pull/90) Measure a patch against its base commit and keep build output out of it

Finished migrations were thrown away for reasons that had nothing to do with the code. A patch was measured against the worktree as the night before had left it, so a migration made on 20 December looked unchanged on 21 December and the module was recorded as done. It is now measured against the base commit, each night starts from a clean worktree, and modules recorded as done that way are measured again. Maven's `target/` stays out of the patch in repositories that do not ignore it, frozen tests that did not exist at the base commit no longer break the step that restores them, and changes a recipe makes to workflow files are put back.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The Migrator failed every attempt in a repository without a base commit | Fixed: measured from a snapshot taken before the first attempt. Tirion found the same assumption in the worker and fixed it there too |
| Gitar, bug | The exclude line `target/` also hid new sources in a Java package named `target` | Fixed: only the `target/` beside a `pom.xml` is excluded |
| Gitar, quality | A comment had moved away from its function | Fixed |
| Gitar, bug | "The base commit" was read as the worktree's `HEAD`, which moves when Tirion commits: the committed work would have vanished from the patch again | Fixed: the commit recorded when the worktree was made is passed to every place that measures or restores |
| Gitar, bug | Any git error, not only a repository without commits, made the crew take a snapshot as its base, by then possibly with the migration in it | Fixed: only an empty repository gets a snapshot; every other error is a fault of the machine and the module is tried again |
| Gitar, bug | In such a repository, a change to a workflow file could not be put back and stayed in the patch | Fixed: the module is parked before any push and the reason names the files |
| Gitar, bug | The log said the worktree had no commit when it had one by then | Fixed: said only when a snapshot is taken for that reason |

SonarQube gate passed at 98.0% coverage on new code.

Tirion: 6 runs, $8.03 (Opus).

## [#91](https://github.com/Prashant-thakur77/sunset-shift/pull/91) Draw a benchmark sample outside the nightly fleet

All 29 scored repositories of the first held-out sample are also in the nightly fleet, so faults found on nights over them have shaped the crew. `eval/sample.py` can now leave out every repository of the roster. `eval/samples/fresh-3.json` holds 20 repositories the fleet had never seen, drawn with seed 3 and committed before any arm ran on them.

| Source | Finding | Result |
| --- | --- | --- |
| SonarQube | Gate failed: a vulnerability, `pythonsecurity:S8707`, because the roster's path came from the command line. Security rating C on new code | Fixed: the option takes no value and the roster is read from its fixed path |

Tirion: 2 runs, $0.90 (Opus).

## [#92](https://github.com/Prashant-thakur77/sunset-shift/pull/92) Cut the network with bwrap where unshare is blocked

Every behaviour check of the 21 December night said that the network was not cut. `unshare --net` works in a shell on this machine, but Ubuntu refuses it to a systemd user unit, where nights run. The checks now try `unshare` and then `bwrap`.

| Source | Finding | Result |
| --- | --- | --- |
| Test run under `systemd-run --user`, before the review (Tirion's sandbox had to skip it) | With the first arguments, the JVM went on running after the kill at the time limit | Fixed: `bwrap` gets a process namespace of its own, which ends with it |
| Gitar, edge case | The test of that kill skipped without a word wherever `bwrap` cannot run | Fixed: with `REQUIRE_BWRAP=1` it fails instead, and `docs/operating.md` has the command that checks a machine the way a night runs. On this one: 7 of 7 passed under a systemd user unit |

Tirion: 3 runs, $0.97 (Opus).

## [#93](https://github.com/Prashant-thakur77/sunset-shift/pull/93) Stop and restart a night that keeps failing for one cause

On 21 December one fault on the crew's side failed 39 Tirion sessions in a row, and the night went on for five hours without noticing. A night now stops when three modules in a row end on a fault of the machine with the same cause. It puts those modules back and the supervisor starts it again; after three stops for one cause it ends. After a restart, modules that have not faulted go first, so one restart shows whether the fault is still there.

| Source | Finding | Result |
| --- | --- | --- |
| Reading the diff, before the review | Three neighbouring repositories, each with a problem of its own, would have stopped the night too | Fixed: only faults with one cause count, compared without names, paths, numbers and ids |
| Gitar, bug | A module that faulted after the stop was decided was missing from its record, so after the restart it lost its place behind the fresh ones | Fixed in [#95](https://github.com/Prashant-thakur77/sunset-shift/pull/95) |

SonarQube gate passed at 94.9% coverage on new code.

Tirion: 2 runs, $4.38 (Opus).

## [#94](https://github.com/Prashant-thakur77/sunset-shift/pull/94) Run the mutation check on modules where the machine had stopped it

On 21 December the mutation check ran on 2 of the 11 modules that reached the behaviour checks. For most of the others one jar was missing from the local Maven repository, and a baseline stored once as `not_run` stayed that way on every later night. A missing jar is now fetched once. A baseline lost to the machine is measured again on the old JDK and the same base commit, once a night, and only the missing parts are filled in. The new manifest has its own write-once record that names the one it replaces, so the tamper check still covers every version.

| Source | Finding | Result |
| --- | --- | --- |
| Test run on the night's machine, before the review | Two new tests passed only where the local Maven repository lacks the jars | Fixed: each has an empty repository of its own |

Tirion: 2 runs, $2.55 (Opus).

## [#95](https://github.com/Prashant-thakur77/sunset-shift/pull/95) Carry on with a module the same night once it is approved

On 21 December one change passed every check at 23:05 and waited for a yes until the window closed. Had the yes come at 23:10, nothing would have happened before the next night. While the window is open, the crew now looks every 30 seconds at each module parked for an approval, and goes on with it once somebody decides. A module that depends on it waits with it. `--wait-approvals` does the same for a compressed run.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar on [#93](https://github.com/Prashant-thakur77/sunset-shift/pull/93), bug | A module that faulted after a fault stop was decided was missing from its record | Fixed here: the record is made after the workers have stopped, and every module in it is put back |
| Gitar, bug | An approved module whose run had crashed as often as allowed went on "waiting" without a word | Fixed: it ends with a reason, and the report names it |
| Gitar, bug | A repository without a commit at the start: after a restart, a commit Tirion had made was taken for the starting point, and the work counted as "nothing done" | Fixed: the first recorded value stays, also when it is "no commit yet" |

SonarQube gate passed at 90.8% coverage on new code.

Tirion: 4 runs, $3.26 (Opus).

## [#96](https://github.com/Prashant-thakur77/sunset-shift/pull/96) Show the night as a station board

Night Control drew one box per module, and 114 modules made a wall of boxes. It is now a station board: one line per repository, one lamp per module, and nine stations from the yard to main. The lamp's place says how far a module got and its colour how it ended. Beside each line is the reason in words, and a list named "Needs you" holds the approvals to decide.

| Source | Finding | Result |
| --- | --- | --- |
| Screenshots of the 21 December night at 1440 and 390 px, before the review | Station names stood one station off, the board counted 150 modules where the night had 114, and lamps that stood for several modules were blank | Fixed: only the night's own modules count, and a shared lamp shows its number |

SonarQube gate passed at 87.9% coverage on new code. Gitar had no finding.

Tirion: 3 runs, $7.78 (Opus).

## [#98](https://github.com/Prashant-thakur77/sunset-shift/pull/98) Update a module's open pull request when its patch changes

Found in a rehearsal on 22 December. `Just-Evaluator` passed every check and was then parked with "HTTP 422": its pull request was still open from the night before, the new patch differed, and the crew tried to open a second one from the same branch. Every module that carries over with a new patch would have ended there. The open pull request now gets the new patch's title and text. One a person opened from that branch is left alone.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | The error now carries GitHub's own words, which name the branch, so one fault in three repositories no longer counted as one cause and the night would not have stopped | Fixed: owner and branch are taken out before causes are compared |

When the rehearsal went on with this change, it updated `Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito#1` in place.

SonarQube gate passed at 99.0% coverage on new code.

Tirion: 2 runs, $0.92 (Opus).

## [#99](https://github.com/Prashant-thakur77/sunset-shift/pull/99) Go on the same night once a test pull request is merged

A module whose tests cover too little gets a pull request with new tests and waits for a person to merge it. The crew noticed the merge only on the next night. It now looks once a minute while the window is open. A test-writing session that is refused a command goes on with the same session, as the Migrator's does; on 21 December three of them had ended there.

| Source | Finding | Result |
| --- | --- | --- |
| Reading the diff, before the review | A run that kept crashing after such a merge would have waited without a word | Fixed: it ends with a reason and carries over |
| Tirion, while fixing that | A module run that threw an error counted as succeeded in Omega, because a tool's error goes back to the model by default, so it was never tried again | Fixed: the night's tool registry is set to raise |
| Counting files after a test run | The tests of the test writer had left about 370 folders in the crew's real state directory | Fixed: they use a scratch directory, and the count stays the same over a run |

SonarQube gate passed at 91.1% coverage on new code. Gitar had no finding.

Tirion: 2 runs, $5.10 (Opus).

## [#100](https://github.com/Prashant-thakur77/sunset-shift/pull/100) Give a stopped session the result of the crew's own build

Tirion's sandbox refuses some Maven commands, and the session then ends with the work half done. The rehearsal showed attempts used up that way. The crew now runs that one build itself, with the module's own JDK, and goes on in the same session with the result, at most three times per attempt. A resumed session also gets the cap that is really left; before, it got a full one.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, security | The build runs outside Tirion's sandbox, on code Tirion has just written | Fixed: only the build named in the task is run, the refused text is compared and never executed, and `docs/deviations.md` says what that build may reach. A file sandbox around every build of a target repository follows in a pull request of its own |
| Gitar, bug | `mvn test \| tail -50` did not count as the build, so the session got no result | Fixed: pipes and redirections are read |
| Gitar, bug | A build stopped at its time limit was reported to the session as "Exit code: null" | Fixed: it says in words how the build ended |
| Gitar, quality | A string shaped like a GitHub token in a test | Fixed: it is put together at run time |
| Gitar, quality | A measurement "on 22 December" beside a folder named `2026-12-26` | Fixed: the text explains that a rehearsal has a future date as its name |
| Test run, before the review | Two processes that opened a new store at the same moment could fail on a lock | Fixed: opening is tried again for a short time |

SonarQube gate passed at 96.1% coverage on new code.

Tirion: 4 runs, $4.85 (Opus).

## [#101](https://github.com/Prashant-thakur77/sunset-shift/pull/101) Check that a migrated module still packages, and read a failed scan job at once

Both gaps came from one pull request in the fleet, `Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito#1`. All 33 tests passed on Java 17, and `mvn package` could no longer build the application, because Spring Boot's plugin was too old to read Java 17 classes. The scan job had failed on that within a minute, and the crew still waited 20 minutes for a SonarQube result. The Challenger now packages the new code whenever the old code could be packaged, and the gate reads the scan job's own error lines and hands them to the Migrator.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, bug | A package build that hits its time limit refuses the patch as if the code were broken | Fixed: it counts as not run. One exception stays: when the old build packaged in under a tenth of the limit, a timeout is a real difference and refuses |
| Own review, before the pull request | The packaging check ran only after the pull request, the scan and the review, so a module that cannot be packaged cost a whole round | Fixed: every run of the Challenger makes the check, and the old build is measured once |
| Own review, before the pull request | With two runs of the scan job for one commit, the older, failed one could decide | Fixed: only the newest run counts, and nothing ends while one is queued or running |

SonarQube gate passed at 95.0% coverage on new code.

Tirion: 5 runs, $6.31 (Opus).

## [#102](https://github.com/Prashant-thakur77/sunset-shift/pull/102) Hand the Migrator the cause of a failure and judge what a failed run leaves

Three sound migrations were turned away by the crew's own faults, and one failure reached the Migrator 48 times without its reason. The class loader may now read the jars a class-path jar names in its manifest, and nothing else. A patch left by a session that stopped early is judged like any other. A refusal carries the innermost `Caused by`, the compiler's lines or Maven's first `[ERROR]` lines.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, security | Refusals of the recipe's own output reached the Migrator's task file without redaction, and Maven lines can hold a password in a URL | Fixed: every evidence text is redacted at the one place where the Migrator takes it in |
| Tirion, while fixing that | The stored outcome of a module held the same text unredacted | Fixed. The new redaction was then run over all 283 stored outcomes: none changed, so patch hashes and approvals stay valid |
| Own review | The count of downloaded libraries was always 0 | Fixed: Maven gives a jar the server's date, so the change time is read |

SonarQube gate passed at 93.8% coverage on new code. The last commit of this branch reached `main` inside #103, which was stacked on it: the test step of its own last CI run failed twice, so SonarQube never scanned that commit alone. #103 holds the same commit and passed CI, the gate and the review.

Tirion: 4 runs, $4.83 (Opus).

## [#103](https://github.com/Prashant-thakur77/sunset-shift/pull/103) Merge approved work reliably and start modules at the newest commit

A person had approved a migration, every gate was green, and the merge still did not happen: `gh` was looked for in system folders only. This change also covers a merge pressed on GitHub instead of in the crew, an approval that belongs to an earlier night, two modules at once, and modules that never left the commit they were first prepared on.

| Source | Finding | Result |
| --- | --- | --- |
| Rehearsal | An approved merge stopped at its last step | Fixed: `SUNSET_GH` names the program, and a night that cannot find it refuses to start |
| Rehearsal | The second of two modules could not start Tirion | Fixed: they share one supervisor |
| Own review of fleetman-webapp#2 | Its migration showed eight files, seven of them the tests already merged | Fixed: a pull request made on an older commit gets the new one as a second parent, so it shows the migration alone |

Gitar approved it with no finding. SonarQube gate passed at 93.0% coverage on new code.

Tirion: 3 runs, $8.07 (Opus).

## [#104](https://github.com/Prashant-thakur77/sunset-shift/pull/104) Give the Migrator the whole review finding, not only its title

The Migrator was told "Groovy 2.4 / Spock 1.1 test stack untouched for Java 17" and used up its attempts. Gitar's comment also named three lines, the reason and the versions to move to. The Migrator now gets all of it, and each SonarQube issue with its file, line and message. The text is cut, redacted, scanned for injected instructions and fenced as data. A module may now use five attempts, since a finding carries something to act on.

| Source | Finding | Result |
| --- | --- | --- |
| Own review | The first fixture was a comment put together by hand | Replaced by the real comment on `cryptid-java#1`, which has no "Suggested fix" heading |
| Rehearsal | Gitar's verdict "Blocked" was unknown, so a module waited for a review it already had. The finding was right: the Docker image still ran Java 8 | Fixed: the verdict blocks at once, and the fix in a nested block is read |

Gitar approved it with no finding. SonarQube gate passed at 93.9% coverage on new code.

Tirion: 4 runs, $3.32 (Opus).

## [#105](https://github.com/Prashant-thakur77/sunset-shift/pull/105) Run every build of a target repository in a file sandbox

A Maven build runs whatever the repository tells it to, and it ran with the crew user's rights. Now it sees a read-only file system without the home folder, the crew's own folder and the session sockets, and can write only to its worktree, the library folder and its temporary folder. The network stays open for downloads. `docs/deviations.md` lists what is not covered.

| Source | Finding | Result |
| --- | --- | --- |
| Gitar, on #100 | The build of code Tirion had just written ran outside any sandbox | This pull request |
| Own check with the real Maven | Every build would have failed: Maven was installed through a linked folder, and the link was hidden. The unit tests used stand-in programs and the CI machine has Maven in a system folder, so neither showed it | Fixed: programs and JDKs are called by their real path |
| Own check with the real Maven | `bwrap` failing to start Maven counted as a failed migration | Fixed: it is a fault of the machine |
| Gitar, bug | A folder whose name starts with two dots counted as outside its parent | Fixed with one shared check for every path |
| SonarQube gate | Refused the pull request: security rating C, four times `S8707`. With the shared check it could no longer follow how `--runs-dir` is guarded | Fixed: `cli.ts` checks that argument itself again |
| Gitar, changes requested | That fix went too far: it also put the strict check back where modules are read, so a module folder named `..mod` was dropped | Fixed: only the command line argument has the strict check |

SonarQube gate passed at 93.2% coverage on new code. The 31 Java tests, which run real builds on JDK 8, 17 and 21, pass inside the sandbox; one of them needs it off and says why. One build of the test fixture takes 2.6 s in the sandbox and 2.2 s without.

Tirion: 13 runs, $5.06 (Opus).

## [#106](https://github.com/Prashant-thakur77/sunset-shift/pull/106) Give the evaluation's crew arm its programs and tell machine faults from results

The evaluation's crew arm started its first night on the new sample without Maven: its fixed `PATH` holds system folders only. The module stopped, no outcome was written, and the cell would have been scored as a failed migration. The arm now takes Maven from `MAVEN_HOME`, checks for it and for Tirion before it starts, and records a night that only met machine faults as an infrastructure failure.

| Source | Finding | Result |
| --- | --- | --- |
| Own run of the arm | A missing program was scored like a wrong migration | Fixed in the arm, and in the crew: "program not found" parks the module at once as a fault of the machine and never refuses it |
| Own run of the arm | The night wrote its outcomes to one folder and the arm read another, so every cell looked unfinished | Fixed: the arm asks the crew for the folder |
| Own run of the arm | Cloning a 145 MB repository was stopped after 60 seconds | Fixed: 10 minutes, and one more try after half a minute |
| CI | A test passed only on a machine without Maven in `/usr/bin` | Fixed |
| CI | The second try of a clone had no sentence in the readable log | Fixed |

Gitar approved it with no finding. SonarQube gate passed at 95.0% coverage on new code.

Tirion: 4 runs, $4.58 (Opus).

## [#107](https://github.com/Prashant-thakur77/sunset-shift/pull/107) Five faults a rehearsal of the new code showed, and 47 more repositories

The first hour of the second rehearsal on 22 December turned away or delayed sound work in five new ways.

| Source | Finding | Result |
| --- | --- | --- |
| Rehearsal, `Just-Evaluator` | A test process ended while writing its report, and the Migrator was told about malformed XML. The first session cost $0.47 and changed the wrong thing; the second got the real exception and fixed it in a minute | Fixed: the task names the test class and what can still be read of the exception. A cut-off report still never passes |
| Rehearsal, `Just-Evaluator` | "Behaviour changed": a function that returns random numbers gave -37 and not -31. Its two baseline runs had happened to agree on one input | Fixed: a difference is run again on the old build first, and only what the old build repeats is compared |
| Own review of that fix | In the fuzz step, a constant that became random would have been excused too | Fixed: only the old build decides |
| Rehearsal, `liquibase-linter` | Two seconds after a push GitHub still named the old commit, and the module waited for a review that never comes | Fixed: the gates are asked about the pushed commit |
| Rehearsal, `Just-Evaluator` | Tirion left a refused patch as it was, and the crew waited for the same scan and the same review again | Fixed: an unchanged patch is sent back at once, and the module waits for a person after the second one |
| Rehearsal, `spring-data-ebean` | A session was stopped at $0.54 although $7 of the repository's budget were unused | Fixed: what an attempt does not use goes to the next one, with $3 as the most for one session |
| CI | A test that waited one second for a review passed on the laptop and timed out on the runner | Fixed: it waits up to ten |

The roster grows from 109 to 156 repositories, and a night runs three modules at a time instead of two.

SonarQube gate passed at 95.0% coverage on new code.

Tirion: 11 runs, $10.34 (Opus).

## [#108](https://github.com/Prashant-thakur77/sunset-shift/pull/108) A lost network, a missing plugin and a session that ended badly no longer stop good work

Two day shifts on 22 December parked or refused every module they touched, and one of them ended early. None of those modules had a fault of its own.

| Source | Finding | Result |
| --- | --- | --- |
| Day shift, 13:29 UTC | The internet was gone for some seconds. One failed question to Tirion was kept as the answer for the whole run, and every module after it was parked | Fixed: only a definite answer is kept, and a question that got none is asked three times |
| Own review of that fault | A few minutes without internet count as faults of the machine, and the third stop with one cause ends the night | Fixed: the crew waits until the network is back, counts no fault, and the Morning Report says how long it waited |
| Day shift, `enumstatemachine` | The packaging check of the old build ran offline, so Maven could not get plugins nobody had downloaded. A good patch was parked | Fixed: the old build may download them, and the new build may once when something is missing |
| Benchmark run, `CoCoTemp` | A test file that holds only comments could not be read, and the repository was parked | Fixed: such a file has no tests to freeze |
| Day shift, `contargo-types` | SonarQube, Gitar, the Challenger and the frozen tests accepted a patch, and the release gate refused it because Tirion's session had ended as failed | Fixed: the gate judges the patch by its checks and records that the session failed. With one failed check it still refuses |
| Gitar, on this pull request | The new build's one online run would have used the machine's own Maven settings, so a patch could have named a repository that receives the stored passwords | Fixed: the online run gets an empty settings file |
| Gitar, on this pull request | The clearer wording of the rule on outside calls came in the same change that relied on it | The rule went first, in its own pull request [#110](https://github.com/Prashant-thakur77/sunset-shift/pull/110) |

SonarQube gate passed at 96.2% coverage on new code.

Tirion: 6 runs, $8.03 (Opus).

## [#109](https://github.com/Prashant-thakur77/sunset-shift/pull/109) A restart goes on where the module stood

| Source | Finding | Result |
| --- | --- | --- |
| Day shift, `Just-Evaluator` | The crew was stopped while a patch waited at the gates. After the restart the module began again: the codemod's patch was pushed over Tirion's and three paid attempts were lost. Nothing was sent twice, but work was repeated | Fixed: each module keeps a checkpoint of its last accepted patch and its place, and a restart goes on from there. A checkpoint that no longer fits is not used, and the log says why |
| Day shift, `spring-data-ebean` | Tirion unpacked a library in the scratch folder, and the Challenger counted its class files as part of the patch: about 270 refusals about nothing | Fixed: the scratch folder is removed after each session and never scanned |
| Same module | Those refusals made the next task 103,257 bytes long, more than Tirion takes | Fixed: equal refusals are grouped, their evidence has a limit, and the task always fits |

The kill tests passed on this version: 12 kills of the soak run and the judge's kill test, no step repeated and no module lost.

SonarQube gate passed at 94.2% coverage on new code.

Tirion: 2 runs, $4.29 (Opus).

## [#111](https://github.com/Prashant-thakur77/sunset-shift/pull/111) A carried-over module keeps its place, and Tirion is asked before a module is given up

| Source | Finding | Result |
| --- | --- | --- |
| Live restart by day, 14:21 UTC | `Just-Evaluator` went on at the gates as #109 promised. `enumstatemachine` began again, because the task for #109 had left out modules carried over from an earlier night, and those are most of a normal night | Fixed: they keep a checkpoint too |
| The same restart | It began again in a worktree with Tirion's edits in it. The codemod ran over them and the patch was recorded as the codemod's, which skips the release gate. Its approval request was not granted | Fixed: a new start is a clean base commit, and a patch is the codemod's only when that can be shown |
| Benchmark, `CoCoTemp`; night of 21 December, `adaptive-alerting` | The recipes had also changed test files. With the tests put back the code did not compile, and the module was parked before Tirion had seen it | Fixed: Tirion is asked to make the old tests work by changing main code and build files only |
| Night of 21 December, `dkpro-jwpl` | The crew read two modules as needing each other, so all eleven modules of the repository waited | Fixed: the parent link wins, and a cycle never holds a night |

SonarQube gate passed at 92.7% coverage on new code.

Tirion: 2 runs, $4.58 (Opus).

## [#112](https://github.com/Prashant-thakur77/sunset-shift/pull/112) Every rule violation is named, and lost mutation results are measured again

| Source | Finding | Result |
| --- | --- | --- |
| Day run, `liquibase-linter` | PMD refused three patches in the pull request's own build. The crew passed on "the build failed" without the rule or the line, so Tirion had to find them one at a time | Fixed: each violation goes back with its file, line and rule |
| The same module | PMD runs in Maven's `verify` phase, and the crew's local check stopped at `package`, so each refusal cost a push and a wait | Fixed: the check runs `verify`, or `package` where the old code does not pass `verify` either |
| The same module, mutation check at 14:58 UTC | The patch was refused because the score fell. The machine had lost 28 results: 549 counted, against 577 in three other runs | Fixed: results without an outcome are counted as lost, a drop is measured once more alone, and a run that still loses results is "not run", never a refusal |
| Gitar on #111 | A module that restarts named only the last test file it had put back | Fixed: the checkpoint keeps the whole list |
| Benchmark, arm D | The pre-flight check looked for `tirion` on the `PATH` while the crew used `TIRION_BIN`, so no benchmark cell could start | Fixed: one rule for both, and a program that cannot start is named as a setting |
| Gitar on #112 | A Tirion run that the machine killed was reported as a wrong setting, like a program that cannot start | Fixed: only a failed start is a setting; a killed run is a machine fault |

SonarQube gate passed at 97.5% coverage on new code.

Tirion: Seven runs, $3.64 (Opus).

## [#113](https://github.com/Prashant-thakur77/sunset-shift/pull/113) A night waits when the model provider refuses the account

| Source | Finding | Result |
| --- | --- | --- |
| Trial run of Tirion with a made-up key | The session starts and gets an id, and the provider refuses it before the first token. #89 covers only sessions that never started, so each refused run was still booked at its full reservation | Fixed: a run refused before its first token costs nothing in the ledger |
| Review of the same case | A model account without credit would refuse every module in turn, and each one would be parked as if its migration had failed | Fixed: the attempt is put back uncounted, new work waits, and one module goes through every 10 minutes to test the account |
| Review | Nobody would know why the night was quiet | Fixed: one chat message for each hold, and the wait is in the plain log, the heartbeat and the Morning Report |

The tests use the recording of that trial run.

SonarQube gate passed at 85.9% coverage on new code.

Tirion: Two runs, $4.41 (Opus).

## [#114](https://github.com/Prashant-thakur77/sunset-shift/pull/114) The crew can answer a review finding with evidence

| Source | Finding | Result |
| --- | --- | --- |
| Day run, `jcommander-spring-boot-starter` | Gitar asked for a change that was already on the base branch. Tirion rightly changed nothing, the patch came out the same, and the module was parked as `same_patch` | Fixed: when Tirion can show that a finding is wrong, the crew replies in the finding's own thread with that evidence. Gitar decides, and the crew waits at most 5 minutes for it |
| Trial by hand on that pull request | Gitar read a reply, changed its verdict to "Approved with suggestions" and closed the thread in 44 seconds. Its documentation says that a promise to fix something later also closes a finding | Built around it: sentences that promise later work are removed before the reply is posted, so only evidence can close a finding |
| Review of the first merge into a repository | A module waiting for a person never got the second chance that other modules get | Fixed |
| Gitar | A patch that really weakened the tests could pass if the machine lost a mutation result in both measurements | Fixed: every lost result is counted as killed, and if the score is still too low the patch is refused |
| Gitar | The filter for promises removed honest sentences that only contained "later" or "will" | Fixed: it looks for phrases that promise something |

The approval request and the Morning Report name every finding that was answered instead of fixed.

SonarQube gate passed at 91.9% coverage on new code.

Tirion: Four runs, $4.81 (Opus).

## [#115](https://github.com/Prashant-thakur77/sunset-shift/pull/115) A failed download starts the scan again instead of blaming the patch

| Source | Finding | Result |
| --- | --- | --- |
| Day run, `Just-Evaluator`, `jcommander-spring-boot-starter`, `kotlin-aspectj-maven-example` | Maven Central answered GitHub's shared runners with 429, and once SonarQube Cloud answered the scanner with 502. The crew sent each back to Tirion as a failed patch, and each cost an attempt | Fixed: the crew reads the failed job's log. A 429, a 5xx, a broken connection or a lost runner is the service's fault, a compiler error or a rule violation is the patch's |
| The crew's GitHub token | It may not start a job again, and should not be able to | The crew closes and reopens its own pull request, which starts the scan on the same commit. That happens at most twice for a commit, after 2 and then 5 minutes |
| Review | A crash between closing and reopening would leave the pull request closed | Fixed before the first run: the crew writes down that it is closing it, and a restart opens it again. A pull request that a person closed stays closed |
| Review of the log reader | A project's own test can print "Connection refused" while the scan fails for another reason | Fixed: such words count only on a line about a download or the scanner |
| CI on this pull request | The log file the new test reads was missing: `.gitignore` leaves out every `*.log`, so the test passed only on the machine that wrote it | Fixed: the file is in the repository |
| Gitar | The filter for promises still removes a sentence such as "fixed in a later commit" | Left as it is: a sentence too few makes the answer weaker, and can never close a finding wrongly |

After two restarts the module is parked as the service's fault, with no attempt used.

SonarQube gate passed at 92.4% coverage on new code.

Tirion: Three runs, $2.98 (Opus).

## [#116](https://github.com/Prashant-thakur77/sunset-shift/pull/116) The baseline is measured on the commit the patch starts from

| Source | Finding | Result |
| --- | --- | --- |
| Benchmark, arm D, `phax/ph-css` | The crew parked the module after 54 seconds and $0, although plain Tirion had migrated it. The test baseline was measured in the clone, which sits on the fork's default branch, while the patch starts from `sunset-base`. The newest version of the project already needs Java 17, so its build failed on Java 8 | Fixed: the module list, the coverage and the frozen test baseline are read from the base commit |
| Count over the clones | The default branch had moved past the base commit in 31 of 109 forks. On the night of 21 December 37 of the 113 modules with a stored result belonged to them, and all 37 were parked. The 11 repositories merged so far are all among the other 78, where both branches hold the same sources | No merged result has to be taken back |
| Review | Nothing would have noticed a baseline of the wrong commit | Fixed: the crew compares the commit it measures with the commit it stores the baseline under, and parks the module if they differ |
| CI on this pull request | Two Java tests failed: they gave the crew a plain folder, and it now needs a git repository | Fixed: the tests commit their fixture and go through the real worktree |
| Gitar | A failed scan without a start time would hide the scan that was started after it | Fixed: the run's number decides then |

Arm D of the benchmark was stopped after 5 of its 19 repositories when this was found, and starts again from the first one. The fix is general, but it was found on this sample, and the README says so.

SonarQube gate passed at 93.75% coverage on new code.

Tirion: Three runs, $2.59 (Opus).

## [#118](https://github.com/Prashant-thakur77/sunset-shift/pull/118) A changed file keeps its own line endings

| Source | Finding | Result |
| --- | --- | --- |
| Benchmark, arm D, `aehrc/snorocket` | The gate failed on 6.3% duplicated lines and on coverage. OpenRewrite takes its line ending from the whole project, so adding one import to an LF file wrote 82 of its lines with CRLF, and 78 lines with the same text counted as new code. Tirion had no way to see that | Fixed: after the recipe and after each Tirion attempt, every changed file gets the line endings of its base version again |
| Count over the clones | 13 of 109 forks hold CRLF files, so the recipe can do it there. Of the 25 pull requests the crew had opened, 1 had it | The fix covers the recipe and Tirion alike |
| The same pull request, coverage 0.0% | The project's own JaCoCo setup writes its report outside the default folder, and the scan did not find it. 22 of 109 forks bring their own JaCoCo | Not in the crew: the scan step of the forks now looks for `jacoco.xml` in the whole project. `snorocket` went from 0.0% to its real 38.2% on new code |

SonarQube gate passed at 96.9% coverage on new code.

Tirion: 1 run, $1.10 (Opus).

## [#120](https://github.com/Prashant-thakur77/sunset-shift/pull/120) The morning report says each cause once

| Source | Finding | Result |
| --- | --- | --- |
| Reading the 21 December report again | 15 modules printed the same sentence, 11 printed "3 of 3 attempts made" without what failed, a recipe failure showed Maven's help text, and a pull request without results showed six question marks | Fixed: one line for three or more modules with one cause, the end of the last attempt, the error lines of the build, and one plain line for missing results |
| Rendering that night again with the first version | The test fixtures passed, but on the real night the joined line was cut after a few hundred characters and 10 of 15 names were lost | Fixed in a second round of the same Tirion session: names and reason are cleaned one by one, and a test uses 15 long names |

SonarQube gate passed at 93.0% coverage on new code.

Tirion: 2 runs, $0.98 (Sonnet).

## [#121](https://github.com/Prashant-thakur77/sunset-shift/pull/121) Two modules of one repository no longer collide

| Source | Finding | Result |
| --- | --- | --- |
| CI on #119, a test that failed now and then | Gitar suggested a longer timeout. The second checkout never came at all: `git restore` locks the repository's index, so two modules that restored their base commit at once collided, one failed and would have been parked. 6 of 6 tries collided | Fixed: each restore has its own index file, removed with its folder. Four at once pass five times in a row, and the test fails without the change |

SonarQube gate passed at 100% coverage on new code.

Tirion: 1 run, $0.17 (Sonnet).

## [#122](https://github.com/Prashant-thakur77/sunset-shift/pull/122) See the work order before the first night

| Source | Finding | Result |
| --- | --- | --- |
| Asking what a team needs before it trusts a night | The first thing the crew ever showed about a repository was a pull request on it | `pnpm sunset scan <folder or owner/name>` prints the modules in order, the tests that hold them and the known trouble spots. It needs no keys and no model, runs nothing from the repository and changes nothing |
| Running it on seven real repositories | The test fixtures passed, but a missing repository gave a raw Git message, waiting lists repeated modules, a project with its POMs in subfolders was called "not Maven", and Groovy or Kotlin tests were counted as no tests at all | Fixed in a second round of the same Tirion session |
| Gitar | An option written before the command makes a usage error exit with 1 instead of 2 | The message and the failure were the same. The number was put right in #123 |

SonarQube gate passed at 93.8% coverage on new code.

Tirion: 2 runs, $1.40 (Sonnet).

## [#123](https://github.com/Prashant-thakur77/sunset-shift/pull/123) The work order on a repository's own page

| Source | Finding | Result |
| --- | --- | --- |
| Asking who would run `sunset scan` | A team had to check out this project first | `uses: Prashant-thakur77/sunset-shift@main` prints the same text on the summary page of a workflow run. It needs no secret, and CI runs it on a fixture for every pull request |
| Running its script by hand on a real repository | A relative folder was looked up in the action's own folder instead of the caller's checkout, and the text pointed to a file the caller does not have | Fixed in a second round of the same Tirion session |
| Using it from another repository after the merge | It printed the work order of [apache/commons-cli](https://github.com/sunset-shift-fleet/night-reports/actions/runs/51140177601) and of [a repository with four modules](https://github.com/sunset-shift-fleet/night-reports/actions/runs/51140188241) in under 40 seconds each | Works |
| Gitar on #122 | A usage error exited with 1 when an option came before the command | Fixed here |

SonarQube gate passed at 94.4% coverage on new code.

Tirion: 2 runs, $0.30 (Sonnet).

## [#125](https://github.com/Prashant-thakur77/sunset-shift/pull/125) A night without an API key

| Source | Finding | Result |
| --- | --- | --- |
| The API account ran out of credit on 22 December | The crew could not start without `MODEL_API_KEY`, although Tirion can use the Claude plan a machine is signed in to | `MODEL_PROVIDER=claude_code` needs no key. The Clerk and Triage ask Tirion, read-only and from an empty folder, through an Omega `ModelProvider` inside the same spend ledger |
| Asking what a plan does at its usage limit | It would have counted as a failed attempt and used up the module's tries | It counts as a busy provider: the night holds and looks again. The wording of that message is assumed, no real run has met it |
| One real call | Triage's question was answered in 4.2 seconds, estimated at $0.003 | Works |
| Gitar | The provider was cast past the compiler, and it claimed an output limit that Tirion does not have | Fixed. The compiler checks it now. Omega's ledger needs the claim, so an answer that reports more output than allowed is refused |

SonarQube gate passed at 85.4% coverage on new code.

Tirion: 3 runs, $2.97 (Sonnet, on the plan, so an estimate).

## [#126](https://github.com/Prashant-thakur77/sunset-shift/pull/126) Not every difference is the patch's fault

| Source | Finding | Result |
| --- | --- | --- |
| Benchmark, `ph-xpath2` | Refused three times because `ArrayList.remove(-1)` throws `IndexOutOfBoundsException` on JDK 17 and its subclass on JDK 8. The patch never touched that class, so no fix could pass | A control run calls the old classes on the new JDK. If they throw the same new JDK exception twice, the JDK changed it: the check names it and lets it through |
| The same rule for returned values | A changed value reaches the program's users whoever caused it | Still refused. The evidence now says when the JDK caused it |
| Benchmark, `springmock`, and the night of 21 December | `<argLine>@{argLine} --add-opens …</argLine>` was refused as a dropped test, but it keeps the coverage agent | Accepted, unless it would switch on a property that was ignored before |
| Reading the second round | A POM that already had `@{argLine}` would have been refused for dropping it | Fixed in a third round of the same session, with a test |
| CI on the pull request | The new test with real JDKs expected a message the harness leaves out | Fixed. The test now runs both JDKs, and it was run here before the next push |
| JDK 8 and 17 side by side | The exception passes and is named. A planted off-by-one in the same class is refused for all 15 inputs that show it | Works |

The benchmark's arm D ran before this change and is not run again.

SonarQube gate passed at 94.1% coverage on new code.

Tirion: 4 runs, $1.74 (Sonnet, on the plan, so an estimate).

## [#127](https://github.com/Prashant-thakur77/sunset-shift/pull/127) The benchmark lost two results to a text comparison

| Source | Finding | Result |
| --- | --- | --- |
| Reading the scores of arm D | A pull request that passed every check and waits only for the first-merge approval is scored, by a rule from #68. The arm looked for the bare text `first_merge`, but the crew has always written a full sentence, `merge needs a person (first_merge): review …`. The rule had never applied to a real run, and `npm-proxy-adapter` and `conversation-kit` were scored with an empty patch | The event now carries its `cause` in a field of its own, and the arm reads that |
| The old tests | They made up an event with the bare text, so they passed | One test hands the event of the real pipeline to the arm |
| The two results | The run itself was sound; only the collection of the patch failed | The fixed rule was run over all 20 finished cells. It picks these two. Their patches come from the commits named in their events, and both are scored again |

The first, empty patches and their scores are kept next to the new ones.

SonarQube gate passed at 100% coverage on new code.

Tirion: 2 runs, $0.49 (Sonnet, on the plan, so an estimate).

## [#128](https://github.com/Prashant-thakur77/sunset-shift/pull/128) A second look at patches the benchmark accepts

| Source | Finding | Result |
| --- | --- | --- |
| Reading the benchmark | It accepts a patch when the build passes on Java 17 and no test is lost. It never compares what the old and the new program answer | A script runs the crew's Challenger on those patches. The [plan](plans/passing-patches.md) was committed first |
| Reading the first version | At the time limit only `pnpm` was stopped; Maven and its JVMs would have run on | The whole process group is ended, with a test that looks for the child |
| SonarQube | S7737 in `scan-command.ts`, an object literal as a default parameter | Fixed |
| SonarQube | Gate failed: S8705, the option `--script` let the command line choose what is executed | The option is gone. Tests give their stand-in through the function |
| Gitar, edge case | A work folder outside the home folder was created before it was refused | Fixed. The path is checked first, and the test looks that nothing was created |
| A trial on `contargo-types`, a repository outside the study | 441 calls gave the same answers, and 251 of 335 planted bugs were killed before and after | Works |

SonarQube gate passed at 88.4% coverage on new code.

Tirion: 3 runs, $2.13 (Sonnet, on the plan, so an estimate).

## [#131](https://github.com/Prashant-thakur77/sunset-shift/pull/131) What the night of 22 December got wrong

Every row starts from something that happened in [`runs/2026-12-22/`](../runs/2026-12-22/).

| Source | Finding | Result |
| --- | --- | --- |
| Refused at approval: `fleetman-webapp`, `TLVCodec`, `jaxxy`, `BootNettyRpc`, `pizzeria`, `jot` | Every check passed, but on Java 17 the program failed or lost a function: its Spring or ByteBuddy cannot read or make Java 17 classes | Two new checks. One lets the project's own Spring read a class compiled for Java 17. The other does the same for ByteBuddy and ASM when the program ships them |
| Gate refusals for new-code coverage | The Java 17 recipe also rewrote working Java code in a newer style. SonarQube counts those lines as new, and no test covered them | The crew has its own recipe list, `UpgradeToJava17` without 16 steps that Java 17 does not need. Tried on ten repositories of the night, it changes one Java line in all: a call to `sun.misc.BASE64Encoder`, which Java 17 no longer has |
| The first run of that recipe with real JDKs | `Recipe(s) not found`. The build sandbox hides the home folder, and the recipe file lies below it. Every migration would have stopped at its first step | The pack's folder, and only that, is mounted read-only. CI has no such sandbox, so the test would have passed there; a new test checks the mount itself |
| `traveler`, `copybook4java` | Refused for 24 tests that were still there: the baseline was measured in the module's folder, the check ran in the repository's | Both run in the module's folder. A patch that changes a test of another module is refused by a check of its own |
| `common-kafka`, `kafka-connect-jdbc-sink` | A build of more than two minutes broke the connection to the model, and each break used up an attempt | The crew runs the build itself, resumes the session once and then starts one new session. No attempt is counted. Three modules in a row count as a fault of the machine |
| `poli` | Coverage read 0% because the project starts a coverage agent of its own | The check looks whether its agent worked. When it did not, it tries another way, and never reports a zero it did not measure |
| Gitar's note about the monthly limit | A review that was put off could have been read as one without findings | It is no verdict. The module waits, and three in a row stop new modules |
| Gate evidence lost between attempts | The first patch of a module comes from the recipe. Its refusals never reached the next attempt | They do now |
| Gitar's questions about removed lines and a new Java version | Several reviews asked whether the change was meant | The pull request says what it changes on purpose, what was checked and what was not |
| Night Control | It showed `$64.76 of $20.00` while the night's limit was $250 | It reads the limit from the night's own log |
| Night Control and the report | They said "refused by a person" and "merged by a person". The crew cannot know who pressed the button | "Refused at approval" and "merged on GitHub, outside the crew" |
| Reading the repairs before the merge | The measured build time was part of the manifest's hash, so a repeated measurement would have been refused as a conflict | A time never changes the hash |
| SonarQube on this pull request | The gate failed: two `reduce()` calls without a starting value, one in each new check, crash on an empty list | Fixed, with a test for the empty list |
| Gitar on that fix | It asked for changes: skipping an empty list let the check end as `passed` with nothing measured | A check passes only when it measured at least one module |

SonarQube gate passed at 87.8% coverage on new code.

Tirion: 27 runs, $15.53 (mostly Sonnet, on the plan, so an estimate).

## [#132](https://github.com/Prashant-thakur77/sunset-shift/pull/132) Compare every module, also after the merge

| Source | Finding | Result |
| --- | --- | --- |
| The night of 22 December: 15 of its 23 merged repositories | The behaviour check looked at the parent module, which has no classes. It made 0 calls and still read as passed | The check runs in every module below a parent. A check that compared nothing is `not_run`, never `passed` |
| Those 23 merges | Nothing could compare them again after the fact | `pnpm sunset recheck <owner/name> --base <sha> --head <sha>` builds both commits, calls the old code on Java 8 and the new code on Java 17, and lists the differences |
| The first run of that with real JDKs | Building the second module deleted the classes of the first, and the old class path pointed into a folder that was gone | One Maven run per side, and the class path of each module is written down in that run |
| `cryptid-java` | A random prime search ran past the time limit on Java 8 and answered on Java 17. The check called it a difference | A call without a recorded answer has nothing to compare with. It is left out and counted |
| `boku-http-auth`, `fan-forge-backend` | A library or the JDK prints one of its own objects in another way, or renamed an internal class | Such an object is compared by its getters, and only when its JAR differs between the two builds and an equal getter gives a real value. A project's own class is still compared by its text |
| `logstash-logback-encoder`, `babbler`, `SansOrm` | A `skipTests` flag in the POM was enough to give the module up | The build decides. When tests ran anyway, the crew goes on and says so |
| `hashicorp-vault-plugin`, `springmock`, `lsql`, `adaptive-alerting` | One recipe step crashed and the module ended | The step is undone, and Tirion starts from the original code with the reason |
| `ciftools-java` | New tests were thrown away because old ones need the network, which the build does not have | The new test classes are kept when the crew's own build passes with them |
| `catalyst` and others | "No test ran on the old JDK" was the reason, and Maven's real reason was cut off | The first cause Maven names is the reason |
| Reading that repair before the pull request | It skipped every line that ends in `[Help 1]`, and Maven ends its cause lines like that. The test data had left the ending out | The ending is cut off first, and the test data now has it |
| Gitar on #131 | The pull request text took the highest class version as the starting Java. A `module-info.class` makes that Java 9 for a Java 8 module | It takes the lowest |
| `mesos-rxjava` | Java numbers its lambda classes anew in every run, and the number counted as a difference | The numbers of generated classes are cut off |
| A review of the whole change before the pull request | Twelve faults. The worst: `Optional.of(5)` that became `Optional.of(6)` read as the same, because only `isPresent()` was compared; a crash in one module threw away the refusal of another; modules with a Java level of their own were left out without a word | All twelve fixed. A module that was not compared is named in the result |

SonarQube gate passed at 92.7% coverage on new code.

Tirion: 18 runs, $11.19 (Sonnet, on the plan, so an estimate).

## [#133](https://github.com/Prashant-thakur77/sunset-shift/pull/133) Ask a refused call again alone, and name restored files

| Source | Finding | Result |
| --- | --- | --- |
| `sunset recheck` on `para` | The first call that loads one of its classes is refused a socket by the check's sandbox. Which call is first differs between the two builds, so it read as a difference | When exactly one side is refused, the call is asked again alone on both builds. 781 calls to `para` now compare the same |
| Gitar on #132 | Binary and Gradle wrapper files a recipe changed were put back without a word in the pull request | The pull request names them |

SonarQube gate passed at 97.8% coverage on new code.

Tirion: 2 runs, $0.49 (Sonnet, on the plan, so an estimate).

## [#134](https://github.com/Prashant-thakur77/sunset-shift/pull/134) Container detection before the guard, and attempts per night

| Source | Finding | Result |
| --- | --- | --- |
| `sunset recheck` on `tomcat_exporter` | Java 11 and later read `/proc/cgroups` once, when something first asks about the operating system. The check's sandbox refused that read, and it looked like a difference | The JDK makes that lookup before the sandbox starts. A program that opens the file itself is still refused. Both builds give the same 40 answers |
| The day run of 23 December | A module that ended a night with 5 of 5 attempts began the next one at 5. The first refusal of a patch the recipes wrote then ended it, before Tirion saw it | A start from the beginning counts from 0 |
| Gitar on #133 | The limit of 40 calls asked alone held for each of two checks, not for the module | One allowance per module, shared by both |
| Gitar on #133 | The fuzz check's part had no test | Tests added |

SonarQube gate passed at 100% coverage on new code.

Tirion: 3 runs, $0.74 (Sonnet, on the plan, so an estimate).

## [#135](https://github.com/Prashant-thakur77/sunset-shift/pull/135) Start the program on both versions, and refuse tests moved into another class loader

| Source | Finding | Result |
| --- | --- | --- |
| The 11 patches refused by hand on 22 December | They passed every check, and most were applications that no longer came up on Java 17. Nothing in the crew started one | After the packaging check the Challenger starts the finished archive of the old code on Java 8 and of the new code on 17, in the sandbox and without network, and compares how far each comes. A program that started before and fails now is tried once more, then refused with the cause from its own output. One that needs a database stops at the same place on both, and that is accepted. `BootNettyRpc`, one of the eleven, ends after 0.7 s with its own `InaccessibleObjectException` |
| Review by hand of [fror-common#2](https://github.com/sunset-shift-fleet/fror-common/pull/2) | One test needs a `URLClassLoader`, which the application class loader is on Java 8 and is not on 17. The patch ran the tests inside Maven in an isolated class loader instead. Tests, gate and review passed, and in a normal program the library found 0 of 11 resources | The Challenger refuses a patch that adds `useSystemClassLoader` false, `forkCount` 0 or `forkMode` never. A project that already had the setting keeps it. On that patch the check names both lines |
| Review of Tirion's change | It listed `surefire.forkCount`, a property Surefire does not have | Removed after reading the plugin's own `plugin.xml` |
| Coverage run before the push | The program starter was covered only by tests that need a real JDK, so new code stood at 73% | Tests with a stand-in sandbox and JDK that run everywhere |
| Gitar on this pull request | The limit of two programs was applied before old and new programs were matched, so a repository with many programs could compare the wrong ones | Programs are matched first, then the limit applies |
| `simulator-google-sheets` in the day run | All tests pass on Java 17. The application starts on Java 8 in 6.9 s and ends on 17 after 1.5 s: `ClassNotFoundException: org.elasticsearch.client.Client`, because the patch put Spring 5.3.39 under Spring Boot 1.5.18 | The new check refuses it. Tried on the real builds before the merge |
| `poli` in the day run, parked after five attempts | 77 calls were reported as different. The texts quoted a `NullPointerException` message that the JVM writes, and Java 17 words it differently | A text the JVM wrote is left out when another message quotes it |
| `SansOrm` in the day run, parked | One recorded call asked for 32,471,033 placeholders and ran out of memory on Java 8. That was kept as the expected answer | A call that exhausts memory or the stack on the old build counts as having no recorded answer |
| `copybook4java` in the day run, refused | The release gate ran the whole repository. The test of a sibling module fails on Java 17, and the module itself passes its 284 tests | The gate runs in the module's folder, and the Migrator is told the folder as well as the Maven id. The scan on the pull request still compiles every module |
| CI on #134 | A test of the network wait assumed that three modules start within 30 ms. On a slow machine the third came late | The three wait for each other, no timer |

SonarQube gate passed at 91.1% coverage on new code.

Tirion: 9 runs, $3.57 (Sonnet, on the plan, so an estimate).

## [#136](https://github.com/Prashant-thakur77/sunset-shift/pull/136) Check the run goal, and keep a module's place over a restart

| Source | Finding | Result |
| --- | --- | --- |
| Review by hand of [spring-security-fundamentals#3](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/3) | The patch opens two JDK packages in the jar's manifest. `java -jar` works on Java 17 and answers 32 requests like the old build. `mvn spring-boot:run`, the first way the README names, does not read the manifest and ends with `InaccessibleObjectException` | The Challenger refuses such a patch (`run_goal_without_opens`) unless `spring-boot-maven-plugin` gets the same packages as `jvmArguments`, and names the missing line. The Java 17 guide says so too |
| Review by hand of [TLVCodec#1](https://github.com/sunset-shift-fleet/TLVCodec/pull/1) | Its Spring 5.2.3 cannot read Java 17 classes, and every check had passed. The check for this did not run: it copied one part of the project without the parent above it. The request for approval did not say so | The check uses the class path from the build of the whole tree. On the same patch it now refuses with `framework_too_old`. A request names the checks that did not run |
| Review by hand of [lsql#1](https://github.com/sunset-shift-fleet/lsql/pull/1) | Its part `lsql-guice` keeps Guice 3.0, which cannot create an injected object on Java 17. Every check had passed, because no test of the project uses the injector | The library check lets Guice create one object on the new Java. It refuses this patch and names Guice 5.0.1 |
| Day run, `ph-xpath2` | A module approved on an earlier day stopped at the merge checks: the step that brings back its recorded behaviour was tested, but never connected in a real run | It is connected, and a run without it writes an event |
| Day run, `spring-security-fundamentals` | After its test pull request was merged, the module started from the beginning at every restart and lost five attempts. Then its older recorded behaviour blocked the new one | The start is marked with the number of the test pull request, so it happens once. The behaviour of the new base commit replaces the older one, which is kept beside it |
| Day run, `traveler` and others | Gitar asked for changes on Spring Framework 5.3 under Spring Boot 2.3, a pair the recipe chooses on purpose | The review rules for Java 17 now explain this pair and `--add-opens` in the manifest. They ask Gitar to report both as suggestions, and to ask for changes when it can name a missing class or method or a part that fails. This makes the review milder on these two points; the build, the tests, the recorded behaviour and the start of the program are still checked |
| Gitar on #135 | A call that ran out of memory was counted in two notes | It is counted in the note about memory only |

SonarQube gate passed at 87.2% coverage on new code.

Tirion: 13 runs, $4.46 (Sonnet, on the plan, so an estimate).

## [#137](https://github.com/Prashant-thakur77/sunset-shift/pull/137) Keep the session after an accepted answer, and allow known test failures

| Source | Finding | Result |
| --- | --- | --- |
| Review by hand of [dust#1](https://github.com/sunset-shift-fleet/dust/pull/1) | Every check had passed, because the patch opens `java.base/java.lang` for the tests. A program that uses the library does not get that option, and its expressions fail on Java 17 | The pull request and the request for approval name each package that only the tests open. A person decides, because the Challenger cannot know who needs it |
| Day run, `process-control` | After the merge its part `process-extension` was parked because it "failed on the old JDK". It was on Java 17 already | It is skipped with that reason, like the parts with classes |
| Study, `conversation-kit` and `ph-css` | The study copied each module without its parent, so the behaviour check did not run | It judges such a project through its root, as the crew does |
| Day run, `qute` | SonarQube, Gitar and the Challenger had passed. The release gate's own `mvn test` refused it with 13 dependants, for two tests that fail on Java 8 in the same way | The gate reads the recorded list of tests that failed before. On the real branch it allows those two and refuses when one of them is taken off the list. A failed check keeps the end of its output |
| Day run, `microservice_arch_springcloud` and `kafka-connect-jdbc-sink` | Gitar asked for a change, the crew answered with reasons and Gitar accepted. The crew then no longer knew which session wrote the unchanged patch, so its last gate refused it. The same had happened to two projects in the night | The session stays with the same patch, also over a restart |
| Gitar on #136 | The Guava version of a test had three advisories | Raised to 33.7.2 |

SonarQube gate passed at 92.6% coverage on new code.

Tirion: 4 runs, $2.02 (Sonnet, on the plan, so an estimate).

## [#138](https://github.com/Prashant-thakur77/sunset-shift/pull/138) Check a project whose web part runs npm

| Source | Finding | Result |
| --- | --- | --- |
| Review by hand of [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1) | Its web part calls npm before `compile`. The sandbox has no network, so the run that reads the class path failed, and the behaviour and Spring checks did not run | The run that only reads the class path skips the front-end steps. The tests and the package check still run the whole build |

SonarQube gate passed at 100.0% coverage on new code.

Tirion: 1 runs, $0.19 (Sonnet, on the plan, so an estimate).

## [#139](https://github.com/Prashant-thakur77/sunset-shift/pull/139) Say that the tests passed after the change

| Source | Finding | Result |
| --- | --- | --- |
| Gitar on [simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) | "Tests were run before the change, not after the Java 17 migration". They had run after it too, and passed. The text of the pull request did not say so, and the crew's reply did not change the verdict | The text names the tests that ran again on the new version, and how many had already failed before |
| Review by hand of [poli#8](https://github.com/sunset-shift-fleet/poli/pull/8) | Spring Boot leaves the `message` field out of its default error answers from 2.3 on. poli's pages print that field, so its users would have read "undefined" | The recipe guide and the review rule ask for `server.error.include-message=always` when a project crosses that version |
| Gitar | The number of tests that failed before counted a parameterised test once, and the total counted each of its calls | Fixed: both count calls |

SonarQube gate passed at 100.0% coverage on new code.

Tirion: 2 runs, $0.29 (Sonnet, on the plan, so an estimate).

## [#140](https://github.com/Prashant-thakur77/sunset-shift/pull/140) Keep approvals and own refusals over nights and rounds

| Source | Finding | Result |
| --- | --- | --- |
| Crew run on [ph-xpath2#1](https://github.com/sunset-shift-fleet/ph-xpath2/pull/1) | The approval came six minutes after the night had closed. The next run took it over and every check passed again, but the release gate looked for the worker's session only in the store of the current run, and parked the module with "Unknown subagent session" | The gate also looks in the stores of earlier nights, newest first, and only reads them. The log names the night the session came from |
| Crew run on [lsql#1](https://github.com/sunset-shift-fleet/lsql/pull/1) | The crew's check refused Guice 3.0 on Java 17 and Tirion raised it. Gitar called the upgrade unrelated, Tirion took it back, the check refused it again, and so on until all five attempts were used. The worker knew the reviewer's finding and not the older refusal | A refusal about the program itself stays with the module over all rounds and over a restart. The worker is told to keep the change and to answer the reviewer with the reason, and the pull request says which check asked for it |
| Gitar | The search also looked in later nights, and Omega takes a lock beside the file it reads, so an old night's folder was written to | Fixed: only earlier nights, and the session is read from a private copy |

SonarQube gate passed at 92.7% coverage on new code.

Tirion: 4 runs, $1.59 (Sonnet, on the plan, so an estimate).

## [#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141) Turn what a person found in the crew's patches into checks

Each fault below was in a patch that SonarQube, Gitar and the Challenger had all passed, and was found by running
the program before the approval.

| Source | Finding | Result |
| --- | --- | --- |
| Crew run on [microservice_arch_springcloud#1](https://github.com/sunset-shift-fleet/microservice_arch_springcloud/pull/1) | Seven services that need each other. On Java 17 the payment service does not start, because Feign 10.12 reaches into `java.lang.invoke` for a client interface with a default method | The library check makes such a client on the new JDK and refuses when that fails |
| Same | The start check had passed. Each service alone stops at once on both versions, because the configuration service is missing | When both programs stop at the same place, the check counts as not run, and the person who approves reads that |
| Crew run on [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1) | The Dockerfile builds on `maven:3-jdk-8` and names `eclipse-temurin:17-slim`, which Docker Hub does not have. The recipe guide warned about both in words | The Challenger reads every `FROM` line and refuses an image with an older Java or a tag nobody publishes, and names one that exists |
| Scan of all merged migrations with that check | `fleetman-webapp` and `para` had been merged with images on Java 8 and 11 | Repaired in [fleetman-webapp#3](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/3) and [para#3](https://github.com/sunset-shift-fleet/para/pull/3) |
| Crew run on [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1) | A library with Spring components of its own. The check looked only for programs that start a scan | Libraries that others scan are asked too |
| Crew run on [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1) | The same patch came back a third time, although the refusal had named the two missing libraries. The reason a person writes was stored and never read | The worker gets the reason, in the same night (at most twice) and in later ones, and a patch a person refused is not put before them again |

After the Feign find, the runnable programs of all merged migrations were built before and after their patch and
started on 8 and 17. Every one that starts on Java 8 starts on Java 17. The old build of `spring-boot-helloWorld` needs
files that are no longer at hand; its new one starts.

SonarQube gate passed at 92.1% coverage on new code.

Tirion: 6 runs, $3.77 (Sonnet, on the plan, so an estimate).

## [#142](https://github.com/Prashant-thakur77/sunset-shift/pull/142) Judge a migration against the base branch

| Source | Finding | Result |
| --- | --- | --- |
| Crew run on [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1) and [poli#8](https://github.com/sunset-shift-fleet/poli/pull/8) | A pull request is updated when the crew tries again. Gitar compared the new patch with the crew's earlier one and reported "Spring Boot downgraded from 2.7.18", although the base branch has 2.0.5 in one and 2.2.6 in the other | The pull request text names the version moves against the base branch, read from the POM files, and asks to judge the whole change against that branch. The review rules say the same. An advisory the base branch already has is now a suggestion, and one the change brings in still blocks |
| Same, `ratel` | Gitar agreed in the thread that the finding does not apply, and its summary stayed at "Blocked". Asked to update it, it wanted a new commit first | Nothing in the crew merges over a blocking review, so the pull request is open. The case is written up for the Gitar team |
| Crew run on [simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) | Spring Boot 2.7 refuses circular beans that a library brings, and the program stops at start. The worker found 2.5.15 by itself in its fifth attempt. The program then starts and all 32 tests pass, but a client can no longer sign in, and the activity list answers 500 | The recipe guide knows both. With Spring Boot 1.5.18 kept and one package opened in the manifest, tried by hand, all 46 requests get the answers of the old program, so the guide now says to try the small change first |
| Crew run on [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1) | The last gate ran `mvn test` outside the file sandbox that every other build of a target repository has had since #105. It showed because one of `tool`'s tests asks a cloud service and waits without a limit | The gate runs in the same sandbox. Tried with the real Maven: the 4 tests of `javasist-demo` pass in it, and of the home folder it sees only the folders that hold the JDK, Maven, the local repository and the module |
| Gitar, bug | A removed version was paired with the first added one, so a dependency swapped for another read as a version move of the new one | Fixed: both sides must name the same artifact |
| Gitar, quality | The text said that earlier commits are attempts the crew dropped. Nothing had read that | Fixed: the sentence only asks to judge the change against the base branch |
| Approval of `tool` and `pizzeria` | A library JAR that hides classes of the JDK, and a start line that runs a WAR with `java -jar` | Both are in the guide |

Docker Hub no longer has `openjdk:8`, `8-jdk`, `8-jre`, `8-slim`, `8-jdk-alpine`, `8-jre-alpine` or `12-alpine`
(asked on 23 December 2026). Nine projects of the fleet start a `Dockerfile` from one of them and cannot build it
on a machine that does not hold the old image.

SonarQube gate passed at 89.1% coverage on new code.

Tirion: 6 runs, $1.28 (Sonnet, on the plan, so an estimate).

## [#143](https://github.com/Prashant-thakur77/sunset-shift/pull/143) Make two patterns linear and drop literal defaults

| Source | Finding | Result |
| --- | --- | --- |
| SonarQube on main, S8786 | The expression that puts a refusal's text on one line takes quadratic time on a long run of spaces. Measured: 48 ms for 10,000 of them, 606 ms for 40,000 | Replaced by one pass over the text |
| SonarQube on main, S8786 | The same shape in the expression that reads `FROM` lines of a repository's Dockerfile: 1,656 ms for 40,000 spaces | Replaced by string functions |
| SonarQube on main, S7737, two places | An object literal as the default of a parameter | Moved to a constant |

The gate had passed with these four, because it looks at ratings and not at the count. Both texts come from outside
the crew, so a hostile one of 200,000 characters is now a test for each.

SonarQube gate passed at 100.0% coverage on new code, and none of the four is left.

Tirion: 1 run, $0.19 (Sonnet, on the plan, so an estimate).

## [#144](https://github.com/Prashant-thakur77/sunset-shift/pull/144) Add the scan as an npm package

`npx sunset-shift scan <folder | owner/name | GitHub URL>` shows what a night would do with a Java repository, without
a clone of this one, a key or an account. The package holds one bundled file and has no dependencies. The scan is the same
code the crew runs before a night; Omega and the model SDKs are not in the bundle, and a test checks that.

Tried from an empty folder before the pull request: the packed file was installed and scanned `apache/commons-cli`
(36 main files, 52 test files, 464 test methods, Java 8).

The first check run failed on formatting, and a second task fixed it.

Tirion: 3 runs in 2 sessions, $0.87 (Sonnet, on the plan, so an estimate).

## Rehearsal, 22 December 2026 (daytime)

Between the two nights the crew ran by day on 19 repositories with a cap of $25, to find what would stop it. A rehearsal gets a future date as its folder name (`2026-12-26`) so that it cannot collide with a real night. It is not counted as a night anywhere.

Most of what stopped modules was the crew's own fault. Each fault was fixed before the next night:

| Seen in the rehearsal | Cause | Fixed in |
| --- | --- | --- |
| "HTTP 422" for a module that had passed every check | A second pull request from a branch that already had one | #98 |
| Attempts used up on a build that Tirion's sandbox refused | The session ended on the refused command and the crew gave it nothing back | #100 |
| "Behaviour changed" for a module whose behaviour was the same | The check's own sandbox kept the class loader from a jar that a manifest named | #102 |
| A 20-minute wait for a scan that had failed in its third minute | The gate asked SonarQube only and never looked at the job | #101 |
| All tests pass, and the module can no longer be packaged | No check built the archive | #101 |
| With two modules at once, the second could not start Tirion | Each run opened an Omega supervisor under one id | #103 |
| An approved merge could not run | `gh` was looked for in system folders only, and here it is in the user's own | #103 |
| A module went on without the tests a person had just merged for it, and its pull request showed eight files instead of one | It kept the commit it was first prepared on | #103 |
| The Migrator got "passed on the old JDK and now fails" 48 times, and never the reason | The cause of a failing test was read and then dropped | #102 |
| Gitar explained what was wrong and how to fix it, and the Migrator could not act on it | Only the title of the finding was passed on | #104 |
| A module waited for a review that was already there | Gitar's verdict was "Blocked", which the crew did not know | #104 |
| SonarQube refused `Just-Evaluator` at 0% coverage, and it has 164 tests | The scan we had set up in the fleet never measured coverage, so every change to Java code would have failed | The fleet's own scan, see below |
| After a restart, a patch with Tirion's edits in it was recorded as the codemod's, and that skips the release gate | The module began again in a worktree that still held the edits | #111 |

One stop was not the crew's. Gitar refused `kafka-connect-jdbc-sink#1` and `jcommander-spring-boot-starter#1` because their own CI still built with JDK 8. The crew's token may not write workflow files, and that stays so. The coding assistant named in the README set JDK 17 in those workflows for the owner, outside the crew, on the `sunset-base` branch: first in eight fleet repositories, then, after the benchmark showed the same refusal on `ph-css#1`, in the 25 others whose workflows still named an older JDK. It is part of setting a repository up.

The scan was ours to repair, not the gate. On 22 December a setup script, run outside the crew, added JaCoCo to the scan workflow on `sunset-base` in 121 of the 156 fleet repositories; the other 35 already use it. The gate's limit of 80% on new code stayed as it is. After the change SonarQube measured 84.1% on `contargo-types` and 89.7% on `liquibase-linter`, both 0% before.

## Fleet night, 22 December 2026 (UTC)

The third full-fleet night, on `main` at 844d3a1 with a $250 night cap and a $15 repository cap, both
on estimates: Tirion ran on a Claude plan, which bills no single run. Its files are in
[`runs/2026-12-22/`](../runs/2026-12-22/), and `pnpm night:stats --runs-dir runs --epoch 2026-12-22` prints the times, the
module counts and the park reasons.

The controller started once, at 19:38, and read the repositories. The first module began at 22:02:11 and
the night closed by itself at 05:10:00, after 7 h 07 min 49 s with no restart, events at most a minute
apart and timestamps in order. The crew was busy for all of it.

| Figure | Value |
| --- | --- |
| Migrations merged | 23 repositories in this night, 34 in all |
| Modules | 158 started: 23 merged, 88 parked, 20 refused, 26 skipped, 1 unfinished when the window closed. 321 more waited for a module that had parked |
| Refused before a pull request | 72 attempts, by the build, the frozen tests, the class version, the packaging or the behaviour check |
| Refused on the pull request | 83 attempts: 34 by SonarQube and Gitar both, 23 by SonarQube alone, 22 by Gitar alone, 4 by the release gate |
| Tirion runs | 379, for $65.35 by Tirion's own estimate |

The morning report is [issue 4 of night-reports](https://github.com/sunset-shift-fleet/night-reports/issues/4),
posted by the crew at 05:10.

No person changed code or restarted anything. Decisions did come from outside: the coding assistant
named in the README read each merge request for the owner, approved 24, refused 11 and merged the
crew's own test requests. Every one is in the table [Who approves](#who-approves).

### What the checks caught

| Repository | What happened |
| --- | --- |
| [ReflecT](https://github.com/sunset-shift-fleet/ReflecT/pull/1) | SonarQube refused the first patch at 42.1% coverage of new code: 23 files, most of them optional rewrites. Tirion took those back and left two files, four lines in and five out. The gate passed and the patch was merged |
| [fluentxml4j](https://github.com/sunset-shift-fleet/fluentxml4j/pull/1) | The same loop: 50% coverage of new code with five rewritten files, then two `pom.xml` files and nothing else. Merged |
| [para](https://github.com/sunset-shift-fleet/para/pull/1) | The same loop on a server of five modules: 27.0% with 35 files, then six build files. The original on 8 and the new version on 17 gave the same answers to 299 requests. Merged |
| [mapper](https://github.com/sunset-shift-fleet/mapper/pull/1) | A recipe turned a cast inside `while (fn instanceof …)` into a pattern variable that never changes, so a nested wrapper looped for ever. All 86 tests passed. Gitar named the loop, Tirion removed it. Still parked: 76.2% coverage of new code where the gate asks for 80% |
| [spring-boot-hashids](https://github.com/sunset-shift-fleet/spring-boot-hashids/pull/1) | An annotation library was added in a scope that leaves it out of the JAR, so a start-up method would have stopped running without an error. Found by Gitar, fixed by Tirion, merged |
| [iyzico-kafka-demo](https://github.com/sunset-shift-fleet/iyzico-kafka-demo/pull/1) | An old Kafka client stayed pinned under a newer Spring Boot. Found by Gitar, fixed by Tirion, merged after both services had passed payments through a real broker |
| [apollo](https://github.com/sunset-shift-fleet/apollo/pull/1) | 12 modules, 466 tests. The last patch told Maven's dependency check to ignore two libraries. The rule "Checks are never weakened" refused it, and an owner has to decide |
| [cf-java-component](https://github.com/sunset-shift-fleet/cf-java-component/pull/1) | From a 2014 pre-release of Spring Boot to 2.7.18. The gate passed on the fifth attempt; Gitar kept refusing a Jackson version with open advisories |
| [lumen](https://github.com/sunset-shift-fleet/lumen/pull/1) | A compiler for the JVM. A frozen test expects `String` to have three interfaces; since Java 12 it has five. Tirion hid the two new ones from the compiler, and all 38 tests passed. Gitar named that, and an ASM version that cannot read newer class files. The fourth attempt fixed both: the compiler works with the full list again. Still refused: 34.4% coverage of new code, most of it optional rewrites |

### What every check missed

Eleven patches had passed everything and were refused after they were started for real on Java 17:

- `fleetman-webapp`, `TLVCodec` and the example application of `jaxxy`: the Spring version cannot read Java 17 classes, and no test starts the application.
- `microservice_arch_springcloud`: the patch moved Spring Cloud to a release that ignores `bootstrap.yml`, so its services do not start, and its gateway no longer finds them. Kept on the old release with a newer Spring Framework, five services run on 17 and the gateway answers as before.
- `sqlMask`: the recipe added an annotation library with a scope that leaves it out at run time. The application stops at its start.
- `as2-peppol`: BouncyCastle 1.67 cannot open a keystore encrypted with AES on Java 17. The tests hold no keystore, and the project's own image makes one.
- `carbon-crypto-service`: the newer bundle plugin asks for a component runtime that the server these bundles are made for does not offer. They do not load.
- `BootNettyRpc`: Spring 4.3 needs `java.base/java.lang` opened. The patch opened it for the tests, and `java -jar` crashes. One line in the manifest of the executable JARs is enough: with it, client and server give the same answer on 17 as before on 8.
- `javasist-demo`: after it rewrote a loaded class, a failed `CompletableFuture` hung the new version on 17 in 10 of 24 runs, and the original on 8 in none. Its transformer returned the new bytes for every class that loaded at that moment. A one-line check cures it (24 of 24 runs finish).
- `jot`: a Java agent that records method calls. On 17 it reports "Installed" and then records nothing, without an error, because its ByteBuddy 1.10.18 cannot read Java 17 classes. With 1.11.22 it prints the same 51 lines as on Java 8.
- `pizzeria`: Hibernate 5.2 needs JAXB and Spring 5.0.2 needs the same package opened. With both in place its pages are as long as on Java 8, 13,113 and 6,262 bytes.

A parent module's patch was compared by its own classes, and a parent has none: the behaviour check made
0 calls for the 15 repositories merged this night that have more than one module, and still read as passed. Their tests
did run, in every module.

### What the crew got wrong

| Fault | Repositories it cost | Task |
| --- | --- | --- |
| The Java 17 recipe holds optional style steps. They touch lines no test runs, so SonarQube refuses the coverage of new code | mapper, dust, ratel, blazingcache, process-control, sqlMask, qute, ph-schematron, springdoc-openapi, tool, moduliths, CoCoTemp, lumen | 131 |
| "Tests are hidden" was read from the POM instead of from a test run | babbler (27 modules, about 1,180 tests), SansOrm (85 tests), logstash-logback-encoder (its reports are in a folder of their own) | 133 |
| A module in a subfolder was judged in the root folder, so every test looked removed | traveler, copybook4java, a module of springmvc-mustache | 120 |
| One recipe step crashed and ended the module | adaptive-alerting, lsql | 127 |
| The recipe updated the JAR of a Gradle wrapper that Maven never uses, and a patch may not hold a binary file | springmock, traveler | 127 |
| A library object that only prints itself differently counted as changed behaviour | fan-forge-backend | 126 |
| The same patch was tried up to three times more | mapper, common-base | 121 |
| Coverage of 0 was read from a run in which the coverage tool had not worked. `poli` measured 0 seven times, so the crew wrote tests seven times and never began the migration; six of those requests were merged before anyone asked why the figure did not move | poli, xsync, chemicaltagger | 119 |
| The connection to the model broke during builds of more than two minutes, and each break counted as an attempt | common-kafka (3 modules), kafka-connect-jdbc-sink, spring-security-fundamentals | 123 |
| The licence check of the project refused the scan workflow that the crew's own setup had added | maven-enforcer (5 modules) | 136 |
| The request did not say that a higher Java level is its purpose, and Gitar reported it as a bug | process-control, zainabed-spring-security-jwt, laf-vertx, springmvc-mustache | 132 |
| Nothing in the crew starts an application, so an old Spring or ByteBuddy that cannot read Java 17 classes passed every check | fleetman-webapp, TLVCodec, jaxxy, BootNettyRpc, pizzeria, jot | 118 |
| Our scan step reported 0% coverage for projects that set their own test options, because they drop the coverage tool | springmvc-mustache (316 tests pass), apollo (466) | scan step |
| Our scan step tests every project on Java 17, and some old ones cannot be built there before they are migrated | xgossip, es6draft, aws-device-farm-jenkins-plugin, bitbucket-push-and-pull-request-plugin, tankerkoenig-api-client, vertx-maven-plugin, engage-api-client | scan step |
| A plugin of the build does not see the shared Maven repository, so the worker could not run one build, and its test options stopped Java from starting | hashicorp-vault-plugin | 139 |
| A parent POM that is not the root was measured alone, where no test runs | dynodao (6 modules) | 128 |
| New tests were dropped because three tests that were there before need the network, which the worker does not have | ciftools-java | 137 |

Three of Gitar's findings were wrong and were checked by hand: a protobuf descriptor in `ratel` that it
called corrupted is identical byte for byte, `as2-peppol` builds although a version is not named in its
POM, and the version pin it missed in `moduliths` was one the crew itself had added a push earlier. It
was right where nothing else was: it held back `tensquare` and `CoCoTemp`, whose Spring Boot 2.1 cannot
start on Java 17, the annotation library in `jaxxy` and the open advisories in `titanite`.

At 03:38 UTC Gitar's comments began to say that this account is close to its monthly review limit. Its
documentation says that a deferred review gives no new approval. The crew has never seen a deferred
comment, and it could read the old verdict in one as the new verdict. No merge of this night went that way: the
first merge of each repository waited for a decision. Task 138 closes it.

### Parks that were right

- `neba` and `keti` do not build on Java 8 as they stand.
- `myoss-starter-projects`: 170 of 171 tests pass. The last one holds only while the clock counts in milliseconds, as on Java 8, and frozen tests are not edited.
- `jdbcTemplatePlus` and `common-base`: tests that pass on Java 8 fail on Java 17.
- `chaos-engine` used its five attempts on a build that failed. Its cause has not been looked at yet.

One approved migration, `ph-xpath2`, was approved after the window had closed and is not merged. It is
not in any count above.

## Day runs, 23 December 2026 (UTC)

The night left 11 migrations refused by hand, and pull requests
[#134](https://github.com/Prashant-thakur77/sunset-shift/pull/134) to
[#143](https://github.com/Prashant-thakur77/sunset-shift/pull/143) gave the crew checks for what it had
missed. Four runs then asked it for the same repositories again, to see whether the crew would find by
itself what somebody had to find for it in the night. They are day runs with a person at hand, not a night, and no
night figure in this repository includes them.

| Run | Started | Repositories | Merged | Migrations refused by hand |
| --- | --- | --- | --- | --- |
| [`runs/2026-12-23/`](../runs/2026-12-23/), code of #135 | 07:05 | 30 | 9 | 7 |
| [`runs/2026-12-24/`](../runs/2026-12-24/), code of #137 (the folder's date is a label, the run was on the 23rd) | 10:20 | 17 | 7 | 6 |
| [`runs/2026-12-25/`](../runs/2026-12-25/), code of #141 (also a label) | 12:32 | 13 | 6 | 2, both back in the same run |
| [`runs/2026-12-27/`](../runs/2026-12-27/), code of #142 (also a label) | 14:09 | 9 | 6 | 1, back in the same run |

In the first run the new checks refused, before any person looked:

- `fleetman-webapp`, `BootNettyRpc`, `simulator-google-sheets` and `spring-security-fundamentals`, because
  their Spring cannot read Java 17 classes (`framework_too_old`).
- `jot` and `lumen`, because their ByteBuddy or ASM cannot (`class_reader_too_old`).
- `jaxxy` and `fleetman-webapp`, because the finished program starts on Java 8 and stops on 17
  (`program_does_not_start`).

Over the four runs, ten of the 11 came back with a patch that works and were merged: `sqlMask`, `fleetman-webapp`, `jot`,
`jaxxy`, `TLVCodec`, `microservice_arch_springcloud`, `pizzeria`, `javasist-demo`, `as2-peppol` and `carbon-crypto-service`.
Each program was run on both versions again before the approval. `BootNettyRpc` is the one still open.

The first run also passed patches that had to be refused by hand. `TLVCodec` and `lsql` have the old
library in a part of the project the check did not read, which #136 cured. `tool` and `dust` are
libraries that work in their own tests and fail in a program that uses them. `pizzeria` lacks a JAXB library, and
nothing in the crew looks for that.

`poli` showed one more thing no check looked at. Spring Boot leaves the `message` field out of its default
error answers from 2.3 on. poli's own pages print that field on every failure, so its patch was refused, and the
[recipe guide](../recipes/java17/guide.md) now asks for the setting that keeps it. Nine migrations
merged earlier cross the same version. Their code neither writes such a message nor reads one, so
they stay merged; an outside client that reads the field from them would find it missing.

The second run showed four ways the crew got in its own way:

- [ph-xpath2#1](https://github.com/sunset-shift-fleet/ph-xpath2/pull/1) had been approved six minutes after
  the night closed. The run took the approval over, and its last gate then looked for the worker's session in
  the wrong night ([#140](https://github.com/Prashant-thakur77/sunset-shift/pull/140)).
- The pull request text said the tests ran before the change and left out that they ran again after it. Gitar
  blocked [simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5),
  [traveler#4](https://github.com/sunset-shift-fleet/traveler/pull/4) and
  [lsql#1](https://github.com/sunset-shift-fleet/lsql/pull/1) for that
  ([#139](https://github.com/Prashant-thakur77/sunset-shift/pull/139)).
- On [lsql#1](https://github.com/sunset-shift-fleet/lsql/pull/1) the crew's own check refused Guice 3.0 and
  Tirion raised it to 5.0.1. Gitar called that upgrade unrelated, Tirion took it back, and the check refused
  it again, until all five attempts were used. The worker had been told the reviewer's finding and not the
  older refusal. It now gets both, and the pull request says which check asked for the change
  ([#140](https://github.com/Prashant-thakur77/sunset-shift/pull/140)).
- `tool` and `pizzeria` came back with the patch that had been refused hours before, although each refusal
  named the cure. The crew stored what a person wrote and never showed it to the worker. Now the worker gets
  it, in the same night too ([#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141)).

It also passed two patches with faults no check had looked for. In the
[bookstore of seven services](https://github.com/sunset-shift-fleet/microservice_arch_springcloud/pull/1) the
payment service does not start on Java 17, and that only shows when all seven run together. In
[ratel](https://github.com/sunset-shift-fleet/ratel/pull/1) the Dockerfiles could not build. Both are checks
since #141, and the second one, asked about everything merged so far, found two old images in `fleetman-webapp`
and `para`. Those are [repaired](https://github.com/sunset-shift-fleet/para/pull/3).

The third run is the one where a refusal stopped being the end. When a person refuses a patch now, the
worker gets the written reason in the same run. [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1) and
[pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1) were refused with a cause and a cure, and each came
back two to three minutes later with that change and nothing else.
[javasist-demo#1](https://github.com/sunset-shift-fleet/javasist-demo/pull/1), refused in the night and again in a day run,
came back with the one line that both refusals had asked for. The crew's own checks sent
[simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) back before anybody
read it, because the program did not start.

On [spring-security-fundamentals#3](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/3) the new patch kept the error
messages, as the refusal had asked, and left the monitoring settings in their Spring Boot 1 form. SonarQube, the 61 tests
and the start check passed. Asked by hand, `/actuators/status` and six more addresses answered 404. Gitar named the same
fault before any approval was asked for, and Tirion had the right settings in one minute.

What that run got wrong, or could not finish:

- Gitar blocked [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1) for a downgrade the change does not make. It agreed in the
  thread and kept the block, because it reviews again only after a new commit ([#142](https://github.com/Prashant-thakur77/sunset-shift/pull/142)).
  The fourth run pushed one, and the block was gone.
- The last gate ran `mvn test` outside the file sandbox every other build runs in. It showed on `tool`: one of its
  tests calls a cloud service and waits for the answer without a limit, and the gate waited with it. The gate is in
  the sandbox since #142.
- `fror-common` was refused by SonarQube and Gitar together, for a test that checks less than before. That refusal is right.

The fourth run took what the others had left open, with three new repositories.

- [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1), [as2-peppol#1](https://github.com/sunset-shift-fleet/as2-peppol/pull/1) and
  [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1) came through on patches that answer the refusals. On `as2-peppol` Gitar named the
  advisories of BouncyCastle 1.70, and Tirion moved it to 1.82. Messages signed and encrypted by the old version are read by the
  new one, and the other way round, in all 120 combinations.
- On [simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) Gitar was right against
  everybody else. The crew's checks had passed, the program starts and answers as before, and Gitar kept asking for the
  integration tests, which the project's default build skips. Run by hand, all 24 pass on Java 8 and all 24 fail on Java 17:
  the test process needs the open package that the program already has. With that one line they pass. The crew had stopped
  before it, because Tirion gave the same patch twice.
  The result was written into Gitar's thread, and Gitar pushed the line itself. In this project only Tirion writes changes,
  so that commit is not merged and the pull request waits for the crew's next attempt.
- Nothing in the crew notices that a project skips some of its tests by default. The recipe
  guide now says it to the worker; a check for it is still to be written.
- [kafka-sink-connector#2](https://github.com/sunset-shift-fleet/kafka-sink-connector/pull/2) passed every check and could not have
  run. The jar is built for Java 17, and the project's Dockerfile puts it into a Kafka Connect image that still runs Java 11. The
  refusal named an image that runs Java 21. The worker came back within minutes with that one line, and the connector loads in it. The
  crew's check of Docker images does not look inside an image that hides its Java version in a parent image.
- [carbon-crypto-service#1](https://github.com/sunset-shift-fleet/carbon-crypto-service/pull/1) is a set of bundles for a Java server.
  They were started in that server's own bundle runtime, the old ones on Java 8 and the new ones on 17, and text encrypted by one is
  decrypted by the other.
- `BootNettyRpc` stopped again. Tirion gave the same patch twice, and its Spring still cannot read Java 17 classes.
- `chemicaltagger` was not finished. Its planted-bug check had run for 24 minutes on one module when the run was ended by hand
  at 15:08, to leave the machine to other work.

## Who approves

The crew asks a person before the first merge into a repository, and before it relies on tests it wrote itself. On 22 December the owner handed the reading of those requests in the `sunset-shift-fleet` repositories to the coding assistant named in the README. Each diff is read before the decision, and nothing with a failed scan or a blocking review is merged by hand.

| Request | Decision | Why |
| --- | --- | --- |
| [blog-2014-12-06-mock-spring-bean#1](https://github.com/sunset-shift-fleet/blog-2014-12-06-mock-spring-bean/pull/1), migration | Approved | Gate, Gitar, frozen tests and behaviour checks all passed on the same commit. Started for real a night later: the application comes up on Java 17 only with `--add-opens java.base/java.lang=ALL-UNNAMED`. The patch gave that option to the tests and did not say that the application needs it too |
| [fleetman-webapp#1](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/1), 681 lines of new tests | Merged | Tests only; they pin the locale and the time zone, record present quirks as they are, and the scan and Gitar passed |
| [spring-boot-helloWorld#1](https://github.com/sunset-shift-fleet/spring-boot-helloWorld/pull/1), migration | Merged by the owner | Spring Boot 2.1.3 to 2.7.18 and Java 17, the Docker image to match, the JUnit 4 engine kept; the scan, Gitar and every check passed. The owner pressed Merge on GitHub 23 seconds after the crew asked, before the assistant had read it |
| [excel-streaming-reader#1](https://github.com/sunset-shift-fleet/excel-streaming-reader/pull/1), migration | Approved | Java 17 release, three plugin versions and one pattern match; 171 of 357 mutants killed before and after |
| [Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito#1](https://github.com/sunset-shift-fleet/Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito/pull/1), migration | Approved | Spring Boot 2.4.0 to 2.5.14 with one setting that keeps the old order of `data.sql`; Gitar had found a version going down, and that was fixed on the way; 12 of 18 mutants killed before and after |
| [contargo-types#1](https://github.com/sunset-shift-fleet/contargo-types/pull/1), migration | Approved | Java 17 release, compiler plugin 3.5.1 to 3.16.0, Mockito 1.10.19 to 3.12.4; every gate passed. The repository's own `pipeline` job fails because GitHub no longer runs `actions/cache@v1`, not because of the patch |
| [enumstatemachine#1](https://github.com/sunset-shift-fleet/enumstatemachine/pull/1), migration | Not approved | Gate and Gitar passed, but the crew had recorded the wrong author for the patch and so had skipped the release gate (#111). The module runs again after the fix |
| [pheno4j#1](https://github.com/sunset-shift-fleet/pheno4j/pull/1), migration | Approved | Four attempts. Gitar twice asked what a 2017 Neo4j does on Java 17; Tirion then gave the two database profiles a JVM of their own with the opens Neo4j needs. No test covers that part, so the README's command was run by hand on Java 17: the graph built (280,512 nodes) and the server answered queries |
| [liquibase-linter#1](https://github.com/sunset-shift-fleet/liquibase-linter/pull/1), migration | Approved | Four attempts. The project's own PMD rules refused three patches, SonarQube one (72.9% coverage on new code) and Gitar two; Tirion fixed each. The mutation score of the last patch was first measured too low, because the machine had lost 28 results, and passed when measured again (#112). Tests unchanged |
| [fhnw-verneauth#1](https://github.com/sunset-shift-fleet/fhnw-verneauth/pull/1), migration | Approved | Two attempts. Gitar saw that the image's build stage still used JDK 8 and Tirion moved it. Spring Boot 2.3.3 to 2.5.5, the first line with Java 17 support; 540 recorded calls give the same answers and the mutation score is unchanged (69 of 152) |
| [config-server#1](https://github.com/sunset-shift-fleet/config-server/pull/1), migration | Approved | One attempt, one file. Spring Boot 2.1.1 to 2.7.18 with the Spring Cloud line that belongs to it. The project's two tests start the server, through `main` and with the full context, and both pass on Java 17. SonarQube passed and Gitar approved without findings |
| [kotlin-aspectj-maven-example#1](https://github.com/sunset-shift-fleet/kotlin-aspectj-maven-example/pull/1), migration | Approved | Four attempts. The challenger refused the first, whose classes were not built for Java 17. The scan job failed on the second because SonarQube Cloud answered 502 and on the third because Maven Central answered 429; #115 stops counting such faults against the patch. AspectJ 1.9.1 to 1.9.8 and Kotlin 1.3.40 to 1.6.0, the first lines that compile for Java 17, and `http` repository addresses to `https`. The project's test passes only when the aspect is woven into the class. SonarQube passed and Gitar approved without findings |
| [oauth2-with-jira#1](https://github.com/sunset-shift-fleet/oauth2-with-jira/pull/1), migration | Approved | Second attempt; the challenger refused the first because the mutation score fell. Spring Boot 2.1.2 to 2.7.18, its OAuth auto-configuration to 2.6.8, and the CircleCI image from JDK 8 to 17. The JUnit 5 engine is left out so the project's JUnit 4 test still runs, and that test starts the whole application. A real login at Jira could not be tested. SonarQube passed and Gitar approved without findings |
| [fleetman-webapp#2](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/2), migration | Refused | Every check had passed: SonarQube, Gitar, the frozen tests, the behaviour checks, packaging and the release gate. Built and started by hand on Java 17, the application does not come up: Spring 5.2.6 (Spring Boot 2.3.0) cannot read Java 17 class files when it scans for components, and no test starts the application. It needs Spring Boot 2.5.5 or later. Task 118 makes this a check of the Challenger |
| [xsync#1](https://github.com/sunset-shift-fleet/xsync/pull/1), 436 lines of new tests | Merged | Tests only, on present behaviour; the scan and Gitar passed. The project's own workflow never starts, because GitHub has retired the Ubuntu 20.04 image it asks for |
| [chemicaltagger#1](https://github.com/sunset-shift-fleet/chemicaltagger/pull/1), 178 lines of new tests | Merged | Tests only; they cover the tokenisers, the text clean-up and one run of the whole tagger. The scan and Gitar passed |
| [Just-Evaluator#1](https://github.com/sunset-shift-fleet/Just-Evaluator/pull/1), migration | Approved | Four attempts. SonarQube refused the second at 21.4% coverage of new code: 16 files, most of them optional modernisation no test runs. The third changed nothing and was not pushed again. In the fourth Tirion took the optional edits back and kept three files: the build, the CI image and one field access that Java 17 guards. 164 tests pass. Gitar's open suggestion, two close versions of Lombok, does not block |
| [jcommander-spring-boot-starter#1](https://github.com/sunset-shift-fleet/jcommander-spring-boot-starter/pull/1), migration | Approved | One file. Tirion raised Spring from 5.2 to 5.3.11 because the old one cannot read Java 17 classes. Gitar asked whether the parent uses that property; built by hand, it does. The nine tests start real applications on Java 17 and pass |
| [mvp4g2#1](https://github.com/sunset-shift-fleet/mvp4g2/pull/1), migration of the parent module | Approved | Two attempts. SonarQube refused the first for coverage and duplicated lines; Tirion then took back the optional edits in seven classes and changed only three build files. One test resource is left out of the build: a stub that does not compile and that no test names. All 166 tests pass. Gitar's suggestion, an unused `provided` dependency, does not block |
| [signer#1](https://github.com/sunset-shift-fleet/signer/pull/1), 478 lines of new tests | Merged | Tests only; they pin known signatures for three algorithms, every way a request is turned away, and that the application starts. The scan and Gitar passed; Gitar's note that one test leaves the application running does not block |
| [signer#2](https://github.com/sunset-shift-fleet/signer/pull/2), the migration | Approved | `pom.xml` only: Java 17, Spring Boot 2.5.5, which can read Java 17 classes, and a pinned `spring-aspects` version removed. Built again by hand on Java 17: 33 tests pass, and one of them starts the application |
| [springboot-security-simple-jwt#1](https://github.com/sunset-shift-fleet/springboot-security-simple-jwt/pull/1), 204 lines of new tests | Not merged | Gitar asks for a test that the login filter is registered for `/secured/*`, and it is right: without one, a migration could leave the page open with every test green |
| [a-vaadin-helper#1](https://github.com/sunset-shift-fleet/a-vaadin-helper/pull/1), 203 lines of new tests | Merged | Tests only; they pin how offsets become pages, how sort orders are read and what the data provider returns. The scan and Gitar passed with no finding |
| [buycycle#1](https://github.com/sunset-shift-fleet/buycycle/pull/1), 186 lines of new tests | Merged | Tests only; how requests are compared, tables filled and errors worded. They cover the plain data classes, not the part that talks to a Windows trading program. The scan and Gitar passed |
| [a-vaadin-helper#2](https://github.com/sunset-shift-fleet/a-vaadin-helper/pull/2), the migration | Approved | `pom.xml` only: Java 17, and Byte Buddy 1.12.23 so that Mockito can read the new classes, which the second attempt added after Gitar refused the first. It is a library and none of its classes is found by a Spring scan. Built again by hand on Java 17: 14 tests pass and it packages |
| [iw1819#1](https://github.com/sunset-shift-fleet/iw1819/pull/1), 835 lines of new tests | Merged | Tests only; who may vote, delete and change a user, that a disabled user is logged out, that HTML is escaped, and the messages sent to a group. The scan and Gitar passed with no finding |
| [buycycle#2](https://github.com/sunset-shift-fleet/buycycle/pull/2), 154 lines of new tests | Merged | Tests only; how a definition file is read, and what happens when it is missing or broken. Gitar approved and noted that no fixture holds Korean text in the MS949 encoding, so that line of the source is read by hand when the migration comes |
| [grizzly-spring-boot-starter#1](https://github.com/sunset-shift-fleet/grizzly-spring-boot-starter/pull/1), the migration | Approved | Java 17 in the build files, one dependency declared and one call renamed. Built again by hand on Java 17: 7 tests pass, and three of them call a real Grizzly server that Spring starts. The JSP module had no tests before and has none now |
| [buycycle#3](https://github.com/sunset-shift-fleet/buycycle/pull/3), 67 lines of new tests | Merged | Tests only; how a command is handed from one thread to another and what comes back when it takes too long. The scan and Gitar passed with no finding |
| [jpmcli#1](https://github.com/sunset-shift-fleet/jpmcli/pull/1), 116 lines of new tests | Not merged | Gitar asks for a change: one test expects an error for the wrong reason. The module also holds 53,000 lines that no test reaches, so these tests would not bring it near the 40% it needs |
| [jabci#1](https://github.com/sunset-shift-fleet/jabci/pull/1), 249 lines of new tests | Not merged | Gitar asks for a change, and it is right: the tests write a message and read it back with the same generated class, so a changed wire format would pass |
| [spring-graphql-sample#1](https://github.com/sunset-shift-fleet/spring-graphql-sample/pull/1), 222 lines of new tests | Merged | The tests check what each query and mutation asks the store for, the id a new author gets and the answer for a missing book |
| [My-Column#1](https://github.com/sunset-shift-fleet/My-Column/pull/1), 234 lines of new tests | Not merged | The scan failed: one new test compiles with Java 8 only. As a frozen test it could never pass after the migration |
| [tomcat_exporter#1](https://github.com/sunset-shift-fleet/tomcat_exporter/pull/1), the Java 17 patch | Approved | Java 17 and a newer WAR plugin, nothing else. Built on Java 17: 9 tests against a real Tomcat pass and the WAR is packaged; the image already used Java 17 |
| [fan-forge-backend#1](https://github.com/sunset-shift-fleet/fan-forge-backend/pull/1), 291 lines of new tests | Merged | The project's only test printed "This is a test!". The new ones check the models, the roles of a user and that a user's text form hides the token |
| [spring-graphql-sample#2](https://github.com/sunset-shift-fleet/spring-graphql-sample/pull/2), the Java 17 patch | Approved | Spring Boot 2.5.5, and one setting so the sample data loads after the tables exist. 16 tests pass on Java 17; started for real, the application answered a query with its authors and editors |
| [spring-kafka-processor#1](https://github.com/sunset-shift-fleet/spring-kafka-processor/pull/1), 500 lines of new tests | Not merged | The tests are sound, but the scan cannot build the project: it needs `javafx.base` 11.0.0-SNAPSHOT, which can no longer be downloaded. The base branch fails in the same scan |
| [aws-device-farm-jenkins-plugin#1](https://github.com/sunset-shift-fleet/aws-device-farm-jenkins-plugin/pull/1), 180 lines of new tests | Not merged | The tests are sound, but the scan builds with Java 17 only and the plugin's old annotation processor does not run there. The scan step has to build such a project on its own Java first |
| [InterSensorService#1](https://github.com/sunset-shift-fleet/InterSensorService/pull/1), 149 lines of new tests | Not merged | The tests are sound, but 52 of 4,124 lines are covered. Tests of this size would not bring the module to the 40% it needs, so the night's budget goes to other repositories |
| [fan-forge-backend#2](https://github.com/sunset-shift-fleet/fan-forge-backend/pull/2), 494 lines of new tests | Merged | They check the error answers, the filters and how a login token is read. They also record a fault of the project: with "HTTPS only" switched on, every request counts as anonymous. Gitar's two notes are about wording |
| [Novel-Reader#1](https://github.com/sunset-shift-fleet/Novel-Reader/pull/1), 259 lines of new tests | Not merged | The tests are sound, but 54 of 3,183 lines are covered. As with InterSensorService, tests of this size would not reach the 40% |
| [tikvclient#1](https://github.com/sunset-shift-fleet/tikvclient/pull/1), 124 lines of new tests | Not merged | As in jabci, the tests check generated protobuf classes against themselves. The one class people wrote, `TiKV.java`, has no test |
| [spring-cloud-config-server-jwt#1](https://github.com/sunset-shift-fleet/spring-cloud-config-server-jwt/pull/1), 301 lines of new tests | Merged | They cover the login filter: a token signed with the wrong key, without a user, without rights or unreadable is turned away, and a failed token clears an earlier login |
| [fan-forge-backend#3](https://github.com/sunset-shift-fleet/fan-forge-backend/pull/3), 290 lines of new tests | Merged | They check that a transaction left open is rolled back, how a token becomes a user, and the limits of the survey answers. Coverage before this one: 0%, 16%, 32% |
| [simple-json-rpc#1](https://github.com/sunset-shift-fleet/simple-json-rpc/pull/1), the Java 17 patch | Approved | Java 17, a newer compiler plugin and one `instanceof` check written the Java 17 way, with the same meaning. All 143 tests of the client and the server pass on Java 17 |
| [jdbcTemplatePlus#1](https://github.com/sunset-shift-fleet/jdbcTemplatePlus/pull/1), the Java 17 patch | Refused by the crew after 5 of 5 attempts | Gitar was right twice: the patch pinned a database driver with four known security holes, and took the driver away from the running application. SonarQube's "0% coverage" was a gap in our scan: the tests sit in another module than the code |
| [cryptid-java#1](https://github.com/sunset-shift-fleet/cryptid-java/pull/1), encryption library to Java 17 | Approved | 287 tests pass on Java 17. A text encrypted by the old build on Java 8 was decrypted by the new build on Java 17, and the other way round. Gitar's two findings were fixed before the request |
| [armor#1](https://github.com/sunset-shift-fleet/armor/pull/1), columnar storage library to Java 17 | Approved | 49 tests pass on Java 17. The folder `armor-tools` is not part of the project's own build, so it was not migrated |
| [mesos-rxjava#1](https://github.com/sunset-shift-fleet/mesos-rxjava/pull/1), six modules of a Mesos client to Java 17 | Approved | 90 tests pass on Java 17. One test is skipped, as its authors marked it before. All six modules are compiled for 17 |
| [TLVCodec#1](https://github.com/sunset-shift-fleet/TLVCodec/pull/1), message codec with a Spring starter to Java 17 | Refused | Every gate had passed. A small application that uses the starter does not start on Java 17: "Unsupported class file major version 61", because Spring 5.2.3 cannot read the new classes. The original starts on Java 8. The behaviour check had made 0 calls, because the patch belongs to the parent project, which has no classes |
| [traveler#1](https://github.com/sunset-shift-fleet/traveler/pull/1), 79 lines of new tests for `company` | Merged | They start the web part of the application and check that a visitor may read and post without logging in. Gitar suggested to test for the exact answer 200; left as it is |
| [armor#2](https://github.com/sunset-shift-fleet/armor/pull/2), new tests for `armor-base` | Not merged | The module had moved to Java 17 with its parent a few minutes before. The crew took it for a Java 8 module because the compiler plugin ignores the release setting on Java 8. More tests would only start a second migration |
| [spring-boot-hashids#1](https://github.com/sunset-shift-fleet/spring-boot-hashids/pull/1), Spring Boot 2.1.1 to 2.5.5 | Approved | The first patch gave the annotation library the wrong scope, so the packaged application would have lost its start-up method. Gitar found it and Tirion fixed it. The migrated application was started on Java 17 and the original on Java 8, and 14 requests got the same answers from both |
| [iyzico-kafka-demo#1](https://github.com/sunset-shift-fleet/iyzico-kafka-demo/pull/1), Spring Boot 2.1 to 2.5.5 with Kafka | Approved | The first patch kept Spring Kafka 2.2 under the new Spring Boot; Gitar found it and Tirion fixed it. The project has one test, so both services were run against a real Kafka broker, migrated on Java 17 and original on Java 8: three payments accepted, written and consumed, an invalid one refused with 400. One difference: the new Spring Boot leaves the list of field errors out of that 400 answer |
| [logsight#1](https://github.com/sunset-shift-fleet/logsight/pull/1), Spring Boot 2.2.5 to 2.5.5 | Approved | Version changes only, with the MySQL driver kept where it was. The project has one test, so the application was run for real, original on Java 8 and migrated on Java 17, each with its own database. Of 27 calls 22 gave equal answers; the other 5 are errors with the same status and a shorter error page |
| [as2-peppol#1](https://github.com/sunset-shift-fleet/as2-peppol/pull/1), an AS2 server for e-invoices | Refused | Every gate had passed. Started for real, the server answers messages on Java 8 and fails on Java 17 as soon as its keystore has the modern AES format: BouncyCastle 1.67 cannot open it there. The project's own `Dockerfile` makes its keystore with the image's OpenSSL. BouncyCastle 1.70 fixes it. With an old keystore the server and its documents were the same on both versions |
| [ReflecT#1](https://github.com/sunset-shift-fleet/ReflecT/pull/1), a library that saves and loads configuration files | Approved | The first patch restyled 23 files and SonarQube refused it with 42.1% coverage of new code. Tirion then cut it down to the two files Java 17 needs, and the gate passed. A configuration with all common field types, saved and loaded with the original on Java 8 and the migrated library on Java 17, gave the same files byte for byte |
| [ReflecT#2](https://github.com/sunset-shift-fleet/ReflecT/pull/2), 1,357 lines of new tests | Merged | Tests only; how each converter reads and writes a value, and what it says about one it cannot read. They note a present quirk instead of hiding it: `true` is turned away as a log level although a comment says it means all. 73 tests pass on Java 17; the scan and Gitar passed with no finding |
| [sqlMask#1](https://github.com/sunset-shift-fleet/sqlMask/pull/1), migration | Refused | Every check had passed: SonarQube at the fifth attempt, after Tirion took eight files of optional edits back, Gitar, and all 44 tests. Started with plain Maven the original answers and the patch does not come up: the recipe added `jakarta.annotation-api` with scope `provided`, which leaves it out at run time. With the library in place, 53 of 53 working queries give the same result on 8 and 17, so one word in one file is missing |
| [boku-http-auth#1](https://github.com/sunset-shift-fleet/boku-http-auth/pull/1), migration | Approved | SonarQube refused the first patch at 23.1% coverage of new code; Tirion took the optional edits back and kept five build files. It signs HTTP messages, so both versions were run against each other with its own tools: all 11 test vectors verify, a message signed on Java 8 verifies on 17 and the other way round, changed messages and a wrong key are refused, and the XML client gets the same answer from both servers |
| [carbon-crypto-service#1](https://github.com/sunset-shift-fleet/carbon-crypto-service/pull/1), migration | Refused | SonarQube, Gitar and all 3 tests had passed. The project builds OSGi bundles for WSO2 Carbon, and the newer `maven-bundle-plugin` the patch needs writes a requirement for component runtime 1.3 into them. Carbon 4.9 and 4.10 offer 1.2. Started in Carbon's own versions of Equinox, the original bundles load and encrypt on Java 8 and 17, and the migrated ones do not load |
| [BootNettyRpc#1](https://github.com/sunset-shift-fleet/BootNettyRpc/pull/1), migration | Refused | SonarQube and Gitar had passed, and the project has no tests. Its example server starts with `java -jar` on Java 8 and crashes on 17, because Spring 4.3 needs `java.base/java.lang` opened and the patch opened it for tests only. With `Add-Opens` in the manifest, tried by hand, a client and a server on 17 give the same answer as the original pair on 8 |
| [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1), migration | Refused | SonarQube, Gitar and all tests had passed. The web application answers on Java 8 and gives 503 on 17: Hibernate 5.2 needs a JAXB library, and Spring 5.0.2 needs `java.base/java.lang` opened. With both in place, tried by hand, two pages come back at the same length as before |
| [jaxxy#1](https://github.com/sunset-shift-fleet/jaxxy/pull/1), migration | Refused | SonarQube and Gitar had passed, after Gitar found an annotation library with a scope that leaves it out for users, and Tirion took that back. All 115 tests pass on 17. The example application starts on Java 8 and stops on 17, because Spring Boot 2.4.0 cannot read the new classes and the patch raised only Boot's build plugin. With two version numbers changed by hand, its five endpoints answer as before |
| [microservice_arch_springcloud#1](https://github.com/sunset-shift-fleet/microservice_arch_springcloud/pull/1), migration | Refused | SonarQube, Gitar and the tests had passed. Five of its services were started together. With the patch no service that takes its settings from the configuration server starts, because Spring Cloud 2020.0 no longer reads `bootstrap.yml`; with that turned on, the gateway answers 500 where the original answers 200. A variant that keeps the project's Spring Cloud line and raises only Spring Framework to 5.3.39 and the packaging plugin runs on 17, and the gateway answers as before |
| [ciftools-java#1](https://github.com/sunset-shift-fleet/ciftools-java/pull/1) and [#2](https://github.com/sunset-shift-fleet/ciftools-java/pull/2), 425 lines of new tests | Merged | Tests only. They read a protein file in text and binary form, build one with the generated classes, and record without hiding it that some typed columns of an empty category throw. The scan and Gitar passed on both |
| [digg#1](https://github.com/sunset-shift-fleet/digg/pull/1), migration | Approved | Two settings in `pom.xml` and equivalent rewrites in 18 source files. The same 465 tests pass on 8 and 17. Its values are serialisable, so six classes were written by the original on 8 and read by the new version on 17, and the other way round: all equal |
| [poli#1](https://github.com/sunset-shift-fleet/poli/pull/1), tests | Merged | 5 test files, 266 lines, no change to production code. They fix the defaults, access rules and models as they are today, one of them a null-name crash that Gitar suggested naming more clearly |
| [fluentxml4j#1](https://github.com/sunset-shift-fleet/fluentxml4j/pull/1), migration | Approved | SonarQube refused the first patch at 50% coverage of new code; Tirion took the optional rewrites back and two `pom.xml` files were left. 157 tests pass on 8 and 17, and a small program that parses, queries, transforms and writes XML prints the same on both |
| [ph-css#1](https://github.com/sunset-shift-fleet/ph-css/pull/1), migration | Approved | A CSS parser. The patch rewrites two visitor classes, so all 524 sample stylesheets of the project were read, written and visited by the original on 8 and the new version on 17: 500 read, 24 refused, 198,517 visitor calls, all the same. 189 tests pass on both |
| [poli#2](https://github.com/sunset-shift-fleet/poli/pull/2), tests | Merged | 2 test files, 203 lines, no change to production code. They run users, passwords, session keys, groups and saved queries against the application's own SQLite database |
| [poli#3](https://github.com/sunset-shift-fleet/poli/pull/3), tests | Merged | 2 test files, 410 lines, no change to production code. They fix how the query engine binds parameters, limits rows, runs several statements and writes JSON and CSV |
| [npm-proxy-adapter#1](https://github.com/sunset-shift-fleet/npm-proxy-adapter/pull/1), migration | Approved | A proxy for npm registries; six lines. 32 tests pass on 8 and 17. The proxy was started on both in front of a small local registry: `npm install` worked through it, and seven HTTP answers were the same, the 404s included |
| [fror-common#1](https://github.com/sunset-shift-fleet/fror-common/pull/1), tests | Merged | 8 test files, 1,025 lines, no change to production code. Gitar asked for changes because one test records a formatting bug of the original as it is. The assistant answered that this is deliberate, and Gitar approved |
| [poli#4](https://github.com/sunset-shift-fleet/poli/pull/4), tests | Merged | 1 test file, 200 lines, no change to production code. It covers reports, shared links and data sources, and that a data source's password is stored encrypted |
| [jot#1](https://github.com/sunset-shift-fleet/jot/pull/1), migration | Refused | A Java agent that watches method calls. All 33 tests pass and every gate was green. Attached to a small servlet program, the original on 8 reports the ciphers and results it is asked for; the new version on 17 says "Installed" and reports nothing, with no error: ByteBuddy 1.10.18 cannot read class version 61. With 1.11.22 its output is the same as on 8 |
| [poli#5](https://github.com/sunset-shift-fleet/poli/pull/5), tests | Merged | New tests for the favourites and data source services, 160 lines, no production code. The scan passed and Gitar approved |
| [poli#6](https://github.com/sunset-shift-fleet/poli/pull/6), tests | Merged | New tests for the saved query endpoint, the HTTP client, the report service and the configuration, no production code. The scan passed and Gitar approved |
| [simulator-google-sheets#1](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/1), tests | Merged | Ten new tests, no production code. The scan passed; Gitar approved with one suggestion, that the routing of the mapper chain could be tested further |
| [javasist-demo#1](https://github.com/sunset-shift-fleet/javasist-demo/pull/1), migration | Refused | Every gate was green. The program rewrites the annotations of a loaded class. After that, a failed `CompletableFuture` hung the new version on 17 in 10 of 24 runs; the original on 8 hung in none. Its class transformer answers for every class that loads at that moment, and on 17 the JDK loads one of its own then. With a one-line check of the class, 24 of 24 runs on 17 finish |
| [para#1](https://github.com/sunset-shift-fleet/para/pull/1), migration | Approved | A backend server with 5 modules. The first patch touched 35 files and SonarQube refused it (27.0% of the new code covered); the worker then dropped the style changes and kept 6 build files. The original on 8 and the new version on 17 gave the same answers to 299 requests, one with its JSON fields in another order |
| [enumstatemachine#1](https://github.com/sunset-shift-fleet/enumstatemachine/pull/1), migration | Approved | A new patch in this night, one build file. Every state with every event gives the same result on 8 and on 17, and the application starts on both |
| [simulator-google-sheets#2](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/2), tests | Merged | More tests, among them the gzip filter with packed and plain bodies, no production code. The first round had raised the measured coverage from 14% to 17%, so a second one was useful. The scan passed and Gitar approved |
| [rockpaperscissors#1](https://github.com/sunset-shift-fleet/rockpaperscissors/pull/1), tests | Merged | Tests for the moves, the players and both user interfaces, no production code. Two of them write down behaviour that looks like a bug, and say so. The scan passed and Gitar approved |
| [ph-xpath2#1](https://github.com/sunset-shift-fleet/ph-xpath2/pull/1), migration | Approved | A parser for XPath 2.0. 4,972 expressions, 3,609 accepted and 1,363 refused, give the same result on 8 and on 17. The request came six minutes after the window had closed |
| [es6draft#1](https://github.com/sunset-shift-fleet/es6draft/pull/1), 213 lines of new tests | Left open | The tests are sound, but the scan fails: the old build targets Java 5, which the scan's JDK 17 cannot compile |
| [lumen#1](https://github.com/sunset-shift-fleet/lumen/pull/1), migration | Approved | A small compiler. Its ASM 5 cannot read Java 17 classes: the crew's new library check refused the first patches, and Tirion moved it to ASM 9.7. 450 generated programs and the 6 samples were compiled by the original on Java 8 and the new version on 17: 112 give the same class file, the others end the same way on both |
| [fror-common#2](https://github.com/sunset-shift-fleet/fror-common/pull/2), migration | Refused | The tests, the SonarQube gate and the review all passed, and the library was broken. The patch ran the tests inside Maven in an isolated class loader (`useSystemClassLoader` false, `forkCount` 0) because one test needs a `URLClassLoader`. In a normal program on Java 17 there is none: the same small program lists 11 resources on Java 8 and none on 17, without an error. The crew gets a check for this |
| [simulator-google-sheets#3](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/3), tests | Merged | 1 test file, 101 lines, no change to production code. It covers the mapper chain and the scenarios; its three checks of annotations say little. The scan passed and Gitar approved |
| [poli#7](https://github.com/sunset-shift-fleet/poli/pull/7), tests | Merged | New tests for the component table, no production code. The scan passed and Gitar approved |
| [rockpaperscissors#2](https://github.com/sunset-shift-fleet/rockpaperscissors/pull/2), migration | Approved | One file, the compiler setting and JaCoCo. 12 games of three rounds were played on each version, each with an invalid move first: the same prompts, no wrong winner, a clean end |
| [simulator-google-sheets#4](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/4), tests | Merged | 1 test file, 59 lines, no production code. It checks that the token store holds the configured tokens and no others |
| [spring-security-fundamentals#2](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/2), tests | Merged | 9 test files, 705 lines, no production code. They cover the health check, the batch jobs, accounts, roles, mail and the greeting endpoints. The scan passed and Gitar approved |
| [springmock#1](https://github.com/sunset-shift-fleet/springmock/pull/1), migration | Approved | Spring 5.3.3, Byte Buddy 1.11.22 and `javax.annotation` as a dependency. The patch keeps the test classes at Java 8 and says why. All 202 tests pass; with the test classes built for 17 too, 201 pass, and the one exception proxies a private nested class |
| [TLVCodec#1](https://github.com/sunset-shift-fleet/TLVCodec/pull/1), again | Refused | The new patch still has Spring 5.2.3, which cannot read Java 17 classes. The crew's own check for this had not run on the part `tlv-spring-boot-starter`, and the request did not say so. Both are repaired in [#136](https://github.com/Prashant-thakur77/sunset-shift/pull/136) |
| [lsql#1](https://github.com/sunset-shift-fleet/lsql/pull/1), database library to Java 17 | Refused | Every check had passed. The part `lsql-guice` keeps Guice 3.0. A small program that injects its `LSqlDao` works on Java 8 and fails on Java 17 with `InaccessibleObjectException`; the project's tests never use the injector. With Guice 5.0.1 it works. The crew now asks Guice itself ([#136](https://github.com/Prashant-thakur77/sunset-shift/pull/136)) |
| [dust#1](https://github.com/sunset-shift-fleet/dust/pull/1), template library to Java 17 | Refused | Every check had passed, because the patch opens `java.lang` for the tests. A program that uses dust does not get that option. Without it, 47 of the project's own expression tests fail on Java 17, also with Guice 5.0.1: the expression compiler defines classes through Javassist's old way |
| [process-control#1](https://github.com/sunset-shift-fleet/process-control/pull/1), flow library to Java 17 | Approved | Build files only: compiler plugin 3.16.0 and `release` 17. 243 recorded calls are equal. A flow with eight parallel branches, one with an exception and one with the retry extension give the same result on both versions |
| [mapper#1](https://github.com/sunset-shift-fleet/mapper/pull/1), MyBatis mapper library to Java 17 | Approved | 3 lines of one build file. The project's tests use real H2 and HSQLDB databases. On Java 8 and Java 17 the 923 logged lines of SQL, parameters and row counts are identical |
| [sqlMask#1](https://github.com/sunset-shift-fleet/sqlMask/pull/1), SQL masking service to Java 17 | Approved | Refused in the night because it did not start with plain Maven. The new patch does. 103 queries went to the Java 8 and the Java 17 program: all 53 that work on Java 8 give the same result, and the other 50 are errors in both with the same status |
| [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1), utility library to Java 17 | Refused | Every check had passed. The library brings Spring 5.2.8, which cannot read Java 17 classes. A small Spring program that uses its `@OpLog` annotation starts on Java 8 and fails on Java 17 with "Unsupported class file major version 61". Signature, image and IP functions gave equal results. The check that covers this for parts of a project came with [#136](https://github.com/Prashant-thakur77/sunset-shift/pull/136) |
| [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1), again | Refused | The new patch still has Hibernate 5.2.12 without a JAXB library. With this gap the web application gave 503 on Java 17 in the night. The refusal also names Spring 5.0.2 without `java.base/java.lang` opened; a Tomcat server opens that itself, so it matters only for other servers |
| [fleetman-webapp#2](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/2), again | Approved | Refused in the night because it did not start on Java 17. Today the crew's own checks refused such a patch (`framework_too_old`, `program_does_not_start`), and the next one has Spring Boot 2.3.12 with Spring 5.3.39. It starts on Java 17. Pages, form and live-update endpoint answer with the same status as on Java 8; the page differs only in the simulated truck positions and times |
| [jot#1](https://github.com/sunset-shift-fleet/jot/pull/1), again | Approved | Refused in the night because the agent watched nothing on Java 17. Today the crew's own check refused the old ByteBuddy (`class_reader_too_old`), and the next patch has 1.11.22. Attached to a small servlet program, all 21 report lines are equal on both versions |
| [jaxxy#1](https://github.com/sunset-shift-fleet/jaxxy/pull/1), again | Approved | Refused in the night because its example program stopped on Java 17. Today the crew's own check refused such a patch (`program_does_not_start`), and the next one raises Spring Boot to 2.5.15. The program starts, and its JSON, Smile, YAML and protobuf endpoints return the same bytes as on Java 8. Two differences come with the newer Spring Boot: the default error page has no empty `message` field, and the API description of one protobuf type lists fewer internal fields |
| [javasist-demo#1](https://github.com/sunset-shift-fleet/javasist-demo/pull/1), again | Refused | The class transformer that hung the program in 10 of 24 runs on Java 17 is unchanged. The recorded calls cannot see it, because it depends on timing |
| [poli#8](https://github.com/sunset-shift-fleet/poli/pull/8), migration | Refused | A reporting server. Every check had passed. The old and the new one answered the same 19 requests, except that error answers lost their `message` field, which Spring Boot leaves out from 2.3 on. The project's own pages show that field on every failure and would have said "undefined". With `server.error.include-message=always` all 19 answers are the same |
| [SansOrm#1](https://github.com/sunset-shift-fleet/SansOrm/pull/1), migration | Approved | A database mapping library, one build file. The same program ran through the original on 8 and the new version on 17 against H2: 80 inserts, reads, updates, deletes, a batch and a rolled-back transaction gave the same 118 lines. The OSGi manifest exports and imports the same packages |
| [kafka-connect-jdbc-sink#1](https://github.com/sunset-shift-fleet/kafka-connect-jdbc-sink/pull/1), migration | Approved | A connector that writes Kafka records into a database. The original on 8 and the new version on 17 each wrote 500 records into PostgreSQL 16: the same table, the same rows |
| [spring-security-fundamentals#3](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/3), migration | Refused | The application did not start on 17 with the automatic patch, and the crew's check said so. The next one moves Spring Boot from 1.3 to 2.5. Both versions were asked the same 35 things, and data, logins and roles are the same. The error answers lost their `message` field, and one setting brings it back |
| [TLVCodec#1](https://github.com/sunset-shift-fleet/TLVCodec/pull/1), again | Approved | Refused twice before, because an application that uses its Spring starter did not start on Java 17. This time the crew's own check refused the old Spring (`framework_too_old`), and the next patch has Spring Boot 2.5.5. The application starts. 500 random messages encoded by the original on 8 and the new version on 17 give identical bytes, and all 500 decode to the message they came from |
| [dust#1](https://github.com/sunset-shift-fleet/dust/pull/1), again | Approved | Refused earlier the same day, because expressions failed on Java 17 unless the program opened `java.base/java.lang`. The new patch defines the generated class next to the caller's own class, so nothing has to be opened. All 149 tests pass that way. Of 21 expressions compiled from another package, the 16 that work on 8 give the same results on 17, and 5 on `java.util` and `java.time` objects that failed before now work |
| [traveler#3](https://github.com/sunset-shift-fleet/traveler/pull/3), migration | Approved | Two Spring Cloud services. Both were started, the originals on 8 and the new ones on 17: the first finds the second over HTTPS, spreads its calls, and uses its backup answer when the second is stopped, all as before. The two parts end on different Spring Boot lines, 2.3.12 and 2.2.4, which works and is not tidy |
| [microservice_arch_springcloud#1](https://github.com/sunset-shift-fleet/microservice_arch_springcloud/pull/1), bookstore of seven Spring Cloud services to Java 17 | Refused | Every check had passed, the crew's own start check too: each service, started alone, stopped at once on both versions because the configuration service was missing. Started together, as the README says, six services come up on Java 17 and the payment service does not: Feign 10.12 reaches into `java.lang.invoke`. On Java 8 a customer signs in, orders two books and pays, and the stock falls from 30 to 28. With that one package opened, Java 17 gives the same answers. The refusal names the cure |
| [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1), card game server and client to Java 17 | Refused | Gitar had sent the first patch back because of Spring Boot 2.0.5, and the crew raised it. Both Dockerfiles still build on `maven:3-jdk-8`, which cannot compile for Java 17, and then name `eclipse-temurin:17-slim`, a tag Docker Hub does not have. The refusal names two images that exist |
| [dust#2](https://github.com/sunset-shift-fleet/dust/pull/2), one part of the template library | Approved | One line, Guice 5.0.1 to 5.1.0. All 149 tests pass, and a program that compiles and runs dust expressions prints the same lines as before |
| [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1) again | Refused | The same fault as before: the library still brings Spring 5.2.8, which cannot read its two Spring components once they are compiled for Java 17. The check that should have said so looked only for programs that start a scan, not for libraries that are scanned |
| [qute#1](https://github.com/sunset-shift-fleet/qute/pull/1), template engine with Quarkus extensions to Java 17 | Approved | Build files only. The tests give the same result on both versions, including two example tests that fail on both. Both example applications were started, the originals on 8 and the new ones on 17, and serve the same pages |
| [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1), third time | Refused | The same patch as before, still without a JAXB library. The refusal names the two that are missing. This also showed that the reason a person writes never reached the worker |
| [ph-xpath2#1](https://github.com/sunset-shift-fleet/ph-xpath2/pull/1), asked again after a restart from a new commit | Approved | Built again: the 4,972 expressions give the same result on 8 and on 17 |
| [microservice_arch_springcloud#1](https://github.com/sunset-shift-fleet/microservice_arch_springcloud/pull/1) again | Approved | The payment service now opens the package Feign needs, in its manifest and for `mvn spring-boot:run`. All seven services started together on Java 17: sign in, order two books, pay, and the stock falls from 30 to 28, with the answers of the old version. Dates in the answers now end in `+00:00` where they ended in `+0000` |
| [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1), third time | Refused, sent back to the worker | The Spring fault is gone: the program with `@OpLog` starts on Java 17. Another one was behind it. When the application is packed as a JAR and uses two parts of the library together, its handler for finished operations is called on Java 8 and never on 17, and nothing says so: the library loads every class on the class path, and stops at `xml-apis` 1.4.01, whose packages Java 17 keeps for itself. The refusal names the dependency to exclude |
| [poli#8](https://github.com/sunset-shift-fleet/poli/pull/8), another attempt | Approved | The worker set the option that keeps the error messages without being told again; it is in the crew's guide now. Signing in, a data source, a report and a saved query give the same 19 answers on 8 and on 17. The `Dockerfile` cannot build before or after: its old base image is gone from Docker Hub, and the new one no longer has the package `nodejs-npm` |
| [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1), fourth time | Refused, sent back to the worker | The JAXB libraries are in and Spring is new enough. Visitors, a signed-in customer who orders a pizza, and the administrator see the same pages on both versions, up to the payment, which needs keys nobody has here. The project's own start line, `java -jar` in its `Procfile`, still fails on Java 17, because Hibernate needs one package opened. The refusal gives the line |
| [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1), fifth time | Approved | Two minutes after the refusal the worker came back with that line and nothing else but the Java version of the Travis file. Started with the project's own line on Java 17, the pages come back at the size they have on Java 8 |
| [javasist-demo#1](https://github.com/sunset-shift-fleet/javasist-demo/pull/1), third time | Approved | The class transformer answers only for the class it was asked to change. After a rewrite and a failed `CompletableFuture`, 36 of 36 runs on 17 finish, where 10 of 24 hung before. The application starts on both |
| [spring-security-fundamentals#3](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/3), another attempt | Approved | Asked the same 35 things as the program on Java 8: data, logins, roles and status codes are the same, the `message` field is back, and the monitoring addresses answer behind the same role. `/actuators/dump` has Spring Boot 2's new name, `threaddump` |
| [as2-peppol#1](https://github.com/sunset-shift-fleet/as2-peppol/pull/1), another attempt | Approved | Refused in the night because the server could not open a keystore in the modern format. Gitar then held it for the advisories of BouncyCastle 1.70, and Tirion moved it to 1.82. All 120 combinations of signature and encryption work on Java 17, and 120 messages go through in each direction between the old version on Java 8 and the new one. The server gives the same answers to six requests |
| [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1), fourth time | Approved | With the named dependency excluded, a program that uses the library's `@OpLog` starts on Java 17 and its handler is called as on Java 8. Signature, image and IP functions give equal results |
| [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1), third time | Approved | A new commit brought a fresh review, and Gitar withdrew the downgrade it had blocked for. A game against the robots and a room for players were played with every pairing of old and new server and client. All four deal, bid, play and answer wrong input the same way |
| [get-kanban-simulation#2](https://github.com/sunset-shift-fleet/get-kanban-simulation/pull/2), a board game simulation to Java 17 | Approved | Build files only. 40,000 simulated games on each version end with the same spread of profit, within 25 points of about 16,000. The simulation is random, so single runs differ on either version |
| [get-kanban-simulation#1](https://github.com/sunset-shift-fleet/get-kanban-simulation/pull/1), [kafka-sink-connector#1](https://github.com/sunset-shift-fleet/kafka-sink-connector/pull/1) and [chemicaltagger#2](https://github.com/sunset-shift-fleet/chemicaltagger/pull/2), tests | Merged | Pull requests with new tests only, which the crew asks for before it judges a change. The scan passed and Gitar approved each |
| [kafka-sink-connector#2](https://github.com/sunset-shift-fleet/kafka-sink-connector/pull/2), migration, first time | Refused | The jar is Java 17 bytecode, and the project's own Dockerfile puts it into an image that runs Java 11, so the published sandbox could not load the plugin. The reason named an image that lists the plugin |
| [carbon-crypto-service#1](https://github.com/sunset-shift-fleet/carbon-crypto-service/pull/1), migration, second time | Approved | The bundles start in Carbon's own version of Equinox on Java 17, and each version decrypts what the other encrypted |
| [kafka-sink-connector#2](https://github.com/sunset-shift-fleet/kafka-sink-connector/pull/2), second time | Approved | One line changed, the image the refusal had named. Kafka Connect in that image lists the plugin from the new jar |
