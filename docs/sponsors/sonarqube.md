# SonarQube in Sunset Shift

SonarQube Cloud reads code and measures it: bugs, security problems, duplication and how much of it tests run.
Its quality gate turns those measurements into one answer, pass or fail.
In Sunset Shift that answer decides whether a change written by an agent may be merged.
It guards two places: every pull request that built the crew, and every pull request the crew opens at night.

## How much we used it

| What | Figure | Source |
| --- | --- | --- |
| Merged pull requests of this repository, scanned in CI | 144 | [EVIDENCE.md](../EVIDENCE.md), read from GitHub's check runs |
| Pull requests of this repository the gate failed before they were merged | 15 | [EVIDENCE.md](../EVIDENCE.md) |
| This repository today | Gate passed, 92.3% coverage, 0 bugs, 0 vulnerabilities | [SonarQube Cloud project](https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift), read on 23 December 2026 |
| Fleet repositories with the scan set up | 156 | [`roster.yml`](../../config/roster.yml), [journal](../build-journal.md#rehearsal-22-december-2026-daytime) |
| Migration pull requests the crew opened in the fleet | 89 | [sunset-shift-fleet](https://github.com/sunset-shift-fleet) |
| Attempts refused on the pull request in the last night | 83. SonarQube refused 57 of them, 23 of those alone | [journal](../build-journal.md#fleet-night-22-december-2026-utc) |
| Merged migrations | Gate `OK` in every row, 0 new issues, 0 new security hotspots | [`merged-sonar.csv`](../../results/merged-sonar.csv), one row per pull request |
| Times the Scout connected to the SonarQube MCP server | 892 in the six run folders 2026-12-20 to 2026-12-25 | `sonar_mcp_connected` in `events.jsonl` of each folder in [`runs/`](../../runs/) |

One merged pull request, [#102](https://github.com/Prashant-thakur77/sunset-shift/pull/102), has no passing
gate on its own last commit. Its tests failed in CI, so the scan never ran there. The same commit was scanned
as part of #103.

## How deeply we used it

| Feature | Where in the code | What it does for us |
| --- | --- | --- |
| Quality gate on new code | [`ci.yml`](../../.github/workflows/ci.yml#L49-L58) here, a scan workflow in each fleet fork | The gate judges the lines a change touches, so an old project is not blamed for its past |
| Coverage of new code, 80% | [`guide.md`](../../recipes/java17/guide.md) | The strictest limit for a migration. It pushes Tirion toward the smallest change |
| Security hotspots | the condition `new_security_hotspots_reviewed`, 100%, in the [gate's answer](https://sonarcloud.io/api/qualitygates/project_status?projectKey=Prashant-thakur77_sunset-shift) | A new hotspot nobody has reviewed fails the gate |
| Web API, read by commit | [`sonar.ts`](../../packages/tools/src/github/gates/sonar.ts#L247-L277) | The crew asks which commit was analysed, reads the gate, then asks for the commit again. A result for another commit is no result |
| Issues with rule, file and line | [`sonar.ts`](../../packages/tools/src/github/gates/sonar.ts#L279-L299) | A failed gate comes back to Tirion as a list of things to change |
| The scan job's log | [`sonar.ts`](../../packages/tools/src/github/gates/sonar.ts#L301-L354), [`scan-fault.ts`](../../packages/tools/src/github/gates/scan-fault.ts) | The crew separates a bad patch from a failed download, and starts the scan again for the second |
| MCP server | [`mcp.ts`](../../packages/tools/src/sonar/mcp.ts), [`scout.ts`](../../packages/crew/src/agents/scout.ts#L213-L281) | The Scout reads gate, open issues and coverage of a repository before the night. If the server is away, the Web API gives the gate and the issues |
| Open issues before the change | [`wiring.ts`](../../packages/crew/src/wiring.ts#L275-L306) | The module's known issues are stored with the record of how it behaved on the old version |

### One refusal, step by step

1. The crew pushes a commit and opens the pull request. The scan starts in GitHub Actions.
2. The Gatekeeper waits for the result of exactly that commit
   ([`gatekeeper.ts`](../../packages/crew/src/agents/gatekeeper.ts#L441-L475)).
3. The gate fails. Its conditions, such as `new_coverage 28.5 (LT 80)`, and the open issues become evidence.
4. Triage answers with `reprompt` ([`triage.ts`](../../packages/crew/src/agents/triage.ts#L176-L185)).
5. Tirion gets the evidence as its next task
   ([`pipeline.ts`](../../packages/crew/src/pipeline.ts#L1373-L1406)). The new commit goes back to step 1, up
   to five attempts per module.

A timeout, an error or an answer of `NONE` never counts as a pass. The crew only reads from SonarQube: its
client has no call that changes a gate, closes an issue or marks a hotspot as reviewed. The gate was not
changed or skipped for any night.

## The best things it did for us

### It turned three style rewrites into three small migrations

All of these had passed the build and the frozen tests before the gate refused them, and all three were
merged.

| Pull request | What the gate refused | What Tirion sent after it |
| --- | --- | --- |
| [para#1](https://github.com/sunset-shift-fleet/para/pull/1) | 35 files, 28.5% and then 27.0% of the new code covered | Six build files |
| [ReflecT#1](https://github.com/sunset-shift-fleet/ReflecT/pull/1) | 23 files, 42.1% covered | Two files, four lines in and five out |
| [fluentxml4j#1](https://github.com/sunset-shift-fleet/fluentxml4j/pull/1) | Five rewritten files, 50% covered | Two `pom.xml` files |

The reviewer of such a change reads a few lines of build file. That is what the coverage rule bought us. It
also showed us that our own recipe was too eager, and the optional steps are now left out of it.

### It kept asking until a path was really safe

In [#60](https://github.com/Prashant-thakur77/sunset-shift/pull/60) a file path came from a command-line
argument (rule S8707). The security rating was C. Checking the text of the path was not enough, and it took
four rounds until the path was rebuilt from a trusted folder and a parsed date. Nothing was suppressed.

### It noticed when a cleanup removed a guard from view

In [#105](https://github.com/Prashant-thakur77/sunset-shift/pull/105) a check of that same argument had moved
into shared code. SonarQube could no longer follow it and refused the pull request with four S8707 findings.
The command now checks the argument itself again.

### It found slow patterns that could be used against us

Rule S8786 pointed at two regular expressions that read text from outside the crew. One needed 1,656 ms for
40,000 spaces. Both were replaced in [#143](https://github.com/Prashant-thakur77/sunset-shift/pull/143), and a
hostile text of 200,000 characters is now a test for each.

### It caught a bug on the first day

On [#1](https://github.com/Prashant-thakur77/sunset-shift/pull/1) the gate failed on a sort without a compare
function (S2871). It was fixed with a test for the order.

### It stopped copied code in the part that writes to GitHub

On [#59](https://github.com/Prashant-thakur77/sunset-shift/pull/59) 3.2% of the new lines were duplicates, and
the limit is 3%. Two functions repeated the same commit step. They now share one, and the figure went to 0.0%.

## What would break without it

In the last night, 23 attempts were refused by SonarQube and by nothing else on the pull request. They had
already passed the build, the frozen tests and the crew's own checks. Without the gate they would have gone on
toward a merge. Some refusals that night came from our own scan setup, which reported 0% for projects that
drop the coverage tool. Others, as in the table above, were rewrites that no test runs.

The agent would also have no outside measure. Tirion wrote the change and the crew wrote the behaviour checks.
SonarQube is a judge that neither of them can edit.

The gate has limits, and we met them. It passed eleven migrations that failed when they were started for real
on Java 17 ([what every check missed](../build-journal.md#what-every-check-missed)), because starting a
program is not what it measures. The crew does that itself since
[#135](https://github.com/Prashant-thakur77/sunset-shift/pull/135). The gate also looks at ratings and not at
the number of issues, so four small ones reached main before #143 removed them. With fewer than 20 new lines
SonarQube Cloud does not apply the coverage limit, so a few rows of `merged-sonar.csv` show less than 80%.

## What we would like to see next

These come from [our notes for the tool teams](../tool-notes.md#sonarqube-cloud).

- A gate message that says "no coverage report was found". A project whose scan is not told where the report
  is shows 0.0%, exactly like one with no tests. `Just-Evaluator` has 164 tests and was refused at 0%, and we
  had to add JaCoCo to the scan of 121 repositories.
- A result for a scan that dies before it reaches SonarQube. The gate has nothing to say then, and a client
  that waits for it runs into its time limit. We waited 20 minutes for a scan that had failed in its third
  minute.
- One line about which plan or setting a missing MCP tool belongs to. The server offered us 18 tools, and the
  ones for architecture, guidelines and call flow were absent without a reason.

## Why a team keeps using it with Sunset Shift

The gate is one of the crew's required checks ([`gates.json`](../../config/gates.json)). Every migrated module
opens a pull request, and every pull request has to pass. Setting up a repository for the crew means setting
up its SonarQube project and its coverage report.

Those stay when the migration is done. The next pull request by a person goes through the same gate, on a
project that now reports its coverage. The more changes agents write, the more a team needs a check that reads
each one the same way at 4 a.m. as at noon.
