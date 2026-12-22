# 093: money an attempt did not use goes to the next one

Every Tirion session of a module gets the same fixed cap, `sessionCapUsd(repoUsd, maxAttempts)` =
`repoUsd / (maxAttempts * 2)`: $0.80 with $8 and five attempts. In the rehearsal of 22 December the
median session cost $0.18, but the second attempt on `sunset-shift-fleet/spring-data-ebean` (48
failing tests) was stopped at $0.54 with "the next step could go past" its $0.80, while $7 of the
repository's budget were unused.

1. The Migrator's cap for an attempt is worked out when the attempt starts, from what is left of the
   repository's budget (the ledger's own status, reservations of other modules included) and of the
   night's: `left / (attemptsLeft + 1)`, never below today's fixed value unless less is left, never
   above `MAX_SESSION_USD` = 3, and never more than what the ledger would accept. `attemptsLeft`
   counts the attempt that starts. So with $8 and five attempts the first gets $1.33, and a cheap
   first attempt leaves more for the second.
2. With several modules in the same repository, `left` is divided by the number of modules of that
   repository that are not finished yet, before the division by attempts.
3. An attempt that ended with `cost_cap` and left a patch is judged like today. When it left no patch,
   the next attempt's task says that the last session ran out of money and names what it had done, if
   the outcome text says so.
4. The pace of the night (`paceBudget`) and every hard cap stay as they are: the lower limit wins, and
   a session is never started without a reservation of its full cap.
5. The event `tirion.reserved` (or the attempt's own event) carries the cap and how it was reached, and
   the plain log says it only when it is above the fixed value.
6. The Test Keeper and the characterizer keep the fixed cap.
7. Tests for each point. Run the tests of the files you changed with `pnpm exec vitest run <files>`,
   then `pnpm -s typecheck` and `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
