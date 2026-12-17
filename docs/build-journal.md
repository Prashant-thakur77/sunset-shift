# Build journal

One entry for each merged pull request: what the checks found, what was done about it, and what Tirion used. Costs are the amounts Tirion reports. They include runs that failed.

Vortex is not enabled for this SonarQube organization, so there are no Vortex rows. SonarQube runs in CI on every pull request instead.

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
