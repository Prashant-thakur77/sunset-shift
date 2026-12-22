# Sunrise report 2026-12-21

Good morning. While you slept (22:01 to 04:46 UTC), nothing was merged, and 3 things went wrong, see below.

**Verdict: nothing is ready to merge; 1 approval would let 1 module go on, and 52 more things need you.**

Nothing merged on 2026-12-21: 1 module refused, 106 parked, 7 skipped; the Challenger refused 7 attempts, then the modules parked.

## Needs you

- **Waiting for your approval (1)**: These changes wait for a person to approve them before the crew goes on. To act: `approve it in the chat message or on the dashboard`
  - blog-2014-12-06-mock-spring-bean mock-spring-bean: merge needs a person (first\_merge): review <https://github.com/sunset-shift-fleet/blog-2014-12-06-mock-spring-bean/pull/1>, SonarQube gate passed, Gitar approved; waited 5 h 40 min
    - Approve: <https://night.prashantthakur.dev/>
- **Waiting for a module it depends on (1)**: The module waits for another module that did not finish. Deal with that module first. To act: `pnpm sunset status --epoch 2026-12-21`
  - dkpro-jwpl: dependency org.dkpro.jwpl:dkpro-jwpl-build waiting; blocks 10; waited 5 h 39 min
- **Old code does not build or test on the old JDK (6)**: The crew could not record how the code behaves before the move, so it changed nothing. Make the module build and run its tests on the old JDK, then run the night again. To act: `pnpm sunset status --epoch 2026-12-21`
  - nalu nalu-parent: cannot capture: no test ran on the old JDK; blocks 8; waited 8 min
  - neba io.neba.neba-parent: cannot capture: no test ran on the old JDK; blocks 5; waited 37 min
  - keti acs: cannot capture: no test ran on the old JDK; blocks 3; waited 5 h 53 min
  - simple-json-rpc: cannot capture: no test ran on the old JDK; blocks 3; waited 38 min
  - SansOrm sansorm: cannot capture: tests hidden by skipTests in pom.xml; waited 6 h 32 min
  - a-vaadin-helper: fetch failed; waited 5 h 43 min
- **Ran out of attempts (11)**: The module used every attempt without passing the checks. Read the last refusal and decide whether to try again or move it by hand. To act: `pnpm sunset status --epoch 2026-12-21`
  - myoss-starter-projects: 3 of 3 attempts made; blocks 6; waited 36 min
  - jdbcTemplatePlus fastdao-parent: 3 of 3 attempts made; blocks 3; waited 4 h 7 min
  - cryptid-java cryptid-core: 3 of 3 attempts made; blocks 2; waited less than a minute
  - mvp4g2 mvp4g2-parent: 3 of 3 attempts made; blocks 2; waited 5 h 28 min
  - Just-Evaluator just-el: 3 of 3 attempts made; waited 6 h 33 min
  - config-server: 3 of 3 attempts made; waited 4 h 47 min
  - kotlin-aspectj-maven-example kotlin-aspectj-example: 3 of 3 attempts made; waited 2 h 17 min
  - oauth2-with-jira: 3 of 3 attempts made; waited 1 h 47 min
  - pheno4j db: 3 of 3 attempts made; waited 6 h 11 min
  - spring-boot-helloWorld spring-boot-helloworld: 3 of 3 attempts made; waited 5 h 39 min
  - spring-data-ebean: 3 of 3 attempts made; waited 6 h 22 min
- **Other causes (6)**: To act: `pnpm sunset status --epoch 2026-12-21`
  - adaptive-alerting: the codemod changed 85 test file(s); with them restored the module does not compile; blocks 5; waited 37 min
  - lsql lsql-parent: codemod step upgrade-to-java17 failed: exited with 1; end of Maven's output: OR\] \[ERROR\] To see the full stack trace of the errors, re-run Maven with the -e…; blocks 4; waited 8 min
  - copybook4java: codemod step upgrade-to-java17 failed: exited with 1; end of Maven's output: ee the full stack trace of the errors, re-run Maven with the -e switch. \[ERROR\]…; blocks 2; waited 5 h 53 min
  - copybook4java copybook4java-parent: codemod step upgrade-to-java17 failed: exited with 1; end of Maven's output: ee the full stack trace of the errors, re-run Maven with the -e switch. \[ERROR\]…; waited 5 h 53 min
  - es6draft: awaiting merge of test pull request 1; waited 6 h 28 min
  - fleetman-webapp fleetman: awaiting merge of test pull request 1; waited 2 h 18 min
