# Task 117: what the crew's Challenger says about patches the benchmark passes

Repository clone: the current working directory, based on main. Do not push and do not commit.

MigrationBench's minimal migration asks: does `mvn clean verify` pass on Java 17, are the classes built
for Java 17, is no test lost. `eval/oracle.ts` adds the Challenger's checks that need no build. Nobody
has asked the question the crew exists for: does the migrated program still behave like the old one,
and can it still be packaged? This task adds a script that runs the crew's full Challenger
(`captureManifest` and `challenge` of `packages/challenger`, with the behaviour checks and the package
check) on patches from finished benchmark cells of arms A and B.

1. New `eval/challenge_patch.ts`, a sibling of `eval/oracle.ts` in style (`parseArgs`, `strict`, `redact`
   on every message, `writeAtomic`, `assertWorktreeInHome`, exit codes 0 = judged, 1 = could not judge,
   2 = usage). Usage: `tsx eval/challenge_patch.ts --clone-url U --base-commit S --patch FILE --work DIR
   --out FILE`. `--work` is below `SUNSET_HOME` and is removed at the end, also on failure.
   - Clone, check out the base commit, copy to `before` and `after`, apply the patch to `after`
     (`git apply --whitespace=nowarn`, as the oracle does). A patch that does not apply: report
     `error`, no verdict.
   - Judge the modules the crew would judge: list them with the same function the Scout uses for a
     repository's modules and test counts (read `packages/crew/src/agents/scout.ts` and
     `packages/crew/src/wiring.ts`; do not write a second module finder). Keep those that have tests
     on the base commit. Order them as the crew orders dependent modules.
   - For each module: `captureManifest` in `before` with `JAVA8_HOME`, then `challenge` in `after` with
     `JAVA17_HOME`, `oldJavaHome` and `packageBefore`, with the same options, local repository
     (`<SUNSET_HOME>/m2`) and time limits as the wiring gives them on a night, and no `proposeInputs`
     (no model is called anywhere in this script). If the crew prepares sibling modules in some way
     before it captures or challenges one (installing upstream modules, `-pl … -am`), do the same
     through the same code.
   - A module whose baseline cannot be captured (no test runs on Java 8, the build fails before the
     patch) is `not_judged` with the reason. An environment failure (`environment` checks or whatever
     the Challenger uses for "the machine's fault") is `not_judged` too, never a refusal.
   - Report, as JSON: `modules: [{ module, state: "accepted" | "refused" | "not_judged", reason?,
     refusals: [{ reason, evidence, file? }], checks: [{ name, status, detail }] }]`, evidence and
     detail cut to 300 characters and redacted, plus `accepted`, `refused`, `notJudged` counts and
     `error?`.
2. New `eval/challenge_passing.py`, small, in the style of `score.py`: `--run <id>` and optional
   `--runs-dir`. It walks the finished cells of arms A and B whose `score.passed` is 1, runs the script
   above for each one that has no `challenge.json` in its cell folder yet (so it can be stopped and
   started again), with a time limit of 45 minutes a patch, and writes
   `results/passing-patches-<run>.csv` with one row a patch: `repo, arm, modules, accepted, refused,
   not_judged, reasons` (`reasons`: the distinct refusal reasons, sorted, joined by `;`), sorted by repo
   then arm. A patch that timed out or gave `error` has `reasons` `not judged: <short text>`. Reuse the
   input checks of `run_oracle` (move them to a shared helper if that is the clean way).
3. Tests, no network and no real JDK in the unit tests: the script's parts with fake runners (accepted,
   refused, baseline cannot be captured, environment failure, patch does not apply, work folder removed
   after a failure), and pytest tests for the Python part in `eval/tests` with a stand-in for the script.
   Coverage of new TypeScript code at least 80%.
4. One paragraph in `eval/README.md` if that file exists, else none.

Do not change the Challenger or the crew's behaviour. Exporting something that exists is fine.
Run at the end: `pnpm typecheck`, `pnpm lint`, `pnpm exec vitest run eval packages/challenger`, and
`"$HOME/.cache/sunset-shift/eval-venv/bin/python" -m pytest eval -q`. If a command is refused, go on
without it and say so in the final message.
