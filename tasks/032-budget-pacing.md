# Task 032: pace a night's budget across its window, and add the second fleet batch

Repository clone: the current working directory, based on main. Do not push.

## Why

A night spends as fast as modules finish. With a long queue it reaches the soft stop (80% of the
nightly cap) in the first hours and then sits idle, and the morning report says the crew stopped at
02:00 although the window runs to 05:00. A team that leaves the crew running wants the cap spread
over the window: work keeps arriving at a steady rate, the SonarQube and GitHub load is even, and a
module that turns up late in the night still finds money.

## 1. Budget pacing

Add a field `paceBudget` (boolean, default `false` when absent) to the nightly config schema in
`packages/core/src/config.ts`, and set it to `true` in `config/nightly.json`. Document it wherever the
other `nightly.json` fields are documented (`docs/operating.md` at least).

When `paceBudget` is true, the night controller in `packages/crew/src/night.ts` starts a new module
only while

    spent + reserved < nightCap × f + headroom

where `f = clamp((now − windowStart) / (windowEnd − windowStart), 0, 1)` for the epoch's night window
(the same `nightStart` / `nightEnd` the night already uses; with `--compressed`, `windowStart` is the
moment the night started), and `headroom` is the per-repository cap (so the first module can always
start). The 80% soft stop and the hard cap stay exactly as they are and still win.

While paced, the controller does not end the night: it keeps polling (the existing `pollMs` loop),
and modules already running are unaffected. It emits a `budget_paced` CrewEvent once each time pacing
begins to hold work back (data: `spentUsd`, `allowedUsd`, `resumeAt` as the ISO time at which the
allowance covers the next module's reservation, computed from the formula), and a `budget_unpaced`
event when it starts work again. Each gets one plain line in `packages/core/src/plain-log.ts`, for
example:

    01:40  controller     pacing: $1.02 spent, $0.98 allowed by now; next module at 02:05

A night whose queue is empty still ends with `no_work`, and the window end still ends it with
`window_end`. Pacing needs no stored state: it is computed from the ledger and the clock, so a
restart after a kill paces the same way. The morning report (`report.txt` and the HTML report) says
in one line how long the night was held by pacing, if at all.

Tests with a fake clock and a fake budget: work starts below the allowance and is held above it; the
event pair is emitted once per hold, not per poll; a held night still ends at the window end; the
soft stop still wins; `paceBudget` false or absent behaves exactly as today; a restart mid-hold
holds again without a second `budget_paced` for the same hold if one was already journaled in the
run's events (or document why a second one is correct).

## 2. Second fleet batch

Append the entries in `.sunset/fleet-2-roster.yml` (in this clone, not tracked) to `config/roster.yml`, after the
existing fleet entries, keeping the file's format and comments. They are 81 forks (or fewer, if the
setup skipped some) of repositories drawn by `eval/sample.py` with seeds 2, 3 and 4, minus those
already in the roster. Add one comment line above them saying that. Do not change existing entries.
Make sure the config loader and every test that reads `config/roster.yml` still pass.

## Rules

Strict TypeScript, no `any`, ES modules, tests beside the code, at least 80% line coverage on new
code. Every external write still goes through `effect()`. No network calls in tests. Check every API
you have not used before in the installed `.d.ts` files. Record any difference from this brief in
`docs/deviations.md`.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then make two commits: first `git commit -m "Pace a night's budget across its window"`
with the pacing change, then `git commit -m "Add the second fleet batch to the roster"` with the
roster change.
