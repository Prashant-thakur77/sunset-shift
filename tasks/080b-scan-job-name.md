# Task 080b: the scan job's name

The work of task 080 is in this working tree, uncommitted. One gap was left: `SCAN_JOB_NAMES` in `packages/crew/src/wiring.ts` is empty, so the SonarQube gate never looks at the scan job.

The job is named `scan`. It is the job of the workflow a person installs in each target repository when it is added to the fleet; its check run on a pull request is named `scan` (seen on sunset-shift-fleet/spring-boot-helloWorld#1, conclusion `success`).

- Set `SCAN_JOB_NAMES` to `["scan"]` and correct its comment: the workflow is installed by a person when a repository joins the fleet, because the crew's token may not write workflow files.
- Two check runs named `scan` can exist for one commit (a push run and a pull request run, or a re-run). The gate must use the newest one by start time and must not end as failed while a newer one is queued or running. Check that the code does this and add a test if it does not have one.
- Make sure a test covers the wiring with the real name: a failed `scan` job on the head commit ends the wait with `scan_failed`.

Run `pnpm typecheck`, `pnpm lint` and `pnpm exec vitest run --maxWorkers=4 packages/crew/src/wiring packages/tools/src/github`. Do not commit. Do not edit docs.