- **Tests could not be kept working (20)**: The Test-keeper could not make the module's tests pass after the move. Read the failing tests in the attempt's log and fix them or the change. To act: `pnpm sunset status --epoch 2026-12-21`
  - Emoticon xw: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 3 h 18 min
  - InterSensorService: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 3 h 8 min
  - My-Column: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 2 h 58 min
  - Novel-Reader novel-front: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 2 h 48 min
  - aws-device-farm-jenkins-plugin aws-device-farm: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 4 h 48 min
  - buycycle: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 2 h 38 min
  - chemicaltagger chemicalTagger: test-keeper ended failed: exit 0 with no change in the worktree; waited 6 h 31 min
  - dropwizard-elasticsearch: test-keeper ended failed: tirion: session sess\_09a472b66a33d19c warning: stopped early because the model did not produce a usable result after retrying.…; waited 6 h 9 min
  - fan-forge-backend: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 4 h 17 min
  - file-manage hs-edu: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 2 h 28 min
  - get-kanban-simulation: test-keeper ended failed: tirion: session sess\_a6419917ae969616 error: non-interactive prompt requested permission; this permission needs an explicit…; waited 6 h 27 min
  - jacocoxmlparser: test-keeper ended failed: tirion: session sess\_cd0c5cb0ca26b26c error: non-interactive prompt requested permission; this permission needs an explicit…; waited 5 h 53 min
  - jpmcli biz.aQute.jpm.run: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 3 h 38 min
  - signer: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 1 h 18 min
  - spring-cloud-config-server-jwt: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 1 h 8 min
  - spring-google-openidconnect: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 5 h 38 min
  - spring-graphql-sample: test-keeper ended failed: tirion: session sess\_f46f3fa302c2431a error: non-interactive prompt requested permission; this permission needs an explicit…; waited 5 h 45 min
  - spring-kafka-processor sports-feed-processor-service: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 3 h 28 min
  - springboot-security-simple-jwt spring-security-simple-jwt: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 58 min
  - tikvclient tikv-client: test-keeper ended failed: worker error: The subagent-sessions store at \<local path\> is encrypted with a different store key than this process has…; waited 48 min
- **A step failed with an error (3)**: A step stopped on an error, often from a service such as GitHub. Read the error, fix its cause and run the night again. To act: `pnpm sunset status --epoch 2026-12-21`
  - Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito unit-testing: the checks changed the patch: what was checked is not what would be merged; waited 6 h 16 min
  - jcommander-spring-boot-starter: GitHub POST \<local path\> answered HTTP 403; waited 5 h 50 min
  - kafka-connect-jdbc-sink: git checkout failed: error: pathspec 'src/test/resources/mockito-extensions/org.mockito.plugins.MockMaker' did not match any file(s) known to git; waited 6 h 1 min
- **Stopped at the cost cap for one run (4)**: The role's Tirion run reached its per-run cost cap, which is the repository budget divided by attempts × 2. Raise REPO\_BUDGET\_USD or leave it for the next night. To act: `pnpm sunset status --epoch 2026-12-21`
  - iw1819: Test-keeper, $0.41 of the $0.67 cap; waited 5 h 48 min
  - jabci: Test-keeper, $0.44 of the $0.67 cap; waited 5 h 46 min
  - kafka-sink-connector sink-connector: Test-keeper, $0.42 of the $0.67 cap; waited 5 h 59 min
  - xgossip: Test-keeper, $0.40 of the $0.67 cap; waited 6 h 19 min
