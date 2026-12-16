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
| Gitar installation can be read through the API | GitHub lists an app's installations only to the app itself (JWT), not to a user token | `preflight` looks for a Gitar check run, comment or review on the last five pull requests of each roster repository and reports "not confirmed" otherwise |
| `tirion vortex status` exits 0 when ready | Exits 1 with "Vortex is not enabled for organization" | `preflight` treats that exact message as a warning; any other error fails |
| SonarQube MCP tools for architecture, guidelines, call flow, references and agentic readiness | Server 1.22.0 offers this organization 18 tools by default: projects, issues, hotspots, quality gates, measures, coverage, duplications, pull requests, branches and snippet analysis. The others are not listed, also with every toolset switched on. `list_organizations` does not exist either | The Scout reads the tool list at start and reports missing parts as `unavailable`. Module dependencies come from the POM files and the source imports. The pre-flight calls `search_my_sonarqube_projects` |
| `repeatPolicy: "reuse-until-mutation"` on a write tool | In 1.4.2 `repeatPolicy` and `idempotencyKeyArgument` are fields of `ToolAnnotations`, not of the tool definition | `defineWriteTool` sets them in `annotations` |
| `createSqliteSideEffectLedger` from `@future-agi/omega-core` | Not in the main entry; exported by `@future-agi/omega-core/harness-os-society-scheduler`. Its `commitOnce` dedupes the record only and has no claim for an act in flight | Imported from that subpath. `effect()` adds a claim table (`node:sqlite`, `BEGIN IMMEDIATE`) so two processes never act on one key at once |
| `effect(ctx: CrewContext, ...)` | The plan does not define `CrewContext` | `CrewContext` in `effect.ts`: epoch, agent, run directory, ledger and claims |
| Workflow run status `completed` | `AgentWorkflowRunStatus` is `succeeded`, `failed`, `refused` or `waiting` | `succeeded` |
| 008: a refusal reason for an unparsable or edited frozen test | `RefusalReason` has no parse-error reason | `test_file_changed` with the parser message. A changed file is reported as `test_file_changed` only when no more specific reason (`assertion_removed`, `test_method_removed`, disabled) names that file |
| 008: Java parser | `java-parser` 3.0.1 (Chevrotain, the parser of prettier-plugin-java) covers Java 8 to 21 and throws on a syntax error; `@lezer/java` recovers from errors silently | `java-parser`. Its tokens must also cover every character that is not whitespace or a comment |
| 008: XML entity expansion limited | Surefire reports and POMs need no DTD | Any `<!DOCTYPE` or `<!ENTITY` is refused before parsing; `processEntities: false` and only the five predefined entities and character references are decoded |
| 008: patch fixtures | No diff tool is guaranteed in tests | `fixtures/patches.json`: search and replace edits, each must match exactly once |
| 008: `@sunset-shift/core` in tests | Its `exports` point at `dist/` | Root `tsconfig.json` `paths` and a Vitest alias map it to `packages/core/src/index.ts`; the package build uses `dist/` |
