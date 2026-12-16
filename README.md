# Sunset Shift

**Under construction.** Sunset Shift is planned as a crew of agents that migrates repositories off
end-of-life runtimes overnight, one module at a time, merging only what independent checks accept.
The plan is in `docs/plans/build.md` and the remaining work in `tasks/`.

## What exists now

- `packages/core`: shared types, and loading and validation of the config files and environment
  variables.
- `config/`: `budget.json`, `roster.yml` and `nightly.json`.
- `scripts/check-run-logs.ts`: fails if a log under `runs/` contains
  `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT`.
- CI on pull requests and `main`: lint, typecheck, tests with coverage and a SonarQube Cloud scan.
- Review rules for Gitar in `.gitar/`.

No agent, migration or night run exists yet.

## Install

Requires Node 22.18+ and pnpm 12.

```sh
pnpm install --frozen-lockfile
cp .env.example .env   # then fill in the values
```

## Budget caps

Each cap has two sources: `nightUsd` and `repoUsd` in `config/budget.json`, and the
`NIGHT_BUDGET_USD` and `REPO_BUDGET_USD` environment variables. When both set a cap, the lower one
wins. When neither does, loading the config fails with an error naming the file field and the
variable. There is no default.

## Test

```sh
pnpm lint
pnpm typecheck
pnpm test:coverage
```

See `AGENTS.md` for conventions.

## Licence

Apache 2.0, see `LICENSE`.