- **tests\_failed (1)**: To act: `pnpm sunset status --epoch 2026-12-21`
  - xsync: the new tests fail on the old JDK: Tests run: 8, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 14.269 s \<\<\< FAILURE! - in com.antkorwin.xsync.XSyncTest; waited 6 h 40 min

## Skipped

- **Other (7)**
  - contargo-types: unchanged: the patch is empty
  - cryptid-java cryptid-parent: unchanged: the patch is empty
  - enumstatemachine: unchanged: the patch is empty
  - excel-streaming-reader xlsx-streamer: unchanged: the patch is empty
  - fhnw-verneauth verneauth-app: unchanged: the patch is empty
  - javasist-demo javasistdemo: unchanged: the patch is empty
  - liquibase-linter: unchanged: the patch is empty

## The night in five lines

- 22:01  controller     night 2026-12-21 started: 100 repositories, 529 modules queued, cap $40.00
- 22:11  challenger     sunset-shift-fleet/Just-Evaluator com.lfkdsk:just-el: refused
- 22:12  migrator       a command outside the worktree was refused; continuing the same session (1 of 2)
- 22:20  migrator       a command outside the worktree was refused; continuing the same session (1 of 2)
- 04:46  controller     night ended: 0 merged, 1 refused, 106 waiting for a person; spent $32.51 of $40.00

## Merged

- Nothing was merged.

## Pull requests

| Module | Pull request | Checks | Usage |
| --- | --- | --- | --- |
| sunset-shift-fleet/es6draft/com.github.anba:es6draft | 1 | SonarQube not known, Gitar not known, Frozen oracle not known, Behaviour not known, Release gate not known, Person not known | Tirion: cost not recorded; tokens not recorded. |

## Caught

- **refused** sunset-shift-fleet/spring-data-ebean/io.github.hexagonframework.data:spring-data-ebean, attempt 2: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/pheno4j/com.graph:db, attempt 2: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/pheno4j/com.graph:db, attempt 3: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/kafka-connect-jdbc-sink/com.ibm.eventstreams.connect:kafka-connect-jdbc-sink: caught by Challenger: test\_file\_changed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/kafka-connect-jdbc-sink/com.ibm.eventstreams.connect:kafka-connect-jdbc-sink, attempt 1: caught by Challenger: test\_file\_changed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/jcommander-spring-boot-starter/com.madden-abbott:jcommander-spring-boot-starter, attempt 1: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/cryptid-java/cryptid:cryptid-core: caught by Challenger: test\_count\_dropped, test\_file\_changed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/zainabed-spring-security-jwt/com.zainabed.spring:zainabed-spring-security-jwt: caught by gitar\_blocking. gitar\_blocking: verdict: Changes requested; gitar\_blocking: Bug: Library bytecode now requires Java 17 and Boot 2.7 for consumers The diff is in the local report.html.

## What went wrong

- 1 module ended refused: sunset-shift-fleet/zainabed-spring-security-jwt/com.zainabed.spring:zainabed-spring-security-jwt (gitar\_blocking).
- 106 modules parked, from 53 causes that need you, see Needs you.
- vortex did not run: Vortex is not enabled for this SonarQube organization
- Weakest result of the night: Most expensive refusal: sunset-shift-fleet/zainabed-spring-security-jwt/com.zainabed.spring:zainabed-spring-security-jwt (gitar\_blocking), $0.

## Not configured

- Not run, no key set (FI\_API\_KEY, FI\_SECRET\_KEY): task\_completion, function\_calling.

## Progress against end of life

- **Java 8 → 17**: 0 of 538 modules done (0%) ▱▱▱▱▱▱▱▱▱▱
  - Java 8 (Oracle Premier Support) ended 2022-03-31, 1,726 days ago. Source: <https://www.oracle.com/java/technologies/java-se-support-roadmap.html>

## Cost

- Spent $32.51, against a cap of $40.00. Nothing was merged, so there is no cost per merged module.
- Budget pacing held the night for 5 h 10 min.
- The night before (2026-12-20) spent $2.97.
- Tokens: 3.0M input, 47K output (Tirion)

Next night: 22:00 UTC, cap $40.00.
