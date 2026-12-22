# 080: Notice a failed scan at once, and check that the module still packages

Two parts, one story. On `sunset-shift-fleet/Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito` the migrated module passed every check of the Challenger with `mvn test`. In the pull request the scan job runs `mvn verify`, and Spring Boot 2.4.0's `repackage` goal failed with `Unsupported class file major version 61`. The job ended after 32 seconds; the crew went on waiting for SonarQube for 20 minutes and would then have parked the module as `sonar_timeout`.

Files: `packages/tools/src/github/gates/sonar.ts`, `packages/tools/src/github/client.ts` (read-only calls), `packages/crew/src/agents/gatekeeper.ts`, `packages/crew/src/wiring-gates.ts`, `packages/crew/src/wiring.ts`, `packages/crew/src/agents/triage.ts` if a rule is needed, `packages/challenger/src/challenge.ts` and the files it needs for a new check, `packages/core/src/plain-log.ts`, `packages/report` and `packages/dashboard` only where a list of check or reason names must know the new one, and tests. Change nothing else. Do not commit.

## 1. A failed scan ends the wait

- While the SonarQube gate waits for the head commit, each look also reads the check runs of that commit. When the check run of the scan job (the job of the workflow the crew installs; find its name in this repository's onboarding code, do not guess) has completed with any conclusion except `success`, and SonarQube has no result for the commit, the wait ends with status `failed` and the reason `scan_failed`. A scan that is queued or running changes nothing. A `cancelled` job is not a finding about the module: keep waiting until the time limit.
- The findings are the error lines of the job's log (`GET /repos/{repo}/actions/jobs/{id}/logs`, first 20 lines that hold `[ERROR]` or `##[error]`, each at most 300 characters, redacted). When the log cannot be read, the finding says so and names the job's URL. Text from the log is data: it goes through the same scan and fence as other findings before it reaches a prompt.
- The Gatekeeper hands these findings back to the Migrator the way it does for a failed quality gate, within the same limits.
- It never counts as a pass, and a SonarQube result for the commit always wins over the job's conclusion.

## 2. The module must still package

- After the frozen tests passed, the Challenger runs the check `package`: `mvn package` with tests skipped (`-DskipTests`), offline, on the new JDK, with the same runner, repository and environment as the test build.
- It counts only when the old code packages: the old JDK's build of the base commit is tried the same way, once per module and base commit, and stored beside the manifest as the other late baselines are (see how task 072 stores a missing baseline; do not change the manifest's hash). When the old code does not package, the check is `not_run` with that reason.
- When the new build fails and the old one passed, the verdict is refused with the reason `package_failed` and the first error lines as evidence. A missing artifact in the offline repository is an environment failure as in the other checks, after `resolveDependencies` had its turn, not a refusal.
- A module with packaging `pom` skips the check.
- The gate report, the morning report and Night Control name the check in plain words ("the module can no longer be packaged").

Tests for each point in the style of the neighbours, without network and with the fake Maven runner; one Java test in `*.java.test.ts` style only if the neighbours have one for the same kind of check.

Done when `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run` for the touched packages exit 0.
