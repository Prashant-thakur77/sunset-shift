# Task 049: let a night plan every module the fleet has

Repository clone: the current working directory, based on main. Do not push.

On the 20 December night the dispatcher scored 109 repositories holding 538 modules, but
`maxModulesPerNight` in `config/nightly.json` is 120, so the night planned 120 modules, carried the
other 417 over, and ended with `no_work` at 00:14 UTC, five hours before the window closed at 05:00.
The window, the budget caps and `paceBudget` already bound a night's time and spend; the module cap
should not end it early.

1. In `config/nightly.json`, set `maxModulesPerNight` to 600.
2. `docs/operating.md` says the window has "at most 20 modules a night". Change that sentence to say
   the limit is `maxModulesPerNight` (600 in `config/nightly.json`) and that a night also ends at the
   window's end or at its budget cap, whichever comes first; modules not reached carry over.
3. Update any test or fixture that reads the real `config/nightly.json` and expects 120. Change
   nothing else: no code change.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Let a night plan every module the fleet has"`
