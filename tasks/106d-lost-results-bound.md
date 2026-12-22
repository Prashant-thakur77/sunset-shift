# 106d. Two findings of Gitar on this pull request, and one wrong sentence

Gitar asked for changes on this pull request. Both findings hold.

1. **A real mutation drop behind lost results.** `comparePit` in `packages/challenger/src/pit.ts`: when the
   score dropped and `after.lost > 0`, the check is `not_run` with no refusal, also after the second,
   lonely measurement in `behaviour.ts`. A patch that really weakens the tests passes this check whenever
   the machine loses one result twice. Decide it by the bound: count every lost result of the new run as
   killed. If the score is still below the old one by more than the tolerance, no lost result can explain
   the drop: refuse with `mutation_score_dropped`, and name the lost count in the evidence. Only when the
   lost results could explain the drop is the check `not_run` with the environment as cause. Apply it per
   class or in total exactly as the score is compared now. Results the old run lost must not make the old
   score look higher than it was: check that case too and say in your report how it is handled.
   Change the existing test at `behaviour.test.ts:355-361` only as far as this rule asks.
2. **The promise filter drops evidence.** `PROMISES` in `packages/crew/src/finding-answer.ts` matches the
   bare words `later`, ` will ` and `todo`, so "the base branch was fixed later (commit 2a87c52)" is
   removed. Match phrases that promise the crew's or the author's own later work ("I'll", "we'll", "I will",
   "we will", "will follow up", "will be fixed", "will fix", "going to", "in a later change", "in a follow-up"
   and the like), not single words. Test the sentence above, "this will not compile on Java 8" (stays), and
   "we will fix it in a follow-up" (goes).
3. **`finding_answer_timeout` in `packages/core/src/plain-log.ts`** says "the module is parked". It is not:
   the finding counts as kept and Tirion gets one more attempt. Say that.

Run only the test files you touch with `pnpm vitest run <file>`, then `pnpm typecheck` and `pnpm lint`. No
command substitution. Do not touch docs, `.env.example` or `.tirion/`. Do not commit.
