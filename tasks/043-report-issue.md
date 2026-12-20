# Task 043: the Clerk posts each morning report as a GitHub issue

Repository clone: the current working directory, based on main. Do not push.

The morning report is written to `runs/<epoch>/report.html` and `report.txt` and sent by chat and
email (`packages/crew/src/agents/clerk.ts`, `packages/crew/src/chat-wiring.ts`,
`packages/report/src/render.ts`). Give it a public, linkable home as well: one GitHub issue per night
on a repository named in the config.

1. **Config.** Add an optional `reportIssueRepo` (`owner/name`) to `config/nightly.json` and its
   validation in `packages/core` (`config.ts`, and the type in `types.ts`). Set it to
   `Prashant-thakur77/sunset-shift` in `config/nightly.json`. When it is absent, nothing new happens.
2. **Markdown.** Add a GitHub Markdown rendering of the report to `packages/report/src/render.ts`,
   from the same facts as the text and HTML versions, with the same sections in the same order:
   headings for sections, lists for items, links for pull requests and approvals, and a table for the
   per pull request cards. Never invent a fact; say "not recorded" where the other formats do. Write
   it to `runs/<epoch>/report.md` beside the others. Add golden output with the repository's existing
   golden-file script, as for the other formats.
3. **Post it.** After the report is written, the Clerk opens an issue titled
   `Morning report: <epoch>` with the Markdown as its body and the label `morning-report`, through
   `effect()` in `packages/core/src/effect.ts`, keyed by the repository and epoch. Its reconcile step
   asks GitHub for an open or closed issue with exactly that title and label (search or list, the
   token's own API, no new dependency), so a crew killed after GitHub accepted the issue and before
   it was journaled finds it and does not open a second one. Use `GITHUB_TOKEN`; never put the token
   in an event, an error or a log. Create the label first if it is missing (also idempotent). The
   issue URL goes into a `report.issue_posted` CrewEvent and is shown in the HTML and text reports as
   "This report: <url>" when it exists.
4. **Failures.** A missing token, a 403 or 404, a rate limit or a network error never fails the
   night or the report: emit `report.issue_failed` with the status and a short reason (no token, no
   body) and carry on, as chat delivery does.
5. **Tests** (no network, a fake GitHub): posting once; a restart after GitHub accepted the issue
   finds it and does not post again (a kill test in the style of the existing `*.kill.test.ts`,
   counting creates in the fake's own request log); the label created when missing; a 403 becomes
   `report.issue_failed` and the report is still written; absent config posts nothing; the Markdown
   golden file. New code keeps at least 80% line coverage.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Post each morning report as a GitHub issue"`
