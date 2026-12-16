# Research notes

Checked on 17 December 2026 against Omega 1.4.2, Tirion 0.5.0.983 and the official docs.

## Omega recipes, run against the published npm packages

| Recipe | Result | What it gives the crew |
| --- | --- | --- |
| 09 budget-capped agent | passes | The call that does not fit the remaining budget is refused before it is sent |
| 13 approval inbox | passes | Approval from another process. Both processes need the same `OMEGA_STORE_KEY` or Omega home, because the store is encrypted |
| 39 crash-safe workflow | passes | SIGKILL mid-step, resume from the last checkpoint. The in-flight step runs again, and the run prints `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` because the recipe sets no journal |
| 40 job queue | passes | Three workers drain six runs once each. A stale run needs `--recover-stale-after-ms` |
| 41 nightly agent | passes | One epoch per night. The host has to move `lastRunAt` forward itself |
| 42 payment saga | passes | `runOmegaDurableTaskEpoch`, `planOmegaDurableTaskRecovery`, `compensateOmegaDurableTaskEpoch`. Two carrier requests share one idempotency key, so the remote must deduplicate |
| 44 governed process | passes | Budget kill, reuse of a finished draft after a crash |
| 52 CLI workers | passes | `SubagentSupervisor`, replay comparison, and recovery that redelivers once |
| 53 worker admission | passes | Seven gates, then review, merge, rest and release gate. The gate exits 1 before the rest cycle and 0 after it |
| 59 proof receipts | passes | Self-graded evidence is rejected with `self_authored_grader`. Dropping the newest ledger entry is not detected, so the latest hash is also stored elsewhere |

## Tirion

- Headless: `tirion --prompt @task.md --format result-json --prompt-permission-mode fail-on-ask --timeout <s>`. The JSON has `final_text`, `outcome`, `session_id` and `usage`.
- Exit codes: 0 completed, 1 failed, 2 malformed command, 3 unknown name, 75 provider lost and safe to rerun, 130 cancelled, 143 timeout.
- Text on standard input is added to the prompt, which matches how Omega hands a task to a worker.
- `fail-on-ask` fails the run on any request that would ask. Commands a task needs must be allowed by saved rules.
- A `PreToolUse` hook in `.tirion/hooks.json` blocks a call by exiting 2. A hook fails open unless it sets `"onFailure": "block"`, and a workspace hook runs only after a person trusts it.
- `tirion vortex status` exits 1 until Vortex is ready.

## Gitar

- Reads `.gitar/review/` and `.gitar/instructions/` recursively, and one rule per file in `.gitar/rules/`. Rule frontmatter: `title`, `description`, `when`, `actions`, optional `integrations`.
- Blocking merges by finding severity is an organization setting, not a file.
- It can retry flaky CI jobs on its own. Auto-apply is a separate switch and stays off.

## MigrationBench

- Dataset `AmazonScience/migration-bench-java-selected`, split `test`, 300 rows: `repo`, `base_commit`, `num_java_files`, `num_loc`, `num_pom_xml`, `num_src_test_java_files`, `num_test_cases`, `license`.
- Scored by `run_eval.py --predictions_filename <file> --use_docker`. Paths must be absolute.
- A repository passes when it builds, its tests pass, classes have major version 61, test methods are unchanged and the test count has not dropped.

## Machine

- `/tmp` is a small in-memory disk with a quota. Builds, worktrees and Omega temp files need `TMPDIR` on the main disk.
