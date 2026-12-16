# Deviations

Where the installed tools differ from the build plan, and what is used instead.

| Plan | What is there | Used instead |
| --- | --- | --- |
| Omega 1.0.1 | npm ships 1.4.2. The repository's `package.json` files still say 1.0.1, but its `v1.4.2` tag is the same commit as `main` | 1.4.2, pinned |
| Recipes call the CLI at `packages/cli/dist/index.js` | The published `@future-agi/omega` has no `dist/`; its entry point is `omega-launch.cjs` | The `omega` binary on `PATH` |
| `spendBudget` as an API | It is an option of `runAgent` and the runtime, not an export | The `spendBudget` option for one run; `createSpendBudgetLedger` and `createSpendBudgetedModelProvider` for a shared ledger |
| A SQLite tool journal | No dedicated factory | `setDefaultToolJournal({ store, runId })` with `SqliteOmegaDurableTaskJournalStore.open(path)` |
| A journal alone prevents repeats | The journal replays calls marked done. A call killed in flight has no recorded result and runs again | Every write tool reconciles with the remote by idempotency key before it acts |
| `repeatPolicy` on write tools | Covers exact repeats within one run only, not across processes | Kept as a first guard; `createSqliteSideEffectLedger` and remote reconciliation cover restarts |
| Merge when the Gitar check is green | On GitHub the Gitar check passes once processing finishes, even with findings | The Gatekeeper reads the verdict and findings from the review, and treats the check only as "review finished" |
| `patch-release-gate` as a check | `delegated-work review` and `merge` record the command status they are given and never run the command | The Gatekeeper runs each command itself and records the real exit status |
| Vortex checks inside Tirion | `tirion vortex status` on 17 December 2026: "not enabled for organization". Sonar's docs list it as a separate subscription on an annual Team or Enterprise plan | SonarQube runs in CI on every pull request and is read through its API and MCP server. Vortex stays wired in and is used if it becomes available. Until then five checks decide a merge, not six, and reports say so |
