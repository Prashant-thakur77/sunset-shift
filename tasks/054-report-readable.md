# Task 054: Make the morning report easier to read

The posted 20 December report (rendered again from `runs/2026-12-20/report.saved.json` with
`pnpm sunset report --epoch 2026-12-20 --runs-dir runs`) shows these problems. Fix each in
`packages/report/src/` (facts, `facts-needs.ts`, `facts-extra.ts`, `render.ts`) so every output
(Markdown, HTML, text, chat) changes the same way. Keep `report.saved.json` readable: a stored night
saved before this change must still render, and every number in the report still comes from the facts.

1. **"Needs you" grouped by cause.** It listed 40 separate bullets. Group the items by the code that
   starts their reason (`capture_failed`, `same_patch`, `test_keeper_failed`, `manifest_tampered`,
   `attempt_limit`, `error`, ...). Items waiting for an approval come first, in their own group named
   "Waiting for your approval", each keeping its links. Each group has a heading line with its count
   (for example `Old code does not build or test on the old JDK (11)`) and one plain sentence on what
   it means and what a person can do. Write those sentences for the codes above; an unknown code uses
   the code itself as its heading and no sentence. Under the heading, one short line per item: the
   repository's short name and module artifact, `blocks N` when it blocks modules, and how long it
   waited. The group's shared action is said once, not repeated on every line.
2. **Short reasons.** An item's reason is cut before `; end of Maven output` (and the raw Maven text
   after it). Then cut at 160 characters at a word boundary with `…`. The full reason stays in the
   facts and in `pnpm sunset status`.
3. **GitHub API paths are not local paths.** `error: GitHub POST /repos/<owner>/<repo>/pulls answered
   HTTP 422` was shown as `GitHub POST <local path> answered HTTP 422`. A path that starts with
   `/repos/`, `/orgs/`, `/users/` or `/user/` right after `GitHub <METHOD> ` is a GitHub API path and is
   kept. Every other rule of `localPathSpan` stays as it is; add tests that a home-folder path is
   still hidden.
4. **Summary line.** `Nothing merged on 2026-12-20: 0 modules refused (1 attempt refused by the
   Challenger, then parked), 112 parked, 8 skipped.` names a zero. Name only the states that are not
   zero, then the Challenger clause, for example
   `Nothing merged on 2026-12-20: 112 parked, 8 skipped; the Challenger refused 1 attempt, then the
   module parked.` Keep the model-written summary check (`factNumbers` / same numbers) working.
5. **The greeting's window.** `While you slept (17:50 to 00:14 UTC)` began at the first event, which
   was the scout run hours before the night. Start it at the night's start event (the event behind the
   `night <epoch> started: ...` line of `night-shift.log`) when there is one; otherwise keep the first
   event, as now.
6. **The night in five lines.** The 20 December pick showed a restart at 20:40, before the night
   started, and left out the `night 2026-12-20 started` line. Rank the `night ... started` line with
   `night ended` first, and count a `process stopped` / `picked up again` line only when it falls
   after the night started.

Add tests for each point next to the code. Update the report section of `docs/ARCHITECTURE.md` or
`docs/operating.md` where it describes "Needs you", in one or two sentences.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Group the morning report's needs by cause and shorten its reasons"`
