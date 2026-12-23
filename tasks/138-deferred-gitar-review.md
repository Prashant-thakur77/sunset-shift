# Task 138: a deferred Gitar review is not a verdict

## Problem (night 2026-12-22)

From 03:38 UTC Gitar's review comment on `vertx-maven-plugin` pull request 1 opens with

    > [!NOTE]
    > This author is close to the monthly PR review limit, which resets on **January 1**.

Gitar's documentation (account-billing/plans) says what follows at the limit: "When a full review is
deferred, Gitar keeps existing findings visible and shows when review capacity becomes available.
[...] The deferred report does not issue a new approval for the unreviewed commit."

`readGitar` in `packages/tools/src/github/gates/gitar.ts` takes the verdict of a comment that was
updated after the check run of the head began. If Gitar edits that comment to add the deferral and
leaves the old verdict in it, an old "Approved" would count for a commit nobody reviewed. We have not
seen a deferred comment yet, so its exact text is unknown; the reader has to fail closed.

## What to do (`packages/tools/src/github/gates/gitar.ts`)

1. Read the notes above the review (`> [!NOTE]`, `> [!WARNING]`, `> [!IMPORTANT]`, `> [!CAUTION]`).
   The known note "is close to the monthly PR review limit" does not change the verdict: record the
   event `gitar.limit_near` once per pull request.
2. Any other note that speaks of a limit, a quota, capacity or a deferred review gives
   `no_verdict` with the reason `Gitar deferred its review` and the note's first 200 characters.
3. The gate then does not wait out its whole time limit: it ends `parked` with the new reason
   `gitar_deferred`, and the module is parked with one plain line for the reports that says that Gitar
   has no review left for this account until the date in the note. It is never merged, and the attempt
   is not counted against the module.
4. Three modules in a row with `gitar_deferred` stop new modules from starting in this night, with an
   event and one line in the log, since none of them could merge. Modules in progress finish.

## Tests

- The note above with "Approved": passes, one `gitar.limit_near` event.
- A deferral note with an old "Approved" below it, updated after the check run began: `gitar_deferred`,
  no merge, no attempt counted.
- An unrelated note: no change.
- Three in a row: no new module starts; two and then a merge: the count begins again.

`pnpm typecheck`, `pnpm lint` and the tests of the changed packages must pass. No new dependency.
