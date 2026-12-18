# Demo video: run of show

At most 3 minutes. Every shot is a screen recording of a real run, a real pull request or a real log.
Nothing is staged and no made-up night is shown: the test fixture
`packages/report/src/test-support/golden/night-shift.log` never appears.

| Time | Shot | What it shows |
| --- | --- | --- |
| 0:00-0:15 | The problem | Java 8 reached end of life in 2022 and still runs in many repositories. Moving a codebase is weeks of dull, risky work nobody wants. |
| 0:15-0:35 | Clock out | `pnpm sunset night` started with a nightly budget, then the Night Control board filling up. |
| 0:35-1:05 | Tirion builds it, SonarQube checks it | A task file handed to `tirion --prompt`, then a pull request of this repository with the SonarQube gate failing on a real issue, the fix, and the gate passing. One Gitar finding and its fix. `docs/tirion-runs.md` scrolled: every Tirion session that built the crew. |
| 1:05-1:35 | The crew at work | The plain night log of the six-hour night: Scout, Codemod, Migrator handing a residue to Tirion, the Gatekeeper waiting for SonarQube and Gitar on a migrated repository's pull request. One refusal that goes back to the Migrator with evidence. |
| 1:35-2:15 | Pull the plug | `scripts/judge-kill.sh --seed 12`: the kill lands during the Gatekeeper's write, the night starts again, and `repeated side effects 0` is read from the remote's own log. Then the control run with reconcile turned off, which does repeat a write. |
| 2:15-2:45 | Morning report | The real report of that night in chat and as HTML: what merged, what was refused and why, what went wrong, what needs a person. |
| 2:45-3:00 | Close | The SonarQube gate passing on main, the repository link, and the line: build it with Tirion, run it on Omega. |

## Before recording

- The six-hour night has run and its `runs/<epoch>/` is committed.
- `scripts/judge-kill.sh --seed 12` is recorded in one take, from a clean clone.
- Numbers on screen come from files in the repository: `runs/`, `results/`, `docs/build-journal.md`
  and `docs/tirion-runs.md`.
