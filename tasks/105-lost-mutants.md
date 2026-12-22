# 105: Mutants the machine lost are not a weaker test suite

On 22 December the Challenger measured one unchanged patch of `liquibase-linter` four times. Three
runs counted 328 killed of 577. One, on a loaded machine, counted 300 of 549: 28 kills and the same 28
mutants missing, every surviving mutant the same. `parseMutations` in `packages/challenger/src/pit.ts`
leaves out every status that is not in `COUNTED`, so the lost results vanished silently, the score fell
by more than `SCORE_TOLERANCE_POINTS`, and a sound patch was refused with `mutation_score_dropped`.
The Triage model then happened to answer `retry`. That must not depend on a model.

1. Count what PIT reports without a result. PIT's statuses for that are `RUN_ERROR`, `NOT_STARTED` and
   `STARTED` (`NON_VIABLE` is a mutant that cannot be loaded, and is no fault of the machine). Check
   the names in the PIT 1.17.4 JAR of the local Maven repository (`DetectionStatus`) before using them.
   Keep the count per run beside `counts` (`PitBaseline`, optional: a stored baseline without it is read
   as unknown, not as 0).
2. The check of a new patch: when the score dropped by more than the tolerance and mutants are without a
   result, or the total fell by at least as many mutants as the kills fell while the old total is
   larger, the run is measured once more, alone. The second result counts. If mutants are still without a
   result and the score is still too low, the check is `not_run` with `cause: "environment"` and says how
   many results were lost; it is never `passed` and never a refusal of the patch.
   A real drop (kills down, total about the same) is refused at once as today, without a second run.
3. The same for the old build's score: a baseline with lost results is measured once more, and the
   run with fewer lost results is kept. `not_run` if results are still lost, so a wrong low baseline
   never lets a weaker test suite through.
4. An event for the second measurement, with the numbers of both, and its line in
   `packages/core/src/plain-log.ts` (every kind needs a line or a place in the quiet list).
5. The detail of the check names the lost results when there were any.

Tests with fakes: 300 of 549 against 328 of 573, then 328 of 577: passed, two runs; the same twice
with results lost: `not_run`, environment, no refusal; 300 of 577 against 328 of 573: refused after one
run; a baseline with lost results is measured again; an old stored baseline without the count works.

Rules: do not commit, do not edit `docs/`, no command substitution, no new option in the config. Run
only the test files you touch, then `pnpm typecheck` and `pnpm lint`.
