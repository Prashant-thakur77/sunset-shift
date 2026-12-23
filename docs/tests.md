# Tests and proofs

Sunset Shift is tested in three places: its own code, the way it survives a crash, and the migrations it merged.
200 forced kills caused 0 repeated writes. The 62 merged migrations read back from SonarQube Cloud all
passed its gate. For the 23 merged in the long night, the old and the new code were called again after the merge,
12,046 times. The last part of this page says what all of that missed.

## The crew's own code

| Test | What it proves | Size and result | Where | Run it |
| --- | --- | --- | --- | --- |
| Unit and integration suite | Each part does what its task file asks. No network and no keys | 3,081 tests. CI runs them on every pull request | `*.test.ts` beside the code, [CI](../.github/workflows/ci.yml) | `pnpm test` |
| Coverage gate | New code is tested before it merges | SonarQube asks for 80% on new code, and the suite itself fails below 80% of lines. 92.3% on main on 23 December | [`vitest.config.ts`](../vitest.config.ts), [SonarQube Cloud](https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift) | `pnpm test:coverage` |
| Tests with real JDKs | The checks work on real Maven builds with JDK 8, 17 and 21, not only on stand-ins | 13 test files, in a CI job of their own | `*.java.test.ts`, [`challenge.java.test.ts`](../packages/challenger/src/challenge.java.test.ts) | `scripts/prime-maven.sh`, then `pnpm test:java` |
| Harness tests | The benchmark counts, scores and cuts off as written | 3 Python test files, in CI | [`eval/tests/`](../eval/tests/) | `python -m pip install -r eval/requirements-dev.txt`, then `python -m pytest -c eval/pytest.ini eval/tests` |
| Stored nights | The files of a night are the ones it wrote, and the figures follow from them | 3 nights, each with checksums | [`runs/`](../runs/README.md) | `pnpm night:stats --runs-dir runs --epoch 2026-12-22` for the figures, with `--verify` for the checksums |

The Java tests need `JAVA8_HOME`, `JAVA17_HOME` and `JAVA21_HOME`.

## Pull the plug

| Test | What it proves | Size and result | Where | Run it |
| --- | --- | --- | --- | --- |
| Judge's kill | One SIGKILL in the middle of a write, and the pull request is still opened once | Two minutes, no keys. Exit 1 if a write is repeated | [`JUDGES.md`](../JUDGES.md) | `scripts/judge-kill.sh --seed 12` |
| Chaos soak | The same, many times and at every moment | 200 kills: 67 of the whole crew, 66 of one agent, 67 of Tirion. 111 before a write, 44 during, 45 after. 0 repeated, 0 modules lost, back in 7.7 s at most | [`chaos.csv`](../results/chaos.csv) | `scripts/chaos-soak.sh --kills 20 --seed 7` |
| Control run | The soak can fail. The step that asks the remote first is turned off | 5 kills, 3 of them during a write: 3 repeated writes | [`chaos-control.csv`](../results/chaos-control.csv) | `scripts/chaos-soak.sh --kills 5 --seed 7 --without-reconcile` |

CI adds ten kills on every pull request, with the run's id as the seed. The remote and Tirion are local
stand-ins in these runs; [chaos.md](chaos.md) describes the variant against a real repository.

## Patches the Challenger has to refuse

