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
