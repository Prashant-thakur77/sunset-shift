# 001 Workspace, CI and core package

Read `docs/plans/build.md`, `docs/research-notes.md` and `docs/deviations.md` first. The constraints in the plan apply to this task.

## Build

1. A pnpm workspace on Node 22.18+, with strict TypeScript (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Vitest with lcov coverage, and Biome. Root scripts: `build`, `lint`, `typecheck`, `test`, `test:coverage`.
2. `packages/core`:
   - `src/types.ts` with the types in the plan.
   - `src/config.ts`: load and validate `config/budget.json`, `config/roster.yml` and `config/nightly.json`. An invalid value gives an error naming the file and the field. A missing nightly cap is an error, never a default.
   - `src/env.ts`: read the variables in `.env.example`. Errors name the variable and never its value.
   - `src/paths.ts`: resolve `SUNSET_HOME`, default `~/.cache/sunset-shift`.
3. Pin `@future-agi/omega-core`, `omega-sdk`, `omega-memory` and `omega-code-worker-adapter` at 1.4.2.
4. `config/`: `budget.json` with `nightUsd` and `repoUsd` set to `null` for the owner to fill in, `roster.yml` with a commented example, `nightly.json`.
5. `AGENTS.md`: constraints from the plan, build and test commands, commit style (one short imperative line, no trailers), and a pointer to the plan. Keep it under 120 lines.
6. `.gitar/review/crew.md` and `.gitar/rules/no-test-edits.md`, `.gitar/rules/idempotency.md`, using the frontmatter described in the research notes. Cover: frozen tests are never edited, every external write goes through `effect()`, no secrets in logs, every agent step emits an event.
7. `.tirion/agents/migrator.md` and `.tirion/agents/test-keeper.md`. Check the agent file format with `tirion help subagents`.
8. `sonar-project.properties`, with the organization and project key passed by CI, and coverage imported from lcov.
9. `.github/workflows/ci.yml` for pull requests and `main`: install, lint, typecheck, coverage, SonarQube Cloud scan. Pin actions by commit SHA, give the job read-only contents permission, and fetch full history for the scan.
10. `scripts/check-run-logs.ts`, run in CI: fails if any file under `runs/` contains `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`.
11. An Apache-2.0 `LICENSE`, and a short `README.md` saying what the project does and how to install and test it.

## Accepted when

- `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck` and `pnpm test:coverage` all pass.
- Tests cover a valid config, a missing cap, a negative cap, an unknown field, a missing variable, and a log that contains the journal warning.
- No source file uses `any`.
