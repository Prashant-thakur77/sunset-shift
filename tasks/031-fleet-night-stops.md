# Task 031: four fixes from a measured night on the fleet

Repository clone: the current working directory, based on main. Do not push.

A short night on three fleet repositories (spring-boot-hashids, contargo-types, enumstatemachine;
5 modules) ended after 4 minutes with every module parked and nothing merged. Each park had a
different cause, all in the crew's code. Fix all four, with a test for each that reproduces the
exact failure below.

## 1. Manifest lookup reads `runs/README.md` as an epoch (characterizer)

`candidateFiles` in `packages/crew/src/agents/characterizer.ts` lists every entry of the runs
directory and builds `<entry>/manifests/<slug>.json` for each. The runs directory holds
`README.md`, so a module whose manifest hash is already in memory from an earlier epoch fails with:

`capture_failed: ENOTDIR: not a directory, open '<repo>/runs/README.md/manifests/com.taozhugongboy_enumstatemachine-6bfa9250d4.json'`

Fix: only entries that are directories named like an epoch (`YYYY-MM-DD`; there is an `EPOCH`
pattern in `packages/crew/src/cli.ts`, reuse or share it) are candidates, and a candidate that
cannot be opened because a path part is not a directory (`ENOTDIR`) is treated like a missing file.
Test: a runs directory with `README.md`, another epoch holding the manifest, and the memory hash
set; the manifest is found and copied, no error.

## 2. A module with no test run has no `jacoco.xml` (characterizer)

`measure` in `characterizer.ts` runs JaCoCo `prepare-agent test report`. When the module has no
tests, the build succeeds but JaCoCo writes no report, and the module parks with:

`coverage_unavailable: ENOENT: no such file or directory, open '.../spring-boot-hashids/target/site/jacoco/jacoco.xml'`

Fix: when Maven exited 0 and `target/site/jacoco/jacoco.xml` does not exist (ENOENT) and no test
ran in the module (no `jacoco.exec`, or the surefire reports show 0 tests; pick what is reliable and
say which), the module's line coverage is 0. It then takes the same path as any module below
`minLineCoverage` (the Test Keeper / characterization tests), not a park. Read how the
`CoverageReport` is used downstream so 0 covered lines gives a coverage of 0, never NaN or a
division by zero. Emit a clear event (for example `coverage_zero`, reason "no test ran in the
module") and give it a plain-log line if events of that weight have one. Any other read error
stays `coverage_unavailable` as today.

## 3. A warning about the reactor's own module counted as a resolution problem (codemod)

`resolutionProblem` in `packages/crew/src/agents/codemod.ts` fails the OpenRewrite step when the
output tail contains any "unresolved" marker. On a multi-module project the plugin, running
offline, warns about the reactor's own sibling module and still works (the POMs were changed and
the build ended with BUILD SUCCESS). Measured output, run by hand on that repository:

```
[INFO] Running recipe(s)...
[WARNING] Failed to download org.yanshen.springframework:spring-boot-hashids:1.0-SNAPSHOT. Attempted URIs:
  - file://~/m2/
...
[WARNING] Changes have been made to spring-boot-hashids/pom.xml by:
...
[INFO] BUILD SUCCESS
```

`org.yanshen.springframework:spring-boot-hashids` is a module of the same reactor. Fix: a marker
line that names a `groupId:artifactId` belonging to a module of the reactor under `input.dir` (see
`readReactor` in the same area) is not a resolution problem. A marker naming any other artifact
still fails the step exactly as now. Tests: the output above with BUILD SUCCESS passes; the same
output naming an external artifact (for example `org.mockito:mockito-core:5.17.0`) still fails.

## 4. A refused shell command restarts the Migrator instead of telling it (migrator)

On contargo-types the Migrator (Tirion on Haiku) ran commands that reach outside its worktree, for
example `cd ~/.cache/sunset-shift/m2/net/bytebuddy && ls ...` and
`mvn ... test > $HOME/.sunset-test-out.txt`. Tirion runs with `--prompt-permission-mode fail-on-ask`
and `--access workspace` (keep both), so the session stopped with
`non-interactive prompt requested permission`. `packages/crew/src/agents/migrator.ts` (the
`PERMISSION_REFUSED` branch near `sandbox_retry`) then starts a fresh session, which made the same
kind of mistake, three times, and the module parked:
`environment: 3 environment retries, more than 2; Tirion's sandbox refused a permission`.

Fix, in two parts:

a. Tell it up front. In `packages/crew/src/agents/build-text.ts` add rules to the Building section:
   every read and write stays inside the worktree; the crew's Maven repository is read-only and
   needs no inspection (if a dependency is missing, name its coordinates and stop, as the section
   already says); scratch files go in the worktree's temporary directory (find the TMPDIR the crew
   gives Tirion and name that path); never redirect output to `$HOME` or `/tmp`.

b. On a permission stop, continue the same Tirion session instead of starting a new one: resume it
   (`resumeSessionId` already exists in `packages/tools/src/tirion/profile.ts`) with a short fixed
   note saying the last command was refused because it reached outside the worktree, not to run it
   again, and to keep every read and write inside the worktree. At most 2 resumes per attempt; after
   that, behave exactly as today (environment retry, then park). Every resume goes through the same
   path as other Tirion runs (journal, reservation, `TIRION_SESSION_COST_CAP_USD`, events), keyed so
   a restart after a kill resumes the same session or settles it and never runs a finished resume
   again. Emit an event for each resume (for example `tirion_permission_resume`, data `attempt`,
   `resume`) with a plain-log line such as
   `02:14 migrator: a command outside the worktree was refused; continuing the same session (1 of 2)`.
   Test with the fake Tirion the existing migrator tests use: refused, then resumed and completed,
   counts no environment retry and no attempt; refused 3 times parks as today.

