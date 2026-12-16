# 024 Evaluation

Read `docs/plans/build.md`, `docs/research-notes.md` (MigrationBench) and `vendor-docs/MigrationBench`. Depends on 016. Python 3.10+, type hints, tests with pytest, and dependencies pinned.

## Build, in `eval/`

1. `sample.py --seed S`: a held-out sample of 30 from the "selected" subset, and a development sample of 6 that does not overlap it. Writes `eval/samples/*.json` with repository, base commit, dataset revision and seed. Repositories with a licence that does not allow forking are left out before sampling, and the number left out is written down.
2. `run_all.sh --arms A,B,D --repeats 3 --max-usd X`: A is codemod only. B is one Tirion run with the same model and the same cost limit per repository as D, without the crew. D is Sunset Shift. It can be stopped and continued, and never runs a finished cell again. It prints the highest possible cost and asks before it starts, and needs `--yes` to run unattended.
3. Each arm gets the same clean checkout, container, time limit and cost limit. `score.py` runs MigrationBench's own `run_eval.py --use_docker` on all arms. The crew's own verdict is never used as the score.
4. The frozen oracle from 008 also checks the results of A and B, to count changes that pass the benchmark but weaken tests.
5. Output in `results/*.csv`, one row per repository, arm and repeat: passed, cheating changes proposed and stopped, new SonarQube issues, Gitar findings, dollars, tokens, minutes and needs a person. A run that failed for reasons of infrastructure is marked, and counted separately and openly.
6. `summary.py`: mean and range over repeats, a 95% interval by bootstrap over repositories, and a paired comparison of D with A and B. The published 71.67% is a reference row marked "published, different sample, not run by us".
7. `chart.py`: charts as SVG from the CSV files only, with `n` in each title.
8. `negative_result.py`: pick the measure where D does worst against A or B, and write the numbers. The text in `docs/` quotes this output.

## Accepted when

- The same seed gives the same samples.
- A dry run over the development sample with a fake Tirion goes from start to results.
- Stopping and continuing gives the same CSV as a run without a stop.
- The cost limit stops the run, and the results say it was cut short.
