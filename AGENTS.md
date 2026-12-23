# Sunset Shift

A crew that migrates repositories off end-of-life runtimes overnight, one module at a time, and
merges only what independent checks accept. The plan is `docs/plans/build.md`; tasks are in
`tasks/`. Where installed tools differ from the plan, see `docs/deviations.md`.

## Layout

- `packages/core`: shared types (`types.ts`), config loading (`config.ts`), environment
  (`env.ts`) and paths (`paths.ts`).
- `config/`: `budget.json`, `roster.yml`, `nightly.json`. Validated by `packages/core`.
- `scripts/`: CI and maintenance scripts, run with `tsx`.
- `.gitar/`: review instructions and rules. `.tirion/agents/`: worker agent files.
- `vendor-docs/`: reference sources (Omega, MigrationBench). Read-only, not part of the build.

## Commands

Node 22.18+ and pnpm 12.

```sh
pnpm install --frozen-lockfile
pnpm lint            # Biome
pnpm format          # Biome, writes fixes
pnpm typecheck       # tsc, strict
pnpm test            # Vitest, once
pnpm test:coverage   # Vitest with lcov in coverage/
pnpm build           # build every package
pnpm sunset night --epoch <YYYY-MM-DD> [--repos a,b] [--compressed] [--chaos <seed>] [--runs-dir <dir>]
pnpm sunset status [--epoch <YYYY-MM-DD>]   # reads stored files only
pnpm sunset resume --epoch <YYYY-MM-DD>     # same as night for that epoch
pnpm sunset scan <folder|owner/name|github url> [--json]   # what a night would do; no keys or config
pnpm sunset recheck <owner/name> --base <sha> --head <sha> [--json]   # compare a merged migration again
pnpm check:run-logs  # fail if runs/ holds OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT
```

Never run Vitest in watch mode.

## Constraints

- Strict TypeScript (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), no `any`,
  ES modules. Tests sit beside the code as `*.test.ts`.
- New code has at least 80% line coverage. The SonarQube quality gate is never changed.
- Omega comes only from `@future-agi/*`, pinned at 1.4.2. Never install from the `@omega` scope.
- Check an API in the installed `.d.ts` files or `vendor-docs/` before using it. Record a
  mismatch in `docs/deviations.md`.
- No secrets in code, logs, fixtures or error messages. Errors name the variable, never its value.
- The workspace path contains a space. Pass command arguments as arrays; never build shell strings.
- Temporary files and worktrees go under `SUNSET_HOME` (default `~/.cache/sunset-shift`), never
  `/tmp`.
- Tests make no network calls and need no keys.
- Every write that leaves the machine (pushes, pull requests, comments, messages, changes on a
  service) goes through `effect()` in `packages/core/src/effect.ts`, which journals, reconciles and
  records it. Every `act` leaves a trace the remote can be asked about. A worktree below
  `SUNSET_HOME` is a disposable local copy: creating, resetting, cleaning and building in it are
  repeatable and are not external writes. They must still be safe to repeat after a crash, stay
  inside `SUNSET_HOME` and leave a `CrewEvent`.
- Every agent step emits a `CrewEvent`.
- Frozen tests of a target repository are never edited.
- Budget caps come from `config/budget.json` and `NIGHT_BUDGET_USD` / `REPO_BUDGET_USD`; the
  lower wins. A cap set in neither is an error, never a default.
- No attribution lines in code, docs, commits or pull requests.

## Commits

One short imperative line, for example `Add config loader`. No body trailers, no co-author or
generated-by lines.
