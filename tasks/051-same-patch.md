# Task 051: same_patch only repeats a patch the Challenger refused

Repository clone: the current working directory, based on main. Do not push.

`packages/crew/src/agents/migrator.ts` parks a module with `same_patch: attempt N gave the patch of
attempt M` when an attempt's patch hash equals any earlier counted attempt's hash. The rule is meant
to stop Tirion from handing back a patch the Challenger already refused. On the 20 December night
all 9 `same_patch` parks matched an earlier attempt whose Tirion run had failed or hit the session
cost cap, so that patch was never challenged. Two examples from `migrator-attempts.jsonl`:

- `Just-Evaluator`: attempt 1 `cost_cap` (no change), attempt 2 `patched` with the same hash, so
  parked `same_patch` without the Challenger ever seeing the patch.
- `copybook4java`: attempt 1 `failed`, attempt 2 `patched`, same hash, parked the same way.

Change the rule:

1. `same_patch` applies only when the earlier attempt with the same patch hash was judged by the
   Challenger (refused). An attempt whose Tirion run `failed` or hit `cost_cap` is never that
   earlier attempt.
2. So: an attempt that ends `patched` with the hash of an earlier failed/cost-capped attempt goes on
   to the dependency step and the Challenger as usual. An attempt whose own run failed or hit the
   cost cap is counted as a failed attempt (`tirion_failed` evidence, as today) and the loop goes on
   to the next attempt, until `maxAttempts`, whatever its hash.
3. The same must hold after a restart: the attempts rebuilt from the journal (`attempt_counted`
   records with their `outcome`) must give the same decision. Keep the journal format; if a field is
   needed to tell a judged attempt from a failed run, use the existing `outcome` and `evidence`.
4. Tests in the Migrator's test file: the two examples above (cost_cap then patched with the same
   hash reaches the Challenger; failed then patched, same); failed then failed with the same hash
   goes to attempt 3 and then parks with the attempt limit, not `same_patch`; a patch refused by the
   Challenger and then returned again still parks `same_patch` (today's behaviour); and the
   restart case from the journal.
5. Update the plain-log or docs text only if it describes the old rule (`docs/operating.md`,
   `packages/core/src/plain-log.ts`).

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Count a repeated patch only against one the Challenger refused"`
