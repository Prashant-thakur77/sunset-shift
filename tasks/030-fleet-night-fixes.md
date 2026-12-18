# Task 030: fix what the first live night on the fleet showed

Repository clone: the current working directory, branch `night-fixes`. Do not push.

A smoke night ran the crew on real fleet repositories (`sunset-shift-fleet/*`, Java 8 to 17, Tirion on
Claude Haiku 5.5). Scout, Characterizer, codemod, Migrator, Challenger and Clerk all ran, but every
module ended "waiting for a person" for the reasons below. Fix each one, with tests beside the code.
Read the code named here first; check any Omega or Tirion API in the installed `.d.ts` files or
`vendor-docs/` before using it, and record any mismatch in `docs/deviations.md`.

1. Tirion builds against the wrong Maven repository and asks for the network.
   Tirion runs with no network. The crew's own builds (`runMaven` in `packages/challenger/src/maven.ts`,
   `-Dmaven.repo.local=<SUNSET_HOME>/m2`) fill `<SUNSET_HOME>/m2`, but the Migrator's task file
   (`packages/crew/src/agents/migrator.ts`, the prompt it writes as `attempt-N.md`) says nothing about
   building, so Tirion ran `./mvnw -q test` and `mvn -q test` against `~/.m2`, found nothing, and its
   sandbox stopped it with "non-interactive prompt requested permission". The Test Keeper hit the same.
   - Tell Tirion in the Migrator's and the Test Keeper's task text how to build: `mvn -o -B
     -Dmaven.repo.local=<that path>` with the JDK of the pack's target, never the Maven wrapper, and that
     the network is closed on purpose. Check how the Tirion profile (`packages/tools/src/tirion/profile.ts`)
     exposes paths outside the worktree, so the path is readable inside the sandbox; if it cannot be made
     readable without widening the sandbox, record that in `docs/deviations.md` and say so in the task text.
   - Tell Tirion: if the fix needs a dependency or plugin that is not in that repository, change the build
     file anyway, say which coordinates are missing in its final text, and stop. The crew downloads them.
   - After an attempt whose patch changes any `pom.xml` (compare with the module's base), the crew resolves
     the dependencies itself, outside Tirion, with network, through `runMaven` (its allow-listed
     environment, time limit and local repository): `dependency:go-offline` on the worktree, under the
     pack's target JDK. Emit `dependencies_resolved` or `dependencies_unresolved` with the count of
     artifacts and the first error line (redacted). Tirion keeps no network at any point.
   - An attempt that ended because Tirion's sandbox refused a permission (its evidence holds
     "non-interactive prompt requested permission") is an environment failure, not the module's: resolve
     dependencies as above and retry, counted against `maxEnvironmentRetries` like the Challenger's
     environment failures. It must not end as `same_patch`. Today `migrator.ts` (around line 590) parks
     it as `same_patch: attempt 2 gave the patch of attempt 1`.
   Tests: the task text names the offline command and the path; a patch that changes `pom.xml` triggers one
   resolution before the Challenger; a permission-refused attempt becomes an environment retry and then
   parks with an `environment:` reason after the limit; a real repeated patch still parks as `same_patch`.

2. A parent POM is parked for missing coverage.
   On `sunset-shift-fleet/TLVCodec` the module `com.dream.codec:tlv-parent` (packaging `pom`, no code)
   was parked with `coverage_unavailable: ENOENT ... target/site/jacoco/jacoco.xml`, and every module that
   depends on it was parked with it. A module with packaging `pom` has no code to cover: the Characterizer
   records coverage as not applicable for it (an event says so) and the coverage floor does not apply.
   Its own checks still run. Test with a two-module fixture whose parent has packaging `pom`.

