# 006 Tirion worker

Read `docs/plans/build.md`, `vendor-docs/omega/examples/cookbook/52-supervise-cli-subagents`, and the output of `tirion help headless` and `tirion --help`. Depends on 003 and 005.

## Build, in `packages/tools/src/tirion/`

1. `profile.ts`: `createShellSubagentProfile` for `tirion --prompt @<task file> --format result-json --prompt-permission-mode fail-on-ask --timeout <s> --cd <worktree>`, run in a `LocalSandbox` with `inheritEnv: false`. The worker gets only `HOME`, `PATH`, `TMPDIR`, `JAVA_HOME` and the `TIRION_VORTEX_*` variables. The model key stays in Tirion's own credential store.
2. `result.ts`: parse and validate the JSON result. Take the field names from a real run saved as a fixture, with ids and paths removed. Never guess a field.
3. `worker.ts`: `runTirion(ctx, task): Promise<WorkerOutcome>` through `SubagentSupervisor` and `FileSubagentSessionStore`.

   | Exit | Outcome |
   | --- | --- |
   | 0 with a changed tree | `patched` |
   | 0 with no change, or invalid JSON | `failed`, with the reason as evidence |
   | 1 | `failed`, with the last lines of stderr after redaction |
   | 2, 3 | `misconfigured`; stops the night, since every module would fail the same way |
   | 75 | `retry`, with backoff, at most three times, not counted as an attempt |
   | 130 | `cancelled` |
   | 143 | `too_large`; Triage shrinks the task |

4. Save the session id in the journal as soon as it is known, before the run ends. After a crash, resume with `--resume <session id>` in the same worktree.
5. Run `tirion vortex status` before the first task of a night. Not ready means the night does not start.
6. Settle the reported cost with the budget ledger. If the result carries no cost, settle the full reservation and mark it as an estimate.

## Accepted when

- A fake `tirion` executable drives a test for every row of the table.
- A test prints the worker's environment and finds none of `SONAR_TOKEN`, `GITHUB_TOKEN`, `FI_SECRET_KEY` or `SLACK_SIGNING_SECRET`.
- Killing the worker after it reported its session id leads to a resume with that id, and killing it before leads to a fresh start in a clean worktree.
- `scripts/tirion-smoke.ts` runs one real task in a temporary repository. It is not part of the unit tests.
