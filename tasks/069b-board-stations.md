# Task 069b: the board shows how far each module got

Read AGENTS.md and `tasks/069-night-control-board.md` first; its work is uncommitted in this clone and stays. I opened the page on the real night of 21 December. It is readable, but the tracks are empty lines with every lamp at the left, so the board does not say where the work stopped. Make each lamp stand at the station its module reached.

## Stations

Add `station` to a module's entry in `packages/dashboard/src/night.ts`, computed from its events only. In order, with the events that prove a module arrived:

0. `Yard`: known, but no `module_started`
1. `Tests`: `module_started` or `characterize_started`
2. `Recipe`: `codemod_started`
3. `Tirion`: `tirion.received` or `attempt_started`
4. `Pull request`: `gatekeeper.pull_request`
5. `SonarQube`: a `gatekeeper.sonar.*` event (waiting, passed, failed)
6. `Gitar`: `gatekeeper.sonar.passed` and any `gatekeeper.gitar.*` event
7. `Challenger`: `gatekeeper.gitar.passed` and `gatekeeper.sonar.passed`, or `gatekeeper.check.challenger`
8. `Main`: `module_merged`

A module stands at the furthest station it reached since its last `module_started`. A module whose recipe was enough skips Tirion; it then shows no Tirion stop. A module carried over from an earlier night whose pull request is already open (its first events are the Gatekeeper's) goes straight to where it stands. Check the real kinds in `runs/2026-12-20/events.jsonl` and in `packages/crew/src` and `packages/core/src/plain-log.ts`; do not invent one.

## The board

- A header line above the tracks names the stations once, evenly spaced, and stays visible while the board scrolls (`position: sticky`). Each track has a small tick at every station. The last station, `Main`, is a thicker rail.
- A lamp stands on its station. The part of the track the module travelled is drawn brighter than the rest. Several modules of one repository at the same station stand side by side around it; when they would touch the next station, show one lamp with the count for each lane at that station (`8`), as a button that opens a list of those modules in the detail panel.
- Lines are ordered by lane as now, and inside a lane by the furthest station first, then by name. The line that got furthest is what a reader wants to see.
- On a phone the station names do not fit: the track keeps its ticks, and the text under the track starts with the station: `SonarQube · Gitar asked for changes`.
- The text at the right may take two lines and is never cut with an ellipsis at 1440 px. The repository name column is wide enough for 26 characters at 1440 px.
- The lamp's accessible name says it: `<module>, parked at SonarQube, <cause>`.

## Words

- `gitar_blocking`, `sonar_blocking` and every other bare code must become a sentence (`Gitar asked for changes`). Look at which codes the crew writes (`packages/crew/src`), and map them in `packages/report/src/facts-needs.ts` if they are missing there, so the morning report gains it too. `the codemod changed 85 test file(s); wit…` and `codemod step upgrade-to-java17 failed: …` need a heading as well. No line of the board shows a code or a cut sentence.
- **Needs you** is empty although three things waited for a person at the end of that night: `awaiting merge of test pull request 1` (two repositories) and an approval. Show, under the approvals, the pull requests a person has to merge themselves, each with its link. When a module is parked for an approval that is no longer pending in the store, its text is `Approved, merges on the next run` or `Refused by a person`, from the approval's own state, not `Waiting for your approval`.
- **Live log:** every line starts with `controller sunset-shift-fleet/cryptid-java cryptid:cryptid-…` and is cut before it says anything. Drop the owner from repository names, set the time and the agent in quiet text, and let a line wrap to two lines. Keep the row height fixed if the windowed list needs it (two-line rows).
- The counts row: `Parked` and `Not started` overlap in meaning. Put the total first: `150 modules`.

## Tests

Station of a module for each case above, with events copied from the real night (recipe only, stopped in Tirion, SonarQube failed, Gitar failed, refused by the Challenger, merged, carried over, restarted after a crash); the order of the lines; the grouping of lamps; every code has a sentence; a pull request awaiting a person is listed; the short log line.

Run `pnpm lint`, `pnpm typecheck`, `pnpm exec vitest run packages/dashboard packages/report`. Do not commit.