3. The night process does not exit when the night ends.
   `pnpm sunset night` prints its summary line (`night <epoch>: no_work; merged 0, ...`) and then stays
   alive: something keeps the event loop open (`cli.ts` sets `process.exitCode` and returns). Find what
   stays open (stores, timers, Omega app, chat clients, the dashboard) and close it when the night ends.
   As a last guard, after `main` resolves and stdout and stderr are flushed, exit with the code. A test
   runs the CLI's night against stand-ins and checks that the process exits within a few seconds.

4. The plain night log prints each parked module twice.
   `runs/<epoch>/night-shift.log` shows the same "waiting for a person: ..." line from the Migrator's
   `module_parked` and again from the pipeline's. Print it once. Keep both events in `events.jsonl`.

5. Configuration for the fleet, as a second commit.
   - `config/roster.yml`: replace `repos: []` with these 29 entries, keeping the comment block above:

```yaml
repos:
  - repo: sunset-shift-fleet/es6draft
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/sqlMask
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/nalu
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/vertx-maven-plugin
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/ratel
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/apollo
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/armor
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/babbler
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/mesos-rxjava
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/cryptid-java
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/enumstatemachine
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/jdbcTemplatePlus
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/fleetman-webapp
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/excel-streaming-reader
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/jot
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/spring-boot-hashids
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/qute
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/fhnw-verneauth
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/blazingcache
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/My-Column
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/jaxxy
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/TLVCodec
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/contargo-types
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/tool
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/jexpr
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/a-vaadin-helper
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/springmvc-mustache
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/as2-peppol
    packs: [java17]
    branch: sunset-base
  - repo: sunset-shift-fleet/javasist-demo
    packs: [java17]
    branch: sunset-base
```

   - `config/nightly.json`: `maxModulesPerNight` 120, so a night covers the fleet and the window bounds it.
   - Leave `config/budget.json` as it is: the caps come from the environment.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit. All
must pass, and new code keeps at least 80% line coverage.

Commit the fixes with: `git commit -m "Resolve dependencies for the Migrator outside the sandbox and end the process with the night"`
Then commit item 5 with: `git commit -m "Point the roster at the fleet and let the window bound a night"`

---

Follow-up brief, run as `t030b` after a measurement inside the sandbox:

# Let Tirion build offline without writing outside its worktree

Repository clone: the current working directory, branch `night-fixes`. Do not push.

The "Building" text in `packages/crew/src/agents/build-text.ts` tells Tirion to run
`mvn -o -B -Dmaven.repo.local=<SUNSET_HOME>/m2 test`. Measured on this machine with Tirion 0.5 under the
same flags the crew uses (`--access workspace`, `--prompt-permission-mode fail-on-ask`):

- Reading `<SUNSET_HOME>/m2` from inside the sandbox works (`ls` of a directory in it succeeded).
- That command fails: Maven writes into its local repository even offline, so Tirion stops with
  "non-interactive prompt requested permission ... `allow = ["Edit(<SUNSET_HOME>/m2)"]`".
- This works, with no prompt, and compiled a probe project:
  `mvn -q -o -B -Dmaven.repo.local=.m2 -Dmaven.repo.local.tail=<SUNSET_HOME>/m2 compile`.
  Maven 3.9+ reads artifacts from the tail repository without writing to it and writes only to the
  first repository, which stayed at 8 KB inside the worktree. The installed Maven is 3.10.3.

Change it so:

1. The command in the task text is
   `mvn -o -B -Dmaven.repo.local=<worktree>/.sunset-m2 -Dmaven.repo.local.tail=<SUNSET_HOME>/m2 test`
   (an absolute path for both). Drop the sentence about the repository maybe being unreadable; keep the
   rest (no wrapper, no `~/.m2`, network closed on purpose, name missing coordinates and stop).
2. `.sunset-m2/` never becomes part of a patch: the crew adds it to the worktree's `.git/info/exclude`
   before Tirion starts, the patch hash and every diff the crew takes ignore it, and the frozen-path
   hooks allow writes under it. Check where worktrees are created and where patches are taken
   (`packages/crew/src/agents/migrator.ts`, the Test Keeper, and any shared worktree helper).
