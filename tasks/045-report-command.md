# Task 045: a command that posts a finished night's report issue

Repository clone: the current working directory, based on main. Do not push.

The Clerk posts the morning report issue at the end of a night (`packages/report/src/issue.ts`,
`postReportIssue`, called from `packages/crew/src/agents/clerk.ts`). A night that ended with
`report.issue_failed` (for example a token without access, since fixed) has no way to post it later.

Add a `report` command to `packages/crew/src/cli.ts`: `sunset report --epoch <epoch> --post-issue`.

1. It reads the night's saved report from `runs/<epoch>/` (the same saved report the Clerk renders
   from; render `report.md` from it if it is missing, as the Clerk does for older reports), and
   reads `reportIssueRepo` from `config/nightly.json` and `GITHUB_TOKEN` from the environment.
2. It calls `postReportIssue` through the same `effect()` journal and key as the Clerk (repository
   and epoch), so running it twice, or after the Clerk already posted, finds the existing issue and
   never opens a second one.
3. It emits `report.issue_posted` or `report.issue_failed` into `runs/<epoch>/events.jsonl` exactly as
   the Clerk does, rewrites the "This report: <url>" line in `report.html` and `report.txt` on
   success, and prints the issue URL. Exit code 0 when posted or found, 1 when it failed, 2 for a
   usage error (no saved report for that epoch, no `reportIssueRepo`, missing `--epoch`).
4. Without `--post-issue`, `sunset report --epoch <epoch>` only re-renders the three files.
5. Document the command in the README's "Run it" section in one or two lines.

Tests (no network, the existing fake GitHub): posts once; a second run finds the issue and does not
post again; an issue the Clerk already posted is found; a 403 exits 1 with `report.issue_failed`;
a missing epoch exits 2. New code keeps at least 80% line coverage.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Add a report command that posts a finished night's issue"`
