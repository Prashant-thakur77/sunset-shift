# Task 034: pace toward the soft stop, so a paced night can use its whole window

Repository clone: the current working directory, based on main. Do not push.

## Why

`paceAllowance` in `packages/crew/src/night.ts` lets a night commit `capUsd × f + headroomUsd`, where
`f` is the share of the window gone and `headroomUsd` is the per-repository cap. The budget's soft stop
(`SOFT_STOP_RATIO` = 0.8 of the night cap, `packages/core/src/budget.ts`) stops new modules once spent
reaches 80% of the cap, and an idle night then ends with `soft_stop`. With the current formula the
allowance reaches the soft-stop line at `f = 0.8 − headroom / cap`, so a paced night always hits its
soft stop before the window is over: with a $2 cap and a $0.3 repository cap, at 65% of a 7-hour
window (about 4.5 hours). Pacing therefore never spreads the work over the whole window, which was
its purpose.

## Change

Pace toward the soft-stop line instead of the cap:

    target   = capUsd × SOFT_STOP_RATIO          (import the constant from @sunset-shift/core, do not copy 0.8)
    allowed  = headroom + max(0, target − headroom) × f

so the allowance equals the headroom at the window start and the soft-stop line at the window end.
When `headroom >= target`, the allowance is the headroom for the whole night (no ramp), and pacing
holds nothing back below the headroom. Solve `resumeAtMs` from the same formula (the moment the
allowance first exceeds `committedUsd`; the window end when it never does within the window, as now).
Keep `paceAllowance` pure and keep its signature, or add a field if you need one; update every caller.

The hard cap, the soft stop and the 80% ratio stay exactly as they are.

Update the formula wherever it is documented (`docs/operating.md`, and the doc comment above
`paceAllowance`). Update the existing pacing tests' expected numbers to the new formula; do not
weaken an assertion.

## Tests (beside the existing ones in `night.pacing.test.ts` or the `paceAllowance` tests)

1. cap $2, headroom $0.3, a 7-hour window: allowed is $0.30 at the start, $0.95 at the midpoint and
   $1.60 at the end (compare with a tolerance of 1e-9).
2. `resumeAtMs` for committed $0.95 with the same numbers is the window's midpoint.
3. headroom $2 with cap $2 (headroom above the soft line): allowed is $2 at every point, and
   `blocked` is false for committed $1.99.
4. A night test with pacing on: a module that would push committed past the allowance is held, and
   the night does not end with `soft_stop` before the window end while the allowance is still below
   the soft-stop line.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Pace a night toward its soft stop so it can use the whole window"`
