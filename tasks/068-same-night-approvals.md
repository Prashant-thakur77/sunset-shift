# Task 068: Continue a module in the same night when a person approves it

Every repository's first merge waits for a person (`firstMergeNeedsApproval`). Today the module is parked
with `awaiting: "approval"`, its outcome is stored, and only the next night's dispatcher looks at the
decision (`packages/crew/src/agents/dispatcher.ts` near line 425, `packages/crew/src/pipeline.ts` near line 853).
A person who answers the chat message at 23:10 gets their merge a day later, and every module that depends
on this one is parked as well (`dependency ... parked`).

In `packages/crew/src/night.ts`, with this clone's fault stop (task 067) in place:

1. A module whose outcome is `parked` with `awaiting: "approval"` is not ended for good while the window is
   open. The controller looks at its approval at a steady interval (not in every poll: once every 30 seconds
   is enough, and it is a local read). When it is `approved` or `denied`, the module runs again with that
   outcome as `carried`, so the existing path merges it (only the head the person saw) or refuses it. Omega's
   tool journal keeps attempts apart by the attempt number in the run's input: use the next one, and
   respect how `MAX_RUN_ATTEMPTS` is counted, so that waiting for a person never uses up a crash retry.
2. `outcomes/<key>.json` is replaced by the new outcome. A crash between the decision and the merge must
   resume to the same result: the merge saga and `effect()` already make the merge itself safe to repeat; add
   a test that ends the process after the decision and before the outcome is written, and shows one
   merge.
3. Other modules go on meanwhile; a waiting module holds no slot and no budget.
4. A module that depends on one awaiting approval waits as well, instead of being parked, as long as the window
   is open. When the window or the budget ends, it is parked and carried over as today, with a reason that
   says what it waited for.
5. A night with nothing left but waiting approvals stays open until the window ends, then ends as
   `window_end`. A compressed run must not hang on it: it ends with `no_work` as it does today, unless an
   option of the night asks it to wait (`--wait-approvals`, off by default, for `night` and `resume`).
6. Events: `controller.approval_seen` with the decision, and one line in the plain-language log
   (`packages/core/src/plain-log.ts`), for example `a person approved <module>, going on with the merge`. The
   report counts the module once, by its last state.
7. The next night's behaviour for an approval decided after the window stays as it is.

Tests beside the code with the stand-ins of the night tests, no network, with a fake clock where the tests
already use one:

- approved during the night: merged in the same night, one merge at the fake remote, counted once;
- denied during the night: refused, not carried over;
- a dependent waits and then runs after the merge; at the end of the window it is carried over;
- the crash test of point 2;
- a compressed run without the option ends with `no_work` and carries the module over.

Run `pnpm lint`, `pnpm typecheck` and the tests of the changed files. Lint may report
`.design/palette-check.mjs`, which is not part of the repository: ignore only that file. Update
`docs/operating.md` where it describes approvals, in two or three plain sentences.
