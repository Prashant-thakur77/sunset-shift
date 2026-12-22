# Task 069: Night Control that a person can read at a glance

Night Control (`packages/dashboard`) is public at an https address and is the first screen a team opens during a
night. With a real fleet it does not work. For `runs/2026-12-21` (109 repositories, 530 modules) the page is
52,791 px tall at 1440 px wide; each repository is a heading with one narrow tile in which a long error wraps at
12 characters; the reason texts show the machine's home folder path; the budget says "$32.51 of $20.00"
because the cap comes from the dashboard's own configuration and not from the night; "Time running" counts the
hours of scouting before the window; and the log prints event kinds (`controller controller.heartbeat`).

Rebuild the page and the data it needs. Keep: no framework, no new dependency, no network beyond this server,
the security headers and host and origin checks, the approval route and its token (in memory only), replay mode
with its fixed label, keyed updates that keep focus, `textContent` only. The logic without a DOM stays in
`public/logic.ts` with tests; `public/app.ts` only wires it.

## Data (`src/night.ts`, `src/server.ts`)

1. **No local paths leave the server.** Every string of `/api/night/<epoch>`, `/log` and `/events` goes through the
   rule the morning report uses (`packages/report/src/local-path.ts`; export it). Test it on a reason, an evidence
   text and a log line with an absolute path below a home folder.
2. **The night's own cap.** Take it from the night's events (`capUsd` of `controller.night_ended`, else of the last
   `budget_checked`), and use the configured cap only when the events have none. Give the spend in two parts as the
   report does: reported by Tirion, and estimated (`estimatedUsdOf`).
3. **The shift's hours.** Add `openedAt` (`controller.planned`), `endedAt` (`nightEndMsOf`), `scoutingSince`, and
   the window from the configuration. An event appended after the end never moves the end.
4. **Counts** for each state, plus `waiting` (parked with a pending approval) and `notStarted` (a module that never
   had `module_started` and has no end state, or was parked as `not started: …`).
5. **A plain sentence for each reason:** reuse the grouping of `packages/report/src/facts-needs.ts` (its group
   heading or cause) as `cause`; keep the redacted full reason as `reason`.
6. `/log` and `/events` add `plain`: the line of `packages/core/src/plain-log.ts` for that event, or null for a
   quiet kind.

## Page

One screen first. At 1440×900 the header, the counts, the first ten repositories, what needs a person and the live
log are visible without scrolling, and the whole page for the 21 December night is under 4,000 px. At 390 px
wide there is no sideways scroll.

- **Header:** "Night Control", a native `<select>` of the nights (`/api/nights`; choosing one sets `?epoch=`), and one
  sentence: `On shift since 22:01 UTC, 1 h 20 min so far.`, `Off shift: worked 22:01 to 04:46 UTC, 6 h 44 min.` or
  `Reading the repositories since 18:00 UTC. The shift opens at 22:00.` Then spend, `$6.51 of $40.00`, with the
  estimate beside it when there is one, and `0 repeated side effects`. The theme button stays, as a small button.
- **Counts row:** Merged, Refused, Waiting for you, Parked, Skipped, Running, Not started. Each is a toggle button
  with its number, colour and icon that filters the board (`aria-pressed`). A zero is dimmed, not hidden.
- **The board** is a signal box's track diagram. One line for each repository: its short name (without the
  owner) on the left, then a thin horizontal track with one lamp for each module, in dependency order. A lamp is
  a button of at least 24 by 24 px (44 px on a touch screen) with the state's colour and its icon shape, so a state
  never rests on colour alone. A running lamp glows amber. On the right of the line, one short text: the running
  step, or the cause of the repository's worst state, cut to one line. Lines are ordered: running, waiting for
  you, merged, refused, parked, skipped. Repositories where nothing started are one collapsed row
  (`<details>`): `64 repositories not started tonight`, opening to a wrapped list of names.
- **Choosing a lamp** (click, Enter, or arrow keys along the track) opens a detail panel beside the board (below it on
  a phone) with the module's coordinate, its state, the cause in one sentence, attempts, the modules it waits for,
  links to its pull request, SonarQube and Gitar when known, and the full reason in a closed `<details>`. Its
  dependencies and dependents are outlined on the board. Escape closes the panel and gives focus back. Keep the
  chosen module in the address as `&module=` so a link can point at it.
- **Needs you:** the approvals, first in the side column when there are any, each with the pull request as a link, the
  reason, and Approve and Reject. The token field shows only when there is something to approve. With nothing
  waiting, one quiet line.
- **Live log:** the plain lines only, with the time; a "Show every event" checkbox gives the raw kinds. A refusal keeps
  its Evidence button. Follow the end unless the reader scrolled up, then show a "Back to live" button.
- **Durability** as one line of words with numbers (`3 kills, 41 steps read from the journal, 0 run again`), not
  four boxes. With no kills say `No crash this night. 41 …`.
- **Burn-down:** keep it, with the start, the end and midnight labelled on the time axis (UTC) and the number of
  modules left at the end written at the end of the line.

## Look

A night signal box: steady, exact, warm; never "hacker", corporate or cute. Dark by default (this page is read at
night), light through the button. Use these tokens and derive the rest: ground `#101418`, raised `#171d23`, line
`#2c353f`, text `#ece7dc`, quiet text `#a9b0b5`, amber (live) `#f2a541`, green (merged) `#6fcf97`, red (refused)
`#f08a80`, yellow (parked and waiting) `#e6c65c`, grey (skipped, not started) `#8a949d`. Every text and background
pair at 4.5:1 or more in both themes, checked by the existing contrast test. The system font stack stays, with
tabular figures; three sizes of text and two weights. No cards inside cards: sections are separated by a line and
space, not boxes with shadows. A lamp that changes state fades in 200 ms; nothing else moves; reduced motion turns
that off.

## Tests

`logic.ts`: order of the lines, the filter, the header sentence in its three forms, the durability line, axis labels,
the arrow-key order, the address with `module`. Server: the redaction, the night's own cap, the shift's hours, the
counts, `plain`. Page tests in the style of `app.test.ts`: a night with 500 modules draws one line for each started
repository and one collapsed row; opening and closing the panel keeps focus; the token field appears only with an
approval.

Check the result against the real files of `runs/2026-12-20`. Run `pnpm lint`, `pnpm typecheck` and
`pnpm exec vitest run packages/dashboard packages/report`. Update `docs/operating.md` where it describes the page.
