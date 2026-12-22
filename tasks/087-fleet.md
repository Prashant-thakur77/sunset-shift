# 087: more repositories for the fleet

`config/roster.yml` gets the forks listed in `tasks/087-forks.txt` (one name per line, all in
`sunset-shift-fleet`), after the last entry and in the order of the file. Each entry is written like
the ones there: `repo`, `packs: [java17]`, `branch: sunset-base`.

1. Add the entries. Keep every existing entry and the comment at the top as they are. A name that is
   in the roster already is skipped; say which.
2. If a test or a script holds the number of repositories of the roster, update it.
3. `parallelModules` in `config/nightly.json` becomes 3. Most of a module's time is waiting for the
   scan and the review. Read how the night uses it (slots of role agents, the shared Omega
   supervisor and its limits, the lease of a repository, memory settings of Maven) and say whether
   anything assumes two; fix what does.
4. Run `pnpm exec vitest run packages/core/src/config.test.ts packages/crew/src/night.test.ts scripts`, `pnpm -s typecheck` and
   `pnpm -s lint`.

Do not commit. Do not edit docs. Do not use command substitution in the shell commands you run.
