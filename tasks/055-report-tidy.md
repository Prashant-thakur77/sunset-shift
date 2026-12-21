# Task 055: Finish tidying the morning report's needs and skipped lists

After #70, the 20 December report rendered again from `runs/2026-12-20/report.saved.json` still has
four noisy spots. Fix them in `packages/report/src/` (mainly `facts-needs.ts` and `render.ts`) so every
output (Markdown, HTML, text, chat) changes the same way. A night saved before this change must
still render; every number still comes from the facts.

1. **Cost-cap stops get their own group.** Reasons such as `test_keeper_failed: test-keeper ended
   cost_cap: Tirion stopped at the session cost cap of this run (cost_cap). tirion: session sess_... error:
   session cost cap would be exceeded: $0.11 of the $0.20 cap spent · ...` (and the same from the
   Migrator) currently fall under "Tests could not be kept working". When a reason contains `ended
   cost_cap`, put it in a group headed `Stopped at the cost cap for one run (N)` with the sentence:
   the role's Tirion run reached its per-run cost cap, which is the repository budget divided by
   attempts × 2; raise `REPO_BUDGET_USD` or leave it for the next night. Each item line shows the role
   and the cap figures only, for example `xsync xsync: Test-keeper, $0.14 of the $0.20 cap`, taken
   from the reason text; when the figures are not in the text, show the role alone.
2. **Skipped, grouped the same way.** The "Skipped" section lists raw Maven lines, some starting with
   `<local path>`. Group skipped modules by a short cause read from the reason: `JUnit version too
   old for the build's Surefire` (text `The used JUnit Version ... is not supported`), `Does not compile
   on the old JDK` (`cannot find symbol`, `package ... does not exist`, `unmappable character`), `POM
   problems` (`Some problems were encountered while processing the POMs`), `Build rule failed`
   (`maven-enforcer-plugin`), and `Other` for the rest. One heading with a count per cause, one line
   per module (repository short name and artifact), and the reason shortened the same way as in
   "Needs you" (drop a leading `<local path> `, cut at 160 characters).
3. **Names shown once.** An item line shows `nalu nalu-parent`, but `xsync xsync` and
   `dkpro-jwpl dkpro-jwpl` repeat. When the artifact equals the repository's short name, show it once.
4. **Short hashes.** `memory holds hash f9f8753e...c451ed` (64 hex characters) is shown in full. In
   report lines, shorten any run of 40 or more hex characters to its first 12 followed by `…`. The
   facts keep the full value.

Add tests for each point next to the code and update golden files if the tests use them.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Group cost-cap stops and skipped modules in the morning report"`
