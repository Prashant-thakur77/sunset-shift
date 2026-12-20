# Task 039: a morning report a person can act on in one minute

Repository clone: the current working directory, based on main. Do not push.

The morning report (`packages/report/src/facts.ts`, `facts-extra.ts`, `render.ts`; HTML, text and
chat) is rendered from the night's stores. A real development night produced this text version:

```
Good morning. While you slept (22:00 to 05:00 UTC), nothing was merged, and 2 things went wrong, see below.
Nothing merged on 2026-12-27: 0 refused, 9 parked, 1 skipped.
NEEDS YOU
- .../cryptid:coverage (parked): dependency cryptid:cryptid-core parked. ... To act: pnpm sunset status --epoch 2026-12-27
- .../cryptid:cryptid-cli (parked): dependency cryptid:cryptid-core parked. ...
- .../cryptid:cryptid-core (parked): dependency cryptid:cryptid-parent parked. ...
- .../cryptid:cryptid-parent (parked): same_patch: attempt 2 gave the patch of attempt 1. ...
- .../jexpr/io.github.whilein:jexpr (parked): approval: merge needs a person (first_merge). Waiting 11 min. ...
- (four more "dependency io.github.whilein:jexpr parked" lines)
- .../jexpr/io.github.whilein:jexpr (approval: merge): merge needs a person (first_merge). How long it waited is not recorded. ...
THE NIGHT IN FIVE LINES
(four lines, including two "challenger ... refused, class_version_wrong")
CAUGHT
- Nothing was refused.
WHAT WENT WRONG
- task_completion did not run: FI_API_KEY and FI_SECRET_KEY are not set.
- function_calling did not run: FI_API_KEY and FI_SECRET_KEY are not set.
PROGRESS AGAINST END OF LIFE
    Java 8 reached end of life on 2022-03-31, 1732 days past.
COST
- Tokens used: not recorded.
Nothing more from the night shift. Enjoy the quiet.
```

That night really ran from 11:46 to 11:59 UTC, and the Challenger refused two attempts. Fix every one of
these, in all three formats (HTML, text, chat), from facts the stores already hold. Never invent a fact:
when something is not recorded, say so, as the report does now.

1. **A verdict first.** The first line after the greeting is one plain sentence a person can act on,
   built from the facts, for example `Verdict: nothing is ready to merge; 1 approval would let 5 modules
   go on.` or `Verdict: 3 modules merged; nothing needs you.`
2. **Real times.** "While you slept" shows the night's real first and last event times (UTC), not the
   configured window, when they differ from it (a compressed or short night).
3. **Refusals counted honestly.** The summary counts refused attempts as well as refused modules:
   `0 modules refused (2 attempts refused by the Challenger, then parked)`. "Caught" lists each refused
   attempt with its gate and reason, even when the module ended parked.
4. **"Needs you" grouped by cause.** One item per root cause, not one per module: a module parked only
   because a dependency is parked is listed under that dependency's item (`blocks 3 modules: coverage,
   cli, core`). The two jexpr items (parked for approval, and the approval itself) are one item. Each
   item says what to do, with a link when one exists: the pull request URL and the dashboard approval
   link (`DASHBOARD_PUBLIC_URL` when it is set, otherwise the loopback address) for an approval.
5. **Skipped modules with reasons.** Each skipped module is listed with its recorded reason.
6. **"What went wrong" holds the night's real problems first**: refusals that ended a module, parks,
   retries, restarts, budget stops. Missing optional keys (Future AGI) move to a separate short
   "Not configured" line, one line in all, not one line per evaluation.
7. **"The night in five lines"** has a title that matches the number of lines it shows ("The night in
   N lines" when it shows fewer than five).
8. **Tokens.** Tirion's result reports input and output tokens (its session usage, beside the cost
   `readCost` in `packages/tools/src/tirion/result.ts` already reads). Record them with each attempt
   and report the night's totals: `Tokens: 2.4M input, 31K output (Tirion)`. When no attempt recorded
   them, keep "not recorded".
9. **End of life with its source.** `config/eol.json` gets a `source` URL per entry (for Java 8, Oracle
   Premier Support, `https://www.oracle.com/java/technologies/java-se-support-roadmap.html`; use the
   official page of the vendor for each other entry and leave `source` out where you are unsure), and
   the report shows it: `Java 8 (Oracle Premier Support) ended 2022-03-31, 1,732 days ago. Source: <url>`.
10. **One card per pull request** opened tonight: repository and module, the PR link, each check's
    result (SonarQube gate, Gitar, frozen oracle, behaviour, release gate, person), and Tirion's cost
    and tokens for that module.
11. **Plain close.** Replace "Enjoy the quiet." with a factual close: when the next night starts and
    its cap, from the config, for example `Next night: 22:00 UTC, cap $12.00.`

Keep `chooseSummary`'s number check working for the summary line. Update the golden report files
with the repository's existing script for that, and make sure each change above has a test.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Make the morning report a verdict, grouped actions and honest counts"`
