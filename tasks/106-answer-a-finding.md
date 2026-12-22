# 106. Answer a reviewer's finding, and give held gates the second chance

## What happened (22 December, day run)

`jcommander-spring-boot-starter` was refused by Gitar: "Release workflow still builds on JDK 8 while pom
targets Java 17". That was no longer true: the base branch had been fixed after Gitar wrote the finding.
Tirion checked the file, said so with the commit and the line, and rightly returned the same patch. The
crew then parked the module as `same_patch: attempt 2 gave the patch of attempt 1`. Nobody told Gitar.

Two faults:

1. In `packages/crew/src/pipeline.ts`, `reprompt` sets `found` to `undefined` when the gates run while a
   merge approval is still needed (`held`). So a repository's first merge never gets the path of
   `sendBack` for an unchanged patch (`unchangedEvidence`, a second attempt, a park reason that names the
   gate and the finding). Every fresh repository is in that state.
2. The crew has no way to answer a finding that is wrong or already fixed.

## What Gitar does with an answer (measured on that pull request)

Gitar's documentation: "Reply to a finding with an explanation. A confirmed fix resolves it. An invalid
finding is dismissed." I replied in the finding's review thread at 15:19:13 UTC. At 15:19:41 Gitar's
review comment (the one `readGitar` reads) changed: its text began with "Responding to your feedback" and
still showed "Changes requested". At 15:19:57 the comment was updated again to "Approved with
suggestions", and the thread was resolved, with a reply by `gitar-bot`: "Checked
`.github/workflows/release.yml` at the PR head: it sets `java-version: 17` (line 14) …". The head commit
did not change and the check run did not run again.

## Build

1. **Held gates.** Let `gateFindingOf` be used when `hold.hold === true` too. Keep today's behaviour when
   `hold.approvedHeads` is set, unless you find it is safe there as well. Read the comment there, find out
   what it protects, and keep that protected: an approval never covers another commit than the one a person
   saw.

2. **Answer the finding.** When Tirion leaves a refused patch unchanged, and Gitar is the only gate in the
   finding (not SonarQube), and Tirion's last answer is not empty, the crew answers Gitar once before it
   asks Tirion again:
   - Add to the GitHub client the review thread's node id and first comment's `databaseId` (extend
     `ReviewThread` and the query), and `replyToReview(ctx, { key, prNumber, commentId, body, marker })`:
     `POST /repos/{repo}/pulls/{n}/comments/{commentId}/replies`, through `effect()` like `comment()`.
     `reconcile` finds the reply by its marker in the thread's comments, so a restart never replies twice.
     Read enough comments per thread for that.
   - Reply in each open, blocking Gitar thread of that pull request (use the same rule as
     `blockingFindings` for what blocks). The key holds the head commit and the comment id: one reply per
     finding and commit. No blocking thread: nothing to answer, go on as today.
   - The body: a first plain sentence "The crew looked at this finding and left the patch as it is.", then
     Tirion's answer (redacted, through the same cleaning as other text the crew posts, at most 1,500
     characters, cut at a line end, with no `@` mentions that would notify a person), then "Please check
     this against the head of this pull request (<sha>) and keep the finding open if it still holds."
     It must never say the crew will do something later: Gitar closes a finding on a promise.
   - Then read the Gitar gate again for the same head, with `notBefore` set to the time of the reply, and
     treat a comment that says "Responding to your feedback" as no verdict yet. Use the gate's own polling,
     with a limit of 5 minutes for this wait.
   - Gitar passes now: go on with the normal gates for the same patch and head (all of them run again as
     they do today before a merge; nothing is skipped or remembered as passed).
   - Gitar still blocks, or no new verdict in time: go on as today with `unchangedEvidence` and one more
     attempt, and let that evidence also say that Gitar was answered and what it replied (the last
     `gitar-bot` comment in the thread, cleaned, at most 600 characters, and passed through the same
     injection scan as other reviewer text that reaches Tirion). A second unchanged patch parks with today's
     sentence. No second answer to the same finding on the same commit.
   - Only Gitar decides. The crew never resolves a thread, never edits a finding, never lowers what blocks.
3. **A person sees it.** An approval request for such a module says in its reason that a finding was
   answered and that Gitar closed it, and the Morning Report has one line for each answered finding: the
   repository, the finding's title, and whether Gitar closed it or kept it.
4. **Events**, each with a plain-log line: `finding_answered` (finding, comment id, head),
   `finding_answer_accepted`, `finding_answer_kept`. Keep the checkpoint honest: a restart after the reply
   and before the new verdict must wait for the verdict and not reply again.

## Tests

No network. Cover: a held first merge with an unchanged patch gets the second attempt; the answer is posted
once and accepted, and the gates run again for the same head; it is kept and Tirion gets the reply; no answer
when SonarQube also blocks, when Tirion said nothing, or when no thread is open; restart between reply and
verdict; the "Responding to your feedback" comment is not a verdict; the body has no mention and no promise;
the reconcile finds an existing reply; the report line. At least 80% line coverage on new code.

Run only the test files you touch with `pnpm vitest run <file>`, then `pnpm typecheck` and `pnpm lint`. No
command substitution. Do not touch docs, `.env.example` or `.tirion/`. Do not commit.