## Rules

Strict TypeScript, no `any`, ES modules, tests beside the code, at least 80% line coverage on new
code. Every external write still goes through `effect()`. No network calls in tests. Do not edit
frozen tests of any target repository. If a fix needs an API you have not seen, check it in the
installed `.d.ts` files first. Record any difference from this brief in `docs/deviations.md`.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Fix four module stops found on a fleet night"`

---

# Task 031b: give Tirion a scratch folder inside the worktree

Repository clone: the current working directory. The last commit is task 031. Do not push.

Task 031 added a Building rule telling Tirion to put scratch files in `$TMPDIR`. That cannot work:
Tirion runs with `--access workspace` and `--prompt-permission-mode fail-on-ask`, and a measured
probe shows its sandbox refuses any write outside the worktree, including `mktemp` in `/tmp`
("non-interactive prompt requested permission"). So the rule would cause exactly the refusals it
was meant to stop.

Fix:

1. Add `SCRATCH_DIR = ".sunset-tmp"` beside `MAVEN_LOCAL_DIR` in `packages/core/src/paths.ts` and
   treat it everywhere `MAVEN_LOCAL_DIR` is treated as the crew's own folder inside a worktree:
   `packages/tools/src/git/worktree.ts` (added to `info/exclude`, created empty when the worktree is
   prepared), `SKIP_DIRS` in `packages/crew/src/agents/codemod.ts` and any other snapshot or diff
   that skips `.sunset-m2` (search for `MAVEN_LOCAL_DIR` and `.sunset-m2`), and the frozen-path guard
   `packages/tools/src/guard/frozen-paths.ts` (writes there are allowed). Nothing in it may ever end
   up in a patch, a pull request or a patch hash.
2. Tirion's `TMPDIR` is `<worktree>/.sunset-tmp`: set it in the environment the Tirion worker builds
   for each run (`packages/tools/src/tirion/profile.ts` passes `TMPDIR` through today; replace the
   host value with this path when the worktree is known), so `mktemp` works inside the sandbox.
3. The Building rule in `packages/crew/src/agents/build-text.ts` names that folder by its absolute
   path: scratch files go only there; never redirect output to `$HOME`, `/tmp` or any path outside
   the worktree. Drop the `tmpDir` plumbing task 031 added in `migrator.ts` if it is no longer needed.
4. Update the task 031 rows in `docs/deviations.md` to match.

Tests: the folder is excluded from git status and from the snapshot and patch hash; the guard allows
a write there and still refuses a frozen test path; the Building text names the folder; the worker
gives Tirion `TMPDIR=<worktree>/.sunset-tmp`.

Strict TypeScript, no `any`, tests beside the code, at least 80% line coverage on new code. No
network calls in tests.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass, including every test task 031 changed. Then commit with:
`git commit -m "Give Tirion a scratch folder inside the worktree"`

---

# Task 031c: give the Test Keeper the module's classes when no test ran

Repository clone: the current working directory (branch fleet-stops). Do not push.

Task 031 made a module whose build ran no test count as 0% line coverage (`noTestRan`, around line
822 of `packages/crew/src/agents/characterizer.ts`). That module then goes to the Test Keeper, but its
`CoverageReport.uncovered` is empty, so the Test Keeper prompt (around line 932) lists
`uncovered_classes` as `[]` and Tirion has nothing to aim at. Measured on the fleet: the Test Keeper
started with `uncovered: 0`.

Fix: when no test ran, fill `uncovered` from the module's own production classes: every top-level
class under `<module>/src/main/java` (fully qualified name from the package and file name), each
with `missed` set to its count of non-blank, non-comment lines or another simple, stated proxy, in
the same order rule as today (most missed first, then by name), capped by
`MAX_UNCOVERED_CLASSES` as today. Read files only; no build. A module with no production sources
keeps an empty list. The event `test_keeper_started` then reports the real count.

Tests: a module with two production classes and no test gives both names in `uncovered`, most lines
first; a module with no `src/main/java` gives an empty list; the Test Keeper prompt contains the
names.

Strict TypeScript, no `any`, tests beside the code, at least 80% line coverage on new code. No
network calls in tests.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "List a module's classes for the Test Keeper when no test ran"`

---

# Task 031d: the Test Keeper uses the night's Tirion config set

Repository clone: the current working directory (branch fleet-stops). Do not push.

The Migrator's Tirion runs pass `configSet` from `TIRION_CONFIG_SET` (see `packages/crew/src/wiring.ts`,
the `migrate` dependency and the admission). The Test Keeper's Tirion run, started from
`packages/crew/src/agents/characterizer.ts` (around line 1020, `run({...})`, wired in `wiring.ts`
under `testKeeper`), passes no `configSet`, so it runs on Tirion's default model instead of the one
the night chose. Measured on the fleet: with `TIRION_CONFIG_SET=cheap` (Haiku) and a $0.10 cap, every
Test Keeper run stopped before its first request ("session cost cap would be exceeded: $0.00 of the
$0.10 cap spent"), while Migrator runs with the same cap ran normally; on an earlier night, before
per-run caps, one Test Keeper run cost $0.715.

Fix: add an optional `configSet` to the Test Keeper context, set it in `wiring.ts` from
`TIRION_CONFIG_SET` exactly as the Migrator's is, and pass it in the `TirionTask` the Test Keeper
builds. Test: with a config set in the context, the task handed to `run` carries it; without one,
it carries none (as today).

Strict TypeScript, no `any`, tests beside the code. No network calls in tests.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit.
All must pass. Then commit with: `git commit -m "Run the Test Keeper on the night's Tirion config set"`
