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
