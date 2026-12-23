# Demo video: run of show

At most 3 minutes. Every shot is a screen recording of a real run, a real pull request or a real log.
Nothing is staged and no made-up night is shown: the test fixture
`packages/report/src/test-support/golden/night-shift.log` never appears.

| Order | Scene | What it shows |
| --- | --- | --- |
| 1 | Six in the evening | A railway signal box at sunset (drawn): the team logs off and their Java 8 code keeps running. The upgrade waits another quarter. |
| 2 | Why it still runs | Two cited figures: the share of Java services in production still on Java 8 or 11 (Datadog, State of Java, 2026), and March 2022, when Java 8 left Oracle's Premier Support (Extended Support runs to December 2030). |
| 3 | What it is | A night crew that moves code off old runtimes while you sleep, one module at a time, merging only what outside checks accept. |
| 4 | Built by Tirion | A recorded Tirion run on a real task file (task 060, pull request #78), then a pull request of this repository where the SonarQube gate refuses duplicated code, the finding goes back to Tirion, and the fix passes. The counts from `docs/EVIDENCE.md`. |
| 5 | The night crew on Omega | One durable Omega run per module, with a journal of every step, and the Night Control board. |
| 6 | One module, followed | A real module from the 20 December night (`runs/2026-12-20/events.jsonl`): the Challenger refuses the patch (build failed, tests missing), Tirion tries again, and the module is parked, not merged. |
| 7 | A pull request in the fleet | A pull request the crew opened, with the SonarQube scan and Gitar's approval. Then `liquibase-linter#1`: the outside checks turned away its first eight pushes, each finding went back to Tirion, and the ninth passed and merged. |
| 8 | Under the hood | Omega's layers, cued as the narration names them. |
| 9 | Pull the plug | `scripts/judge-kill.sh --seed 4`: the kill, the restart from the journal, `repeated side effects 0`; then the control run with reconcile off, which does repeat a write. |
| 10 | Three ways on MigrationBench | The held-out results for the codemod alone, Tirion alone and the full crew, from `results/`. |
| 11 | The night | The 22 December night: 7 h 07 min unattended, 23 repositories merged, from `pnpm night:stats`. Then a migration that passed every check, crashed when it was started, and was refused. |
| 12 | The morning report | The report of that night: what merged, what was refused and why, what needs a person. |
| 13 | Close | What makes it different, then the repository and SonarQube links. |

## Before recording

- The six-hour night has run and its `runs/<epoch>/` is committed.
- `scripts/judge-kill.sh --seed 4` is recorded in one take, from a clean clone. The seed picks where the
  kill lands and the checks are the same for every seed. `README.md` and `JUDGES.md` use `--seed 12`,
  which lands in the worst place: after the remote accepted a write, before the crew recorded it.
- Numbers on screen come from files in the repository: `runs/`, `results/`, `docs/build-journal.md`
  and `docs/tirion-runs.md`.
