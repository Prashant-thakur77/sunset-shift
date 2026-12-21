# Task 056: Score minimal migration as the headline and maximal as a second column

`eval/score.py` runs MigrationBench's `run_eval.py --predictions_filename <file> --use_docker`
without `--is_maximal_migration`, and that flag defaults to `1` (checked in the image:
`/workspace/src/migration_bench/run_eval.py`, `--is_maximal_migration`, `type=int, default=1`,
"Whether to run eval as maximal migration, if not it reduces to minimal migration"). Maximal
migration also requires every dependency to reach the versions in MigrationBench's
`reference/dependency_version.json`; for example `Contargo/contargo-types` built on Java 17 with 272
tests and still failed because `slf4j-api` stayed at 1.7.25 (expected 2.0.16). The crew's job, and
the claim the README makes, is the move to Java 17: that is MigrationBench's minimal migration (build
succeeds on Java 17, classes compiled for major version 61, test count kept). So every cell scored so
far is judged on a goal none of the arms pursues.

Change `eval/score.py`:

1. `run_scorer` takes a mode, `minimal` or `maximal`, and passes `--is_maximal_migration 0` or `1`
   explicitly. Output goes to `score-minimal.log` or `score.log` (maximal keeps the existing name, so
   logs already written stay valid).
2. A cell's score gets `passed` = the minimal result (the headline) and `passed_maximal` = the maximal
   result. Run maximal only when minimal passed; when minimal fails, `passed_maximal` is 0 without a
   run (maximal includes every minimal check, see `eval/final_eval.py` in the image).
3. A cell scored before this change has a `score` with `passed` but no `passed_maximal`: that
   `passed` came from a maximal run. Reuse it: set `passed_maximal` from it, run only the minimal mode,
   and do not run maximal again. A cell already in the new form is skipped unless `--rescore`.
4. The oracle (`eval/oracle.ts`) runs for cells whose minimal result passed, as it now does for
   `passed`.
5. The CSV gets a `passed_maximal` column right after `passed`. Update any reader of the CSV in
   `eval/` (chart or summary scripts) and their tests so `passed` is labelled minimal migration and
   `passed_maximal` maximal migration.
6. Add one row to `docs/deviations.md`: earlier scores used maximal migration by the scorer's default;
   the headline is now minimal migration, with maximal reported beside it.

Tests in `eval/` with the stand-in scorer (`--scorer`): the flag value passed for each mode, maximal
skipped when minimal fails, an old-form score reused as `passed_maximal`, the new CSV column.

Run `pnpm typecheck`, `pnpm lint`, the whole `pnpm test`, and the eval Python tests the way the repo
runs them (see `package.json` / CI), once, as the last step after every edit. All must pass. Then
commit with: `git commit -m "Score minimal migration as the headline and report maximal beside it"`