| Test | What it proves | Size and result | Where | Run it |
| --- | --- | --- | --- | --- |
| Cheat patches | A patch cannot pass by weakening tests or by hiding a change in behaviour | 11 cheats, each refused for the reason listed, and 1 honest patch accepted | [`patches.json`](../packages/challenger/fixtures/patches.json), [table](../README.md#cheat-patches-the-challenger-refuses) | `pnpm test:java` |
| Honest patches that still break | Green tests are not enough when the program cannot run on Java 17 | 6 refusals, each first seen in a real repository. ByteBuddy 1.10.18 and Guice 3.0 are refused with their real JARs, 1.11.22 and 5.0.1 pass | [`framework-reader.java.test.ts`](../packages/challenger/src/framework-reader.java.test.ts), [`program-start.java.test.ts`](../packages/challenger/src/program-start.java.test.ts), [`challenge.images.test.ts`](../packages/challenger/src/challenge.images.test.ts), [`challenge.loader.test.ts`](../packages/challenger/src/challenge.loader.test.ts) | `pnpm test` and `pnpm test:java` |

The same Challenger judges every patch of a real run. It goes through these steps:

1. The original tests were frozen before the change. If one is gone, edited or switched off, the patch is
   refused.
2. The tests run on the new Java, and at least the same number has to run.
3. The compiled classes have to be Java 17 classes.
4. Recorded calls and random arguments go to the old and the new code, and the answers are compared. A control
   run of the old classes on Java 17 tells a change by the patch from a change by Java.
5. Small bugs are planted in the new code. If the tests catch fewer of them than before, the patch is refused.
6. The archive is built, its libraries are asked whether they work on Java 17, and the program is started on
   both versions.

For a patch Tirion wrote, the release gate then runs the repository's tests once more on the exact commit that
would be merged. SonarQube and Gitar judge the pull request on their own. The crew cannot change the
gate, and it can answer Gitar only with evidence. In the night of 22 December all of this refused 155 attempts:
72 before a pull request was opened and 83 on one ([journal](build-journal.md#fleet-night-22-december-2026-utc)).

## Against a benchmark

MigrationBench's own evaluator scores every arm, so the crew never grades itself.

| Test | What it proves | Size and result | Where | Run it |
| --- | --- | --- | --- | --- |
| First sample | How far recipes and one Tirion run get | Recipes 8 of 29, one Tirion run 11 of 29. The crew was not run on it | [`eval-heldout-1-ABD.csv`](../results/eval-heldout-1-ABD.csv) | `eval/run_all.sh --arms A,B --repeats 1 --max-usd <cap>` |
| Fresh sample | The same with the crew, on 20 repositories it had never seen | Recipes 5 of 19, one Tirion run 6 of 18, the crew 2 of 19 | [`eval-fresh-3-ABD.csv`](../results/eval-fresh-3-ABD.csv) | `eval/run_all.sh --arms A,B,D --repeats 1 --max-usd <cap> --sample fresh --seed 3` |
| Passing patches | Whether a patch the benchmark accepts also works | 11 patches, 7 could be judged: 3 accepted, 2 rightly refused, 2 false alarms | [`passing-patches-fresh-3-ABD.csv`](../results/passing-patches-fresh-3-ABD.csv), [plan](plans/passing-patches.md) | `python eval/challenge_passing.py --run <run id>`, after the arms ran |

The crew finishes the fewest, and the [README](../README.md#measuring-it) says where the other 17 stopped. The
last row is the reason it asks for more. Both patches for `simulator-google-sheets` have a green build and lose
no test, and the application stops at its start on Java 17. The two false alarms are `ph-css`, where Java itself
writes one value differently.

The evaluator needs Docker, and arms B and D cost money.

## On the merged migrations

| Test | What it proves | Size and result | Where | Run it |
| --- | --- | --- | --- | --- |
| Recheck | The merged code on Java 17 answers like the old code on Java 8 | 23 repositories, 12,046 calls | [`recheck.csv`](../results/recheck.csv) | `pnpm sunset recheck <owner/name> --base <sha> --head <sha>` |
| Program start | Programs that start on Java 8 start on Java 17 | The runnable programs of every migration merged by [#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141): each that starts on 8 starts on 17. The old build of `spring-boot-helloWorld` could not be made again | [journal, #141](build-journal.md) | No single command. The Challenger does it for each new patch |
| SonarQube on the pull requests | The new lines are clean | 62 pull requests, gate passed on 62. 1,046 new lines, 0 new issues, 0 new security hotspots | [`merged-sonar.csv`](../results/merged-sonar.csv) | No command. Read from SonarQube Cloud, one row per pull request |
| Old and new side by side | The program does its real job as before | Most merge requests since the night of 22 December, see below | [Who approves](build-journal.md#who-approves) | By hand |

### Recheck after the merge

19 of the 23 repositories give the same answers. Two have no method the check can call. Two differ. In
`iyzico-kafka-demo`, two methods that build Kafka objects throw when no broker address is set, and in the
running services Spring sets it. In `ph-css`, a length that is not a number is written as `NaNch`, which the old
classes do on Java 17 as well.

### Side by side, by hand

These comparisons were made by the coding assistant named in the README, for the owner, outside the crew, before
a merge was approved:

- [para#1](https://github.com/sunset-shift-fleet/para/pull/1): 299 requests to the old and the new server, same
  answers.
- [ph-css#1](https://github.com/sunset-shift-fleet/ph-css/pull/1): 524 stylesheets and 198,517 visitor calls,
  all the same.
- [cryptid-java#1](https://github.com/sunset-shift-fleet/cryptid-java/pull/1): text encrypted by the old build
  was decrypted by the new one, and the other way round.
- [iyzico-kafka-demo#1](https://github.com/sunset-shift-fleet/iyzico-kafka-demo/pull/1): three payments went
  through a real Kafka broker. One difference was found and accepted: an error answer lists fewer details.
- [kafka-connect-jdbc-sink#1](https://github.com/sunset-shift-fleet/kafka-connect-jdbc-sink/pull/1): 500 records
  written into PostgreSQL by each version, same table and same rows.

## What the tests missed

On the night of 22 December, 11 patches passed SonarQube, Gitar, the frozen tests and the behaviour check, and
were broken. Starting the programs by hand showed it, and none of the 11 was merged in that state. What came out
of them and of the day after:

| What was missed | First seen in | Added after |
| --- | --- | --- |
| A Spring or ByteBuddy that cannot read Java 17 classes | `fleetman-webapp`, `jot` | The crew asks the project's own library ([#131](https://github.com/Prashant-thakur77/sunset-shift/pull/131)) |
| The behaviour check compared a parent without classes | 15 merged repositories | Every module is compared, and 0 calls is not a pass ([#132](https://github.com/Prashant-thakur77/sunset-shift/pull/132)) |
| No test starts the program | `BootNettyRpc`, `jaxxy` | The finished archive is started on both versions ([#135](https://github.com/Prashant-thakur77/sunset-shift/pull/135)) |
| Tests that pass only in a class loader the patch chose | `fror-common` | Such a setting is refused ([#135](https://github.com/Prashant-thakur77/sunset-shift/pull/135)) |
| A Dockerfile that cannot build | `ratel` | Every `FROM` line is read ([#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141)) |

Two of these checks were then tried on what had already been merged. The image check found an old Java in
`fleetman-webapp` and `para`, and both are repaired. The programs of the merged migrations were started too, and
each that starts on Java 8 starts on 17. `blog-2014-12-06-mock-spring-bean` does so only with one JVM option, which
its patch had given to the tests alone.

Some gaps are still open. A program that needs a database stops at the same place on both versions, so its start
is reported as not checked. The behaviour check calls only methods it can reach with arguments it can make up.
And the crew runs the tests of the default build: on
[simulator-google-sheets#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) 24 integration
tests were skipped there, all 24 failed on Java 17, and only Gitar's review held the patch back.