3. Update the row "Tirion reads the crew's Maven repository" in `docs/deviations.md` with what was
   measured above.

Tests: the task text holds both repository flags with absolute paths; a worktree prepared by the crew
excludes `.sunset-m2/`; a file written under `.sunset-m2/` does not change the patch hash.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit. All
must pass.

Commit with: `git commit -m "Build offline in Tirion with the crew's Maven repository as a read-only tail"`

---

Follow-up brief, run as `t030c` after the second smoke run:

# Make the Tirion spending cap hard, and fix a Java test parser failure

Repository clone: the current working directory, branch `night-fixes`. Do not push.

A smoke night on this branch (cap $0.80, Tirion on Claude Haiku 5.5) ended with
`budget_stop ... spentUsd 0.940067, capUsd 0.8`: over its hard cap. Two causes, then a parser bug.

1. A Tirion run can spend far past its reservation.
   The Test Keeper's run reserved `maxUsd 0.066667` and settled `usd 0.715002` (not estimated). The
   reservation is only booked; nothing tells Tirion to stop. Tirion 0.5 has a per-session cap:
   `limits.session_cost_cap_usd`, also read from the environment variable `TIRION_SESSION_COST_CAP_USD`
   ("Stop any request to the model that could take spending past this cap"; a workspace may only lower
   it). Confirm the name in `tirion config explain limits.session_cost_cap_usd` if Tirion is reachable,
   or take it as given here.
   - Every Tirion run the crew starts (Migrator, Test Keeper, the admission trial, arm B of the
     evaluation, anything through `runTirion` in `packages/tools/src/tirion/worker.ts` and the admission
     in `packages/tools/src/delegated/admission.ts`) gets `TIRION_SESSION_COST_CAP_USD` set to that run's
     `maxUsd`, passed by name through the worker's environment allow-list (`WORKER_ENV_NAMES` and the
     profile's env list). A resumed session gets what is left of its reservation.
   - A run that Tirion stopped at the cap is an outcome of its own (`cost_cap`), recorded with its cost,
     counted as a failed attempt of the module (not an environment retry), and named in the plain log.
     Check the installed Tirion stream format in `vendor-docs/` or the fixtures in
     `packages/tools/src/tirion/fixtures/` for how a cap stop is reported; record any guess in
     `docs/deviations.md`.
   - Tests: the cap variable is set to `maxUsd` for each kind of run; a cap stop maps to `cost_cap`.

2. The admission trial was charged as an estimate.
   The night's first budget check already showed `spentUsd 0.225065` before any module ran. Check
   `trialCostUsd` in `admission.ts`: when Tirion's session record gives the real cost, settle with it;
   only fall back to `maxUsd` when no cost can be read, and say so in the event. Test both.

3. The Characterizer could not read a valid JUnit 4 test file.
   `sunset-shift-fleet/contargo-types` was parked with `capture_failed: cannot capture:
   src/test/java/net/contargo/types/contactinfo/validation/ExternalUserContactInfoCompletenessValidatorTest.java:21
   unbalanced brackets`, thrown by `matchPairs` in `packages/challenger/src/java-source.ts`. The file
   compiles and its tests pass on JDK 8 and 17. A copy is at
   `$SUNSET_HOME/scratch/contargo-test.java` (read it, do not copy it into the
   repository: it belongs to another project). Find which token the tokenizer gets wrong there (string
   literals of digits such as `"0156272364623"`, an empty string `""`, a call split over two lines, or
   something else), fix it, and add a test with a short fixture you write yourself that shows the same
   pattern.

Run `pnpm typecheck`, `pnpm lint` and the whole `pnpm test` once, as the last step after every edit. All
must pass, and new code keeps at least 80% line coverage.

Commit with: `git commit -m "Cap each Tirion run at its reservation and read the real admission cost"`
and the parser fix separately with: `git commit -m "Parse Java test files with digit-only string literals"`
(adjust the second message to say what was actually wrong).
