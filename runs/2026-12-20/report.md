# Sunrise report 2026-12-20

Good morning. While you slept (17:50 to 00:14 UTC), nothing was merged, and 2 things went wrong, see below.

**Verdict: nothing is ready to merge; 40 things need you, see below.**

Nothing merged on 2026-12-20: 0 modules refused (1 attempt refused by the Challenger, then parked), 112 parked, 8 skipped.

## Needs you

- sunset-shift-fleet/dkpro-jwpl/org.dkpro.jwpl:dkpro-jwpl (parked): dependency org.dkpro.jwpl:dkpro-jwpl-build waiting. Blocks 10 modules: dkpro-jwpl-api, dkpro-jwpl-build, dkpro-jwpl-datamachine, dkpro-jwpl-mwdumper, dkpro-jwpl-parser, dkpro-jwpl-revisionmachine, dkpro-jwpl-timemachine, dkpro-jwpl-t… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/nalu/io.github.nalukit:nalu-parent (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: -plugin-domino-v2 .............................. SKIPPED \[INFO\] nalu-plugin-elemental2 ............................. SKIPPED \[INFO\] nalu-plugin-elemento .… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/myoss-starter-projects/app.myoss.cloud.boot:myoss-starter-projects (parked): same\_patch: attempt 3 gave the patch of attempt 2. Blocks 6 modules: myoss-starter-apm, myoss-starter-cache, myoss-starter-core, myoss-starter-web, myoss-starter-webflux, myoss-starter-webmvc. Waiting 1 … `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/adaptive-alerting/com.expedia.adaptivealerting:adaptive-alerting (parked): same\_patch: attempt 2 gave the patch of attempt 1. Blocks 5 modules: adaptive-alerting-anomdetect, adaptive-alerting-kafka, adaptive-alerting-metrics, adaptive-alerting-modelservice, adaptive-alerting-repo… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/blazingcache/org.blazingcache:blazingcache (parked): capture\_failed: cannot capture: Maven timed out on the old JDK. Blocks 5 modules: blazingcache-core, blazingcache-jcache, blazingcache-services, blazingcache-website, blazingcache-website-skin. Waiting 5 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/dust/se.l4.dust:dust-base (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: NFO\] ------------------------------------------------------------------------ \[INFO\] Reactor Summary for Dust 0.5-SNAPSHOT: \[INFO\] \[INFO\] dust-core ...............… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/neba/io.neba:io.neba.neba-parent (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: .................................... SKIPPED \[INFO\] NEBA core .......................................... SKIPPED \[INFO\] NEBA spring integration ............… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/jexpr/io.github.whilein:jexpr (parked): manifest\_tampered: manifest file is missing; memory holds hash f9f8753eb7169679a1486e15b7ed5f4c354b35dbc957888a341cbe5c70c451ed. Blocks 4 modules: jexpr-api, jexpr-compiler, jexpr-core, jexpr-tools. Waiting 35 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/lsql/com.w11k.lsql:lsql-parent (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: ----------------------------------- \[INFO\] Reactor Summary for lsql-parent 0.36.2: \[INFO\] \[INFO\] lsql-guice ......................................... SKIPPED … `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/TLVCodec/com.dream.codec:tlv-parent (parked): error: GitHub POST \<local path\> answered HTTP 422. Blocks 3 modules: tlv, tlv-spring, tlv-spring-boot-starter. Waiting 5 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/cryptid-java/cryptid:cryptid-parent (parked): manifest\_tampered: manifest file is missing; memory holds hash b965066016998d5b07c994ff5bd905d9ccdce7521dd47990f1ebf3a32816c945. Blocks 3 modules: coverage, cryptid-cli, cryptid-core. Waiting 5 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/jdbcTemplatePlus/io.github.skycloud-cn:fastdao-parent (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: lugin.version' for org.apache.maven.plugins:maven-compiler-plugin is missing. &#64; line 15, column 21 \[ERROR\] 'dependencies.dependency.(gr… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/keti/org.eclipse.keti:acs (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: on:jackson-bom:pom:2.12.7.1 in central (https://repo.maven.apache.org/maven2) &#64; org.springframework.boot:spring-boot-dependencies:1.5.3.RELEASE, \<local path\> `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/simple-json-rpc/com.github.arteam:simple-json-rpc (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: target/classes \[INFO\] ------------------------------------------------------------------------ \[INFO\] Reactor Summary for simple-json-rpc 1… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/copybook4java/dk.nversion:copybook4java (parked): same\_patch: attempt 2 gave the patch of attempt 1. Blocks 2 modules: copybook4java-codegen-maven-plugin, copybook4java-codegen-maven-test. Waiting 1 h 41 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/mvp4g2/com.github.mvp4g:mvp4g2-parent (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: Picked up JAVA\_TOOL\_OPTIONS: -Djava.io.tmpdir="\<local path\>" \[INFO\] Scanning for projects... \[E… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/spring-boot-hashids/org.yanshen.springframework:spring-boot-hashids (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_dd1606ee6574b0ae error: session cost cap would be exceeded: $0.11 of t… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/Just-Evaluator/com.lfkdsk:just-el (parked): same\_patch: attempt 2 gave the patch of attempt 1. Waiting 2 h 2 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito/com.in28minutes.unittesting:unit-testing (parked): same\_patch: attempt 2 gave the patch of attempt 1. Waiting 1 h 28 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/SansOrm/com.zaxxer:sansorm (parked): capture\_failed: cannot capture: tests hidden by skipTests in pom.xml. Waiting 2 h 2 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/apollo/com.spotify:apollo-bom (parked): capture\_failed: cannot capture: no test ran on the old JDK; end of Maven output: to restore the legacy weakest-wins merge \[WARNING\] Ignoring checksum policy 'warn' contributed by repository codehaus.snapshots (http://snapshots.repository.co… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/apollo/com.spotify:apollo-parent (parked): error: GitHub POST \<local path\> answered HTTP 422. Waiting less than a minute. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/chemicaltagger/uk.ac.cam.ch.wwmm:chemicalTagger (parked): test\_keeper\_failed: test-keeper ended failed: exit 0 with no change in the worktree. Waiting 2 h 0 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/contargo-types/net.contargo:contargo-types (parked): error: GitHub POST \<local path\> answered HTTP 422. Waiting 2 h 12 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/copybook4java/dk.nversion:copybook4java-parent (parked): same\_patch: attempt 2 gave the patch of attempt 1. Waiting 1 h 40 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/dropwizard-elasticsearch/io.dropwizard.modules:dropwizard-elasticsearch (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_ade81a511188ddbe error: session cost cap would be exceeded: $0.12 … `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/enumstatemachine/com.taozhugongboy:enumstatemachine (parked): error: GitHub POST \<local path\> answered HTTP 422. Waiting 2 h 11 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/es6draft/com.github.anba:es6draft (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_329600f25d267390 error: session cost cap would be exceeded: $0.10 of the $0.20 cap spent · the next step… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/excel-streaming-reader/com.monitorjbl:xlsx-streamer (parked): error: GitHub POST \<local path\> answered HTTP 422. Waiting 1 h 43 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/fhnw-verneauth/ch.fhnw.imvs:verneauth-app (parked): error: GitHub POST \<local path\> answered HTTP 422. Waiting 35 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/get-kanban-simulation/uk.org.grant:get-kanban-simulation (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_8707984ce92483ee error: session cost cap would be exceeded: $0.11 of the $0.20 ca… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/kafka-connect-jdbc-sink/com.ibm.eventstreams.connect:kafka-connect-jdbc-sink (parked): same\_patch: attempt 3 gave the patch of attempt 2. Waiting 39 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/kafka-sink-connector/sh.batch.kafka:sink-connector (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_ccfcff1fff4c76ef error: session cost cap would be exceeded: $0.12 of the $0.20 cap spen… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/liquibase-linter/com.whiteclarkegroup:liquibase-linter (parked): error: GitHub POST \<local path\> answered HTTP 422. Waiting 1 h 56 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/pheno4j/com.graph:db (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_940d77975bce32ed error: session cost cap would be exceeded: $0.09 of the $0.20 cap spent · the next step could go pas… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/spring-boot-hashids/org.yanshen.springframework:springframework (parked): attempt\_limit: 3 of 3 attempts made. Waiting 2 h 8 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/spring-data-ebean/io.github.hexagonframework.data:spring-data-ebean (parked): same\_patch: attempt 2 gave the patch of attempt 1. Waiting 1 h 45 min. To act: `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/xgossip/in.xnnyygn.xgossip:xgossip (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_d183021cf9acee70 error: session cost cap would be exceeded: $0.14 of the $0.20 cap spent · the next ste… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/xsync/com.antkorwin:xsync (parked): test\_keeper\_failed: test-keeper ended cost\_cap: Tirion stopped at the session cost cap of this run (cost\_cap). tirion: session sess\_735395b97cfc87a2 error: session cost cap would be exceeded: $0.14 of the $0.20 cap spent · the next step could g… `pnpm sunset status --epoch 2026-12-20`
- sunset-shift-fleet/zainabed-spring-security-jwt/com.zainabed.spring:zainabed-spring-security-jwt (parked): same\_patch: attempt 2 gave the patch of attempt 1. Waiting 36 min. To act: `pnpm sunset status --epoch 2026-12-20`

## Skipped

- sunset-shift-fleet/OpenBooth/org.openbooth:OpenBooth: \<local path\> package javafx.scene.input does not exist
- sunset-shift-fleet/engage-api-client/com.silverpop:spapi-client: \<local path\> unmappable character for encoding UTF-8
- sunset-shift-fleet/hashicorp-vault-plugin/com.datapipe.jenkins.plugins:hashicorp-vault-plugin: \[ERROR\] Some problems were encountered while processing the POMs:
- sunset-shift-fleet/jackcess/com.healthmarketscience.jackcess:jackcess: \<local path\> cannot find symbol
- sunset-shift-fleet/logstash-logback-encoder/net.logstash.logback:logstash-logback-encoder: Failed to execute goal org.apache.maven.plugins:maven-enforcer-plugin:3.7.0:enforce (default) on project logstash-logback-encoder:
- sunset-shift-fleet/lumen/me.august:Lumen: Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.6.1:test (default-test) on project Lumen: The used JUnit Version 4.11 is not supported anymore. Please update to version 4.12+ -\> \[Help 1\]
- sunset-shift-fleet/rest-schemagen/com.mercateo:common.rest.schemagen: Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.6.1:test (default-test) on project common.rest.schemagen:
- sunset-shift-fleet/vertx-maven-plugin/io.reactiverse:vertx-maven-plugin: Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.6.1:test (default-test) on project vertx-maven-plugin: The used JUnit Version 4.8.2 is not supported anymore. Please update to version 4.12+ -\> \[Help 1\]

## The night in five lines

- 20:40  system         process stopped
- 20:40  system         picked up again at the last step (step 1); 0 finished steps read from the journal, 0 repeated
- 22:04  migrator       a command outside the worktree was refused; continuing the same session (1 of 2)
- 22:05  challenger     sunset-shift-fleet/spring-boot-hashids org.yanshen.springframework:springframework: refused, build\_failed, test\_count\_dropped
- 00:14  controller     night ended: 0 merged, 0 refused, 112 waiting for a person; spent $2.97 of $12.00

## Merged

- Nothing was merged.

## Caught

- **refused** sunset-shift-fleet/spring-boot-hashids/org.yanshen.springframework:springframework, attempt 2: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.

## What went wrong

- 112 modules parked, from 40 causes that need you, see Needs you.
- The process was stopped 1 time and picked up again 1 time. 0 side effects ran more than once, of 7 performed.

## Not configured

- Not run, no key set (FI\_API\_KEY, FI\_SECRET\_KEY): task\_completion, function\_calling.

## Progress against end of life

- **Java 8 → 17**: 0 of 538 modules done (0%) ▱▱▱▱▱▱▱▱▱▱
  - Java 8 (Oracle Premier Support) ended 2022-03-31, 1,725 days ago. Source: <https://www.oracle.com/java/technologies/java-se-support-roadmap.html>

## Cost

- Spent $2.97, against a cap of $12.00. Nothing was merged, so there is no cost per merged module.
- Budget pacing held the night for 4 min.
- The night before (2026-12-18) spent $0.94.
- Tokens: 3.5M input, 49K output (Tirion)

Next night: 22:00 UTC, cap $12.00.
