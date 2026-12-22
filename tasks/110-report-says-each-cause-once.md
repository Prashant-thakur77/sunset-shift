# Task 110: a morning report that says each cause once

Read `AGENTS.md`. Do not commit, do not touch docs, `.env.example` or files under `runs/`, use no
command substitution in commands.

## What is wrong

The report of the night of 21 December (`runs/2026-12-21/report.txt`) is long and repeats itself:

- Under "Needs you", 15 modules each print the same sentence ("The subagent-sessions store at <local
  path> is encrypted with a different store key ..."), and 11 modules print "3 of 3 attempts made",
  which does not say what failed.
- `codemod step upgrade-to-java17 failed: exited with 1; end of Maven's output: OR] [ERROR] To see the
  full stack trace ...` shows Maven's help text, not the error.
- A pull request with no recorded check prints a row of six `?` and then the same six in words.
- One group's heading is the raw code `tests_failed`.

## What to do

1. `packages/report/src/render.ts`, `needBlocks`: items of one group with the same short reason (what
   `needLine` puts after the name) and the same action, and with no links and nothing in `blocks`,
   become one line when there are 3 or more:
   `15 modules, one cause: <short reason>; waited 48 min to 4 h 48 min: Emoticon xw, InterSensorService, ...`
   - All names are listed, in the order they have now. The folded line stands where its first item stood.
   - `waited`: the shortest and the longest wait; one value when they are equal; leave it out when any
     is not recorded. `waited` is text today: add the number to the fact if you need it, do not parse
     the text.
   - The approval group is never folded. The count in the heading and in the verdict stays the number
     of modules. A text that varies only by a Tirion session id (`tirion: session sess_<hex>`) counts
     as the same: hide the session id in `shortReason` (`shortHashes` is the place to look).
   - All outputs (HTML, text, Markdown, chat) come from the same blocks, so they all change.
2. `attempt_limit`: the reason names the last refusal. Where the facts are built
   (`packages/report/src/facts*.ts`), take the module's last refused or failed attempt from the
   night's events (`challenge_refused`'s `reasons`, `gatekeeper.refused`'s `reasons`, `attempt_failed`'s
   `reason`; read the kinds the crew writes in `packages/crew/src`) and show
   `3 of 3 attempts made; the last was refused by <code in words>`, or `; the last run failed: <short
   reason>`. Use the existing words for a code (`codeWords`). Without such an event the text stays.
3. `packages/crew/src/agents/codemod.ts`, the `codemod step ... failed` reason: put
   `buildLogFindings` (`packages/core/src/build-log.ts`) of the whole kept tail there, at most 2 lines
   joined with `; `, instead of the last characters of the output; keep the present text when it finds
   nothing. Keep the event's `output` as it is. `shortReason` also cuts at `; end of Maven's output`
   (it knows only `; end of Maven output` today), so old nights read well too.
4. A pull request whose checks are all `unknown` prints one line, `No check results recorded for this
   pull request.`, in place of the row and the words, in every output.
5. Give `tests_failed` a heading and a meaning like the other groups have
   (`packages/report/src/facts-needs.ts`), for example "New tests fail on the old code". Look through
   the codes the crew parks with and add the ones that still have no heading.

## Tests

- 15 items with one reason, one that differs and one that blocks 2 modules: one folded line and two
  plain ones; the heading still says 17. Two items with one reason are not folded.
- Session ids do not keep items apart. Approvals are never folded.
- The last refusal is named, from a Challenger refusal, a gate refusal and a failed run.
- The codemod's reason names the failing goal for a log whose tail is Maven's help text.
- The all-unknown row. Snapshots or golden files of the report change only as described.

Keep every existing test green: `pnpm vitest run packages/report packages/crew`, `pnpm typecheck`,
`pnpm lint`.
