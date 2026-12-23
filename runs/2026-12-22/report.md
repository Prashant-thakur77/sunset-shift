# Sunrise report 2026-12-22

Good morning. While you slept (22:02 to 05:10 UTC; scouting from 19:38), the crew moved 23 of 600 modules to Java 17, and 65 things went wrong, see below.

**Verdict: 23 modules merged; 142 things need you.**

On 2026-12-22, 23 were merged; 20 modules were refused, 409 parked, and 26 skipped. The Challenger refused 72 attempts, then merged 4 and parked 53.

## Needs you

- **Old code does not build or test on the old JDK (12)**: The crew could not record how the code behaves before the move, so it changed nothing. Make the module build and run its tests on the old JDK, then run the night again. To act: `pnpm sunset status --epoch 2026-12-22`
  - babbler root: cannot capture: tests hidden by skipTests in pom.xml; blocks 26; waited 3 h 38 min
  - cukes: cannot capture: Maven exited 1 on the old JDK with no failing test: \[ERROR\] Provider message: \[ERROR\] The git-add command failed. \[ERROR\] Command…; blocks 20; waited 1 h 52 min
  - catalyst catalyst-parent: cannot capture: no test ran on the old JDK; blocks 9; waited 2 h 39 min
  - sharping sharping-parent: cannot capture: Maven exited 1 on the old JDK with no failing test: \[ERROR\] \<local path\> package javafx.util does not exist \[ERROR\] COMPILATION ERROR…; blocks 9; waited 2 h 50 min
  - dynodao dynodao-parent: cannot capture: no test ran on the old JDK; blocks 5; waited 1 h 10 min
  - neba io.neba.neba-parent: cannot capture: Maven exited 1 on the old JDK with no failing test: \[ERROR\] ValidationViolation: "jackrabbit-filter: Node \<local path\> is not contained in any…; blocks 5; waited 5 h 8 min
  - maven-enforcer enforcer: cannot capture: no test ran on the old JDK; blocks 4; waited 57 min
  - mesos-rxjava mesos-rxjava-example: cannot capture: no test ran on the old JDK; blocks 1; waited 4 h 45 min
  - SansOrm sansorm: cannot capture: tests hidden by skipTests in pom.xml; waited 6 h 56 min
  - 3 modules, one cause: cannot capture: no test ran on the old JDK; waited 1 h 51 min to 4 h 34 min: apollo apollo-bom, logstash-logback-encoder, springmvc-mustache springmvc-mustache-samples
- **Ran out of attempts (10)**: The module used every attempt without passing the checks. Read the last refusal and decide whether to try again or move it by hand. To act: `pnpm sunset status --epoch 2026-12-22`
  - moduliths: 5 of 5 attempts made; the last Tirion run failed; blocks 14; waited 2 h 54 min
  - springdoc-openapi: 5 of 5 attempts made; the last was refused by Class version wrong; blocks 11; waited 2 h 43 min
  - mapper mybatis-parent: 5 of 5 attempts made; the last Tirion run failed; blocks 7; waited 4 h 32 min
  - myoss-starter-projects: 5 of 5 attempts made; the last Tirion run failed; blocks 6; waited 4 h 56 min
  - blazingcache: 5 of 5 attempts made; the last Tirion run failed; blocks 5; waited 3 h 29 min
  - common-base common-base-parent: 5 of 5 attempts made; the last Tirion run failed; blocks 5; waited 4 h 12 min
  - common-kafka common-kafka-parent: 5 of 5 attempts made; the last Tirion run failed; blocks 3; waited 43 min
  - keti acs: 5 of 5 attempts made; the last was refused by Build failed; blocks 3; waited 5 h 49 min
  - kafka-connect-jdbc-sink: 5 of 5 attempts made; the last Tirion run failed; waited 5 h 40 min
  - spring-data-ebean: 5 of 5 attempts made; the last was refused by Build failed; waited 6 h 29 min
- **Other causes (8)**: To act: `pnpm sunset status --epoch 2026-12-22`
  - qute qute-parent: SonarQube still blocks the merge with the finding "new\_coverage 57.5 (LT 80)", and Tirion left the patch unchanged twice.; blocks 12; waited 3 h 17 min
  - ph-schematron ph-schematron-parent-pom: Gitar and SonarQube still blocks the merge with the finding "new\_coverage 52.2 (LT 80); new\_duplicated\_lines\_density 25.9 (GT 3); Bug: JAXB 2.x generated SVRL…; blocks 8; waited 3 h 15 min
  - dust dust-base: SonarQube still blocks the merge with the finding "new\_coverage 41.0 (LT 80)", and Tirion left the patch unchanged twice.; blocks 5; waited 4 h 44 min
  - tool: SonarQube still blocks the merge with the finding "new\_coverage 3.8 (LT 80)", and Tirion left the patch unchanged twice.; blocks 5; waited 2 h 45 min
  - jexpr: Gitar and SonarQube still blocks the merge with the finding "new\_coverage 74.7 (LT 80); verdict: Changes requested", and Tirion left the patch unchanged twice.; blocks 4; waited 5 h 14 min
  - ratel landlords: SonarQube still blocks the merge with the finding "new\_coverage 0.0 (LT 80)", and Tirion left the patch unchanged twice.; blocks 3; waited 4 h 25 min
  - fror-common: SonarQube still blocks the merge with the finding "new\_coverage 0.0 (LT 80)", and Tirion left the patch unchanged twice.; waited 49 min
  - spring-cloud-config-server-jwt: Gitar still blocks the merge with the finding "Security: spring-cloud-config-server 3.1.8 has three advisories; upgrade to 5.0.7", and Tirion left the patch…; waited 5 h 11 min
- **The fix stopped changing (15)**: Two attempts in a row gave the same patch, so the crew stopped. Read the last attempt and finish the change by hand or give the module a hint. To act: `pnpm sunset status --epoch 2026-12-22`
  - springmvc-mustache: attempt 2 gave the patch of attempt 1; blocks 12; waited 2 h 40 min
  - boku-http-auth boku-http-auth-core: attempt 3 gave the patch of attempt 1; blocks 5; waited 3 h 13 min
  - process-control: attempt 5 gave the patch of attempt 4; blocks 5; waited 3 h 31 min
  - mesos-rxjava mesos-rxjava-util: attempt 3 gave the patch of attempt 2; blocks 4; waited 4 h 42 min
  - copybook4java: attempt 4 gave the patch of attempt 3; blocks 2; waited 6 h 19 min
  - 3 modules, one cause: attempt 2 gave the patch of attempt 1; waited 1 h 26 min to 5 h 35 min: ReflecT converter, buycycle, sling-org-apache-sling-resourceresolver org.apache.sling.resourceresolver
  - chaos-engine chaosengine: attempt 5 gave the patch of attempt 4; waited 16 min
  - copybook4java copybook4java-parent: attempt 5 gave the patch of attempt 1; waited 6 h 8 min
  - fan-forge-backend: attempt 4 gave the patch of attempt 3; waited 5 h 5 min
  - 3 modules, one cause: attempt 3 gave the patch of attempt 2; waited 1 h 13 min to 5 h 37 min: hashicorp-vault-plugin, iw1819, traveler company
  - traveler agency: attempt 4 gave the patch of attempt 3; waited 4 h 39 min
- **Waiting for a module it depends on (54)**: The module waits for another module that did not finish. Deal with that module first. To act: `pnpm sunset status --epoch 2026-12-22`
  - tensquare tensquare\_common: dependency com.tensquare:tensquare\_parent refused; blocks 11; waited 1 h 41 min
  - titanite: dependency org.nosceon.titanite:titanite-parent refused; blocks 11; waited 1 h 50 min
  - apollo apollo-api: dependency com.spotify:apollo-parent refused; blocks 8; waited 4 h 3 min
  - pizzeria model: dependency pzinsta:pizzeria refused; blocks 5; waited 2 h 3 min
  - cf-java-component cf-common: dependency com.github.cloudfoundry-community:cf-java-component refused; blocks 4; waited 3 h 43 min
  - TLVCodec tlv: dependency com.dream.codec:tlv-parent refused; blocks 2; waited 4 h 44 min
  - jdbcTemplatePlus fastdao-core: dependency io.github.skycloud-cn:fastdao-parent refused; blocks 2; waited 5 h 19 min
  - BootNettyRpc examples: dependency io.github.forezp:boot-netty-rpc refused; blocks 1; waited 2 h 3 min
  - as2-peppol as2-peppol-client: dependency com.helger.peppol:as2-peppol-parent-pom refused; blocks 1; waited 3 h 50 min
  - sqlMask atopcalcite: dependency yhh.com:sqlMask refused; blocks 1; waited 3 h 21 min
  - sqlMask core-common: dependency yhh.com:sqlMask refused; blocks 1; waited 3 h 21 min
  - apollo apollo-core: dependency com.spotify:apollo-parent refused; waited 4 h 3 min
  - as2-peppol as2-peppol-servlet: dependency com.helger.peppol:as2-peppol-parent-pom refused; waited 3 h 50 min
  - 4 modules, one cause: dependency org.wso2.carbon.crypto:crypto-service-parent refused; waited 2 h 54 min: carbon-crypto-service org.wso2.carbon.crypto.api, carbon-crypto-service org.wso2.carbon.crypto.feature, carbon-crypto-service org.wso2.carbon.crypto.impl, carbon-crypto-service org.wso2.carbon.crypto.provider
  - cf-java-component cf-component: dependency com.github.cloudfoundry-community:cf-java-component refused; waited 3 h 43 min
  - 16 modules, one cause: dependency org.jaxxy:jaxxy refused; waited 1 h 54 min: jaxxy jaxxy-bom, jaxxy jaxxy-cache, jaxxy jaxxy-cors, jaxxy jaxxy-example, jaxxy jaxxy-gson, jaxxy jaxxy-guava, jaxxy jaxxy-io, jaxxy jaxxy-jsonb, jaxxy jaxxy-logging, jaxxy jaxxy-protobuf, jaxxy jaxxy-reactor, jaxxy jaxxy-rx, jaxxy jaxxy-rxjava, jaxxy jaxxy-security, jaxxy jaxxy-test, jaxxy jaxxy-util
  - 5 modules, one cause: dependency com.jd.joyqueue:laf-vertx refused; waited 2 h 50 min: laf-vertx laf-ignite-springboot-starter, laf-vertx laf-vertx-web, laf-vertx laf-vertx-web-beetl, laf-vertx laf-vertx-web-pebble, laf-vertx laf-vertx-web-springboot-starter
  - 10 modules, one cause: dependency com.github.fenixsoft:bookstore-microservice-springcloud refused; waited 1 h 42 min: microservice\_arch\_springcloud bookstore-microservice-platform-configuration, microservice\_arch\_springcloud bookstore-microservices-domain-account, microservice\_arch\_springcloud bookstore-microservices-domain-payment, microservice\_arch\_springcloud bookstore-microservices-domain-security, microservice\_arch\_springcloud bookstore-microservices-domain-warehouse, microservice\_arch\_springcloud bookstore-microservices-library-infrastructure, microservice\_arch\_springcloud bookstore-microservices-library-testing, microservice\_arch\_springcloud bookstore-microservices-platform-gateway, microservice\_arch\_springcloud bookstore-microservices-platform-registry, microservice\_arch\_springcloud bookstore-microservices-report-aggregation
  - pizzeria util: dependency pzinsta:pizzeria refused; waited 2 h 3 min
  - sqlMask core-policy: dependency yhh.com:sqlMask refused; waited 3 h 21 min
  - 3 modules, one cause: dependency com.tensquare:tensquare\_parent refused; waited 1 h 41 min: tensquare tensquare\_config, tensquare tensquare\_eureka, tensquare tensquare\_sms
- **The patch of new tests was refused (3)**: To act: `pnpm sunset status --epoch 2026-12-22`
  - BootNettyRpc boot-netty-rpc-core: refused: boot-netty-rpc-core/pom.xml is outside boot-netty-rpc-core/src/test/; blocks 5; waited 2 h 39 min
  - spring-boot-hashids: refused: spring-boot-hashids/pom.xml is outside spring-boot-hashids/src/test/; blocks 1; waited 4 h 38 min
  - Emoticon xw: refused: target/classes/META-INF/MANIFEST.MF is outside src/test/; waited 5 h 57 min
- **A recipe step failed (2)**: A step of the migration recipe failed. Read its output and fix the module or the recipe. To act: `pnpm sunset status --epoch 2026-12-22`
  - adaptive-alerting: codemod step upgrade-to-java17 failed: exited with 1; \[ERROR\] The recipe produced an error. Please report this to the recipe author.; \[ERROR\] Failed to…; blocks 5; waited 5 h 3 min
  - lsql lsql-parent: codemod step upgrade-to-java17 failed: exited with 1; \[ERROR\]…; blocks 4; waited 4 h 55 min
- **A step failed with an error (2)**: A step stopped on an error, often from a service such as GitHub. Read the error, fix its cause and run the night again. To act: `pnpm sunset status --epoch 2026-12-22`
  - springmock springmock-core: the patch holds a binary file, samples/spock-samples/gradle/wrapper/gradle-wrapper.jar, which cannot be pushed; blocks 3; waited 1 h 18 min
  - traveler: the patch holds a binary file, agency/gradle/wrapper/gradle-wrapper.jar, which cannot be pushed; waited 4 h 38 min
- **New tests fail on the old code (6)**: The tests the crew wrote to record the old behaviour fail on the old JDK, so nothing was changed. Read the failing tests in the attempt's log and fix them or the module. To act: `pnpm sunset status --epoch 2026-12-22`
  - simple-json-rpc simple-json-rpc-core: the new tests fail on the old JDK: Tests run: 14, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.199 s \<\<\< FAILURE! - in…; blocks 2; waited 5 h 9 min
  - fluentxml4j fluentxml4j-junit: the new tests fail on the old JDK: Picked up JAVA\_TOOL\_OPTIONS: -Djava.io.tmpdir="\<local path\>"; blocks 1; waited 1 h 13 min
  - grizzly-spring-boot-starter: the new tests fail on the old JDK: Tests run: 2, Failures: 0, Errors: 1, Skipped: 0, Time elapsed: 0.061 s \<\<\< FAILURE! - in…; blocks 1; waited 5 h 36 min
  - file-manage hs-edu: the new tests fail on the old JDK: Tests run: 5, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.031 s \<\<\< FAILURE! - in…; waited 6 h 4 min
  - jacocoxmlparser: the new tests fail on the old JDK: Tests run: 6, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.006 s \<\<\< FAILURE! - in…; waited 6 h 1 min
  - spring-google-openidconnect: the new tests fail on the old JDK: Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:2.15:test (default-test) on project…; waited 5 h 34 min
- **A pull request waits for you to merge it (24)**: The crew opened a pull request that only a person may merge. Review and merge it; the module goes on in the next night. To act: `pnpm sunset status --epoch 2026-12-22`
  - 18 modules, one cause: awaiting merge of test pull request 1; waited 29 min to 6 h 46 min: InterSensorService, My-Column, Novel-Reader novel-front, aws-device-farm-jenkins-plugin aws-device-farm, bitbucket-push-and-pull-request-plugin bitbucket-push-and-pull-request, dropwizard-elasticsearch, engage-api-client spapi-client, get-kanban-simulation, jabci, jpmcli biz.aQute.jpm.run, kafka-sink-connector sink-connector, rockpaperscissors, spring-kafka-processor sports-feed-processor-service, springboot-security-simple-jwt spring-security-simple-jwt, tankerkoenig-api-client, tikvclient tikv-client, vertx-maven-plugin, xgossip
  - 5 modules, one cause: awaiting merge of test pull request 2; waited 32 min to 6 h 51 min: armor armor-base, chemicaltagger chemicalTagger, es6draft, para para-core, simulator-google-sheets
  - poli: awaiting merge of test pull request 7; waited 36 min
- **budget (1)**: To act: `pnpm sunset status --epoch 2026-12-22`
  - cdi jakarta.enterprise.cdi-parent: hard\_stop before migrate; waited 6 min
- **Tests could not be kept working (3)**: The Test-keeper could not make the module's tests pass after the move. Read the failing tests in the attempt's log and fix them or the change. To act: `pnpm sunset status --epoch 2026-12-22`
  - ciftools-java: test-keeper ended failed: warning: \<local path\> was deleted and recreated as a checkout of the same repository; it continues workspace…; waited 1 h 34 min
  - spring-security-fundamentals: test-keeper ended failed: tirion: session sess\_… tirion: Waiting for the memory pass to end; ctrl+c stops waiting and closes the session error: provider…; waited 31 min
  - xsync: test-keeper ended failed: exit 0 with no change in the worktree; waited 6 h 50 min
- **Waiting for your approval (1)**: These changes wait for a person to approve them before the crew goes on. To act: `pnpm sunset status --epoch 2026-12-22`
  - ph-xpath2: merge needs a person (first\_merge): review <https://github.com/sunset-shift-fleet/ph-xpath2/pull/1>, SonarQube gate passed, Gitar approved; waited 3 min
- **The machine failed, not the module (1)**: To act: `pnpm sunset status --epoch 2026-12-22`
  - zainabed-spring-security-jwt: retries are spent; waited 6 h 8 min

## Skipped

- **Does not compile on the old JDK (3)**
  - JavaFX-Plus javafx-plus: ChineseController.java:\[8,19\] package javafx.fxml does not exist
  - OpenBooth: ShotFrameController.java:\[3,26\] package javafx.application does not exist
  - cryptid-java cryptid-core: BonehFranklinIbeInitializer.java:\[46,22\] cannot find symbol
- **JUnit version too old for the build's Surefire (1)**
  - sonar-auth-openshift sonar-auth-openshift-plugin: maven-surefire-plugin test failed: The used JUnit Version 4.11 is not supported anymore. Please update to version 4.12+ -\> \[Help 1\]
- **Other (22)**
  - ReflecT reflect-core: Failed to execute goal on project reflect-core: Could not resolve dependencies for project org.cubeengine:reflect-core:jar:3.0.2-SNAPSHOT: The following…
  - ReflecT reflect-hocon: Failed to execute goal on project reflect-hocon: Could not resolve dependencies for project org.cubeengine:reflect-hocon:jar:3.0.2-SNAPSHOT: The following…
  - ReflecT reflect-nbt: Failed to execute goal on project reflect-nbt: Could not resolve dependencies for project org.cubeengine:reflect-nbt:jar:3.0.2-SNAPSHOT: The following…
  - ReflecT reflect-yaml: Failed to execute goal on project reflect-yaml: Could not resolve dependencies for project org.cubeengine:reflect-yaml:jar:3.0.2-SNAPSHOT: The following…
  - cryptid-java coverage: Failed to execute goal on project coverage: Could not resolve dependencies for project cryptid:coverage:jar:1.0.0: The following artifacts could not be…
  - cryptid-java cryptid-cli: Failed to execute goal on project cryptid-cli: Could not resolve dependencies for project cryptid:cryptid-cli:jar:1.0.0: The following artifacts could not be…
  - easybinder: maven-surefire-plugin test failed:
  - 8 modules: already targets Java 17: the base build asks for release 17, which the baseline JDK cannot compile; nothing to migrate: iyzico-kafka-demo payment-common, logsight logsight-core, mvp4g2, mvp4g2 mvp4g2-processor, ph-css, spring-boot-helloWorld spring-boot-helloworld, tomcat\_exporter tomcat\_exporter\_client, tomcat\_exporter tomcat\_exporter\_servlet
  - iyzico-kafka-demo payment-consumer: Failed to execute goal on project payment-consumer: Could not resolve dependencies for project org.erhanmutlu:payment-consumer:jar:0.0.1-SNAPSHOT: The…
  - iyzico-kafka-demo payment-rest: Failed to execute goal on project payment-rest: Could not resolve dependencies for project org.erhanmutlu:payment-rest:jar:0.0.1-SNAPSHOT: The following…
  - jackcess: maven-surefire-plugin test failed: Execution default-test of goal org.apache.maven.plugins:maven-surefire-plugin:2.15:test failed: The forked VM terminated…
  - logsight logsight-admin: Failed to execute goal on project logsight-admin: Could not resolve dependencies for project cn.fishmaple:logsight-admin:jar:1.1.0-RELEASE: The following…
  - logsight logsight-dao: Failed to execute goal on project logsight-dao: Could not resolve dependencies for project cn.fishmaple:logsight-dao:jar:1.1.0-RELEASE: The following…
  - ph-css ph-csscompress-maven-plugin: Failed to execute goal on project ph-csscompress-maven-plugin: Could not resolve dependencies for project…
  - rest-schemagen common.rest.schemagen: maven-surefire-plugin test failed:

## The night in five lines

- 22:02  controller     night 2026-12-22 started: 142 repositories, 600 modules queued, cap $250.00
- 22:05  challenger     sunset-shift-fleet/fleetman-webapp com.virtualpairprogrammers:fleetman: refused
- 22:08  challenger     sunset-shift-fleet/fleetman-webapp com.virtualpairprogrammers:fleetman: refused
- 22:30  clerk          sunset-shift-fleet/Just-Evaluator com.lfkdsk:just-el: merged as \#1
- 05:10  controller     night ended: 23 merged, 20 refused, 410 waiting for a person; spent $65.36 of $250.00

## Merged

- **merged** sunset-shift-fleet/Just-Evaluator/com.lfkdsk:just-el: 1, receipt b0b1b9cf4a6a4c169ad868d1e85265562f179c346d200dcc364e9019cd40a71e
  - Changed: 3 files changed; 0 removed; tests not known before, 164 after.
- **merged** sunset-shift-fleet/ReflecT/org.cubeengine:reflect: 1, receipt 7d68f753d9acdba222fe794dfc92792faee76b64d2b54b225480bbe99d463aa4
  - Changed: 2 files changed; 0 removed; tests not known before, 9 after.
- **merged** sunset-shift-fleet/a-vaadin-helper/org.vaadin.artur:a-vaadin-helper: 2, receipt df6a2f842ce8d2972cf58664ac2a78c7c93cd0da09eb69a15962a5c558caa17e
  - Changed: 1 file changed; 0 removed; tests not known before, 14 after.
- **merged** sunset-shift-fleet/armor/com.rapid7:armor-parent: 1, receipt 1abd3a8d362fb4bbb16785127a866d60c9d4bac0f2688b90e20c3a39a82c2bee
  - Changed: 1 file changed; 0 removed; tests not known before, 49 after.
- **merged** sunset-shift-fleet/boku-http-auth/com.boku:boku-http-auth-parent: 1, receipt 365ab54be6016ebb5e9074566847a6047d193bc3d501b855e83d10c9e949833a
  - Changed: 5 files changed; 0 removed; tests not known before, 64 after.
- **merged** sunset-shift-fleet/cryptid-java/cryptid:cryptid-parent: 1, receipt 7de67b050b114a32bd3b86ab01a5fd23ab49aa38c9115670e401c15dcbccbf1f
  - Changed: 0 removed; tests not known before, 287 after.
- **merged** sunset-shift-fleet/digg/no.digipost:digg: 1, receipt 04427244fe81b33e50e9a512e621dfe6714180c4c0af449f8846332d9fdf8b30
  - Changed: 0 removed; tests not known before, 465 after.
- **merged** sunset-shift-fleet/enumstatemachine/com.taozhugongboy:enumstatemachine: 1, receipt 32bcb18036122af51108d36ecd10d6062560673e9bd96dfef674e5173f9ee5a1
  - Changed: 1 file changed; 0 removed; tests not known before, 5 after.
- **merged** sunset-shift-fleet/fluentxml4j/com.github.fluentxml4j:fluentxml4j-parent: 1, receipt 06b9f7f2e0a3bec0917765c13749451ffad50147012b999b46374700e0da2438
  - Changed: 2 files changed; 0 removed; tests not known before, 158 after.
- **merged** sunset-shift-fleet/grizzly-spring-boot-starter/be.dabla:grizzly-spring-boot-starter-parent: 1, receipt 41ba24322175b1f4544c134598962133fa6a35c5bcc6714a9382e3ea9c2589fb
  - Changed: 0 removed; tests not known before, 4 after.
- **merged** sunset-shift-fleet/iyzico-kafka-demo/org.erhanmutlu:iyzico-kafka-demo: 1, receipt cf3ec71db792654a237a869f2ee7bfd8c2fed4f6915cba7e862eccc2a48ed641
  - Changed: 3 files changed; 0 removed; tests not known before, 1 after.
- **merged** sunset-shift-fleet/jcommander-spring-boot-starter/com.madden-abbott:jcommander-spring-boot-starter: 1, receipt 207d61ba252a13d3697b3007b060542ca64593847f0f89251d62c09da5c3045d
  - Changed: 1 file changed; 0 removed; tests not known before, 9 after.
- **merged** sunset-shift-fleet/logsight/cn.fishmaple:logsight: 1, receipt 39f93424bf052d30b68bfc949a56cc772dcf8feeca6d135e7dc006bcbf0ed97f
  - Changed: 4 files changed; 0 removed; tests not known before, 1 after.
- **merged** sunset-shift-fleet/mesos-rxjava/com.mesosphere.mesos.rx.java:mesos-rxjava: 1, receipt c1849ae5e371dc9cbb695d14484d08ac8741889b34549e3994695dc92deac070
  - Changed: 3 files changed; 0 removed; tests not known before, 91 after.
- **merged** sunset-shift-fleet/mvp4g2/com.github.mvp4g:mvp4g2-parent: 1, receipt f8acb07f272f85f3e88b4c5f64964a2f6565c2c2bf263069be1e4fcc6a405bfb
  - Changed: 3 files changed; 0 removed; tests not known before, 166 after.
- **merged** sunset-shift-fleet/npm-proxy-adapter/com.artipie:npm-proxy-adapter: 1, receipt 3031497f4a4d8141a00358424c9b667c655f69bd45ab86dd3dcb5234fda2fc86
  - Changed: 0 removed; tests not known before, 32 after.
- **merged** sunset-shift-fleet/para/com.erudika:para-parent: 1, receipt 69eacbe8a71f5424e7c1e0bc294fe4f0f7981292c72bc95d4ac824a5b5751dd5
  - Changed: 6 files changed; 0 removed; tests not known before, 241 after.
- **merged** sunset-shift-fleet/ph-css/com.helger:ph-css-parent-pom: 1, receipt 6c770c93b1f6d4c6c09320b74c8f9bb48a4010749eb5f558402dd068ca2d4938
  - Changed: 0 removed; tests not known before, 188 after.
- **merged** sunset-shift-fleet/signer/com.ffsec:signer: 2, receipt 29897fb72a4afb82897a4b28b0ca158b5085b070b7becc37475e60a4ac8757fb
  - Changed: 1 file changed; 0 removed; tests not known before, 33 after.
- **merged** sunset-shift-fleet/simple-json-rpc/com.github.arteam:simple-json-rpc: 1, receipt 19af15e09b184edd4d6d936e10808e79758256a9bf93595987dde8494e316879
  - Changed: 0 removed; tests not known before, 143 after.
- **merged** sunset-shift-fleet/spring-boot-hashids/org.yanshen.springframework:springframework: 1, receipt 995dccae07bcfc86fef8bfe2fd1fcc988890364ed1f1ade21e4d124a81cdda92
  - Changed: 3 files changed; 0 removed; tests not known before, 1 after.
- **merged** sunset-shift-fleet/spring-graphql-sample/com.adeliosys:spring-graphql-sample: 2, receipt 9257403da0aec8135d73c3a73c23b1b69d16c91d35dd5220fae7f6f297a843b5
  - Changed: 2 files changed; 0 removed; tests not known before, 16 after.
- **merged** sunset-shift-fleet/tomcat\_exporter/nl.nlighten:tomcat\_exporter: 1, receipt 442dfca3bb3d27b69424da7bb39b0e7f91b0ae88c109896b0e6c3abe720a1415
  - Changed: 0 removed; tests not known before, 9 after.

## Pull requests

| Module | Pull request | Checks | Usage |
| --- | --- | --- | --- |
| sunset-shift-fleet/InterSensorService/org.tum.gis.interSensorService:InterSensorService | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/Just-Evaluator/com.lfkdsk:just-el | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.78; 926K input, 11K output (Tirion). |
| sunset-shift-fleet/My-Column/com.my.column:My-Column | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/Novel-Reader/top.liuxunzhuo:novel-front | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/ReflecT/org.cubeengine:converter | 2 | No check results recorded for this pull request. | Tirion: cost $0.36; 248K input, 3K output (Tirion). |
| sunset-shift-fleet/ReflecT/org.cubeengine:reflect | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.23; 324K input, 5K output (Tirion). |
| sunset-shift-fleet/a-vaadin-helper/org.vaadin.artur:a-vaadin-helper | 2 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.15; 157K input, 2K output (Tirion). |
| sunset-shift-fleet/armor/com.rapid7:armor-base | 2 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/armor/com.rapid7:armor-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.29; 261K input, 3K output (Tirion). |
| sunset-shift-fleet/aws-device-farm-jenkins-plugin/org.jenkins-ci.plugins:aws-device-farm | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/bitbucket-push-and-pull-request-plugin/io.jenkins.plugins:bitbucket-push-and-pull-request | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/boku-http-auth/com.boku:boku-http-auth-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.39; 401K input, 5K output (Tirion). |
| sunset-shift-fleet/buycycle/name.buycycle:buycycle | 3 | No check results recorded for this pull request. | Tirion: cost $0.16; 182K input, 3K output (Tirion). |
| sunset-shift-fleet/chemicaltagger/uk.ac.cam.ch.wwmm:chemicalTagger | 2 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/ciftools-java/org.rcsb:ciftools-java | 2 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/cryptid-java/cryptid:cryptid-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/digg/no.digipost:digg | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/dropwizard-elasticsearch/io.dropwizard.modules:dropwizard-elasticsearch | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/engage-api-client/com.silverpop:spapi-client | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/enumstatemachine/com.taozhugongboy:enumstatemachine | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.09; 131K input, 2K output (Tirion). |
| sunset-shift-fleet/es6draft/com.github.anba:es6draft | 2 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/fan-forge-backend/org.comic-conmuseum:fan-forge-backend | 3 | No check results recorded for this pull request. | Tirion: cost $0.47; 634K input, 8K output (Tirion). |
| sunset-shift-fleet/fluentxml4j/com.github.fluentxml4j:fluentxml4j-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.52; 836K input, 11K output (Tirion). |
| sunset-shift-fleet/fror-common/be.fror:fror-common | 1 | No check results recorded for this pull request. | Tirion: cost $0.52; 854K input, 13K output (Tirion). |
| sunset-shift-fleet/get-kanban-simulation/uk.org.grant:get-kanban-simulation | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/grizzly-spring-boot-starter/be.dabla:grizzly-spring-boot-starter-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/iw1819/es.ucm:iw1819 | 1 | No check results recorded for this pull request. | Tirion: cost $0.58; 769K input, 10K output (Tirion). |
| sunset-shift-fleet/iyzico-kafka-demo/org.erhanmutlu:iyzico-kafka-demo | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.55; 855K input, 15K output (Tirion). |
| sunset-shift-fleet/jabci/com.github.jtendermint:jabci | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/jcommander-spring-boot-starter/com.madden-abbott:jcommander-spring-boot-starter | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.10; 132K input, 2K output (Tirion). |
| sunset-shift-fleet/jpmcli/biz.aQute.bnd:biz.aQute.jpm.run | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/kafka-sink-connector/sh.batch.kafka:sink-connector | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/logsight/cn.fishmaple:logsight | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.12; 210K input, 3K output (Tirion). |
| sunset-shift-fleet/mesos-rxjava/com.mesosphere.mesos.rx.java:mesos-rxjava | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.15; 83K input, 1K output (Tirion). |
| sunset-shift-fleet/mvp4g2/com.github.mvp4g:mvp4g2-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.35; 555K input, 10K output (Tirion). |
| sunset-shift-fleet/npm-proxy-adapter/com.artipie:npm-proxy-adapter | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/para/com.erudika:para-core | 2 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/para/com.erudika:para-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.92; 1.2M input, 17K output (Tirion). |
| sunset-shift-fleet/ph-css/com.helger:ph-css-parent-pom | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/poli/com.shzlw.poli:poli | 7 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/rockpaperscissors/com.github.fabriciofx:rockpaperscissors | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/signer/com.ffsec:signer | 2 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.08; 102K input, 2K output (Tirion). |
| sunset-shift-fleet/simple-json-rpc/com.github.arteam:simple-json-rpc | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets | 2 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/spring-boot-hashids/org.yanshen.springframework:springframework | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.19; 313K input, 4K output (Tirion). |
| sunset-shift-fleet/spring-cloud-config-server-jwt/com.epignosisx:spring-cloud-config-server-jwt | 1 | No check results recorded for this pull request. | Tirion: cost $0.50; 740K input, 8K output (Tirion). |
| sunset-shift-fleet/spring-graphql-sample/com.adeliosys:spring-graphql-sample | 2 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.48; 563K input, 6K output (Tirion). |
| sunset-shift-fleet/spring-kafka-processor/com.zen.lab.services.program:sports-feed-processor-service | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/springboot-security-simple-jwt/com.example:spring-security-simple-jwt | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/tankerkoenig-api-client/de.codengine:tankerkoenig-api-client | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/tikvclient/com.sampullara.pingcap:tikv-client | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/tomcat\_exporter/nl.nlighten:tomcat\_exporter | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/traveler/com.wise:company | 1 | No check results recorded for this pull request. | Tirion: cost $0.42; 576K input, 9K output (Tirion). |
| sunset-shift-fleet/vertx-maven-plugin/io.reactiverse:vertx-maven-plugin | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/xgossip/in.xnnyygn.xgossip:xgossip | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/xsync/com.antkorwin:xsync | 1 | No check results recorded for this pull request. | Tirion: cost not recorded; tokens not recorded. |

## Caught

- **refused** sunset-shift-fleet/spring-data-ebean/io.github.hexagonframework.data:spring-data-ebean, attempt 1: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-data-ebean/io.github.hexagonframework.data:spring-data-ebean, attempt 2: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-data-ebean/io.github.hexagonframework.data:spring-data-ebean, attempt 3: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-data-ebean/io.github.hexagonframework.data:spring-data-ebean, attempt 4: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-data-ebean/io.github.hexagonframework.data:spring-data-ebean, attempt 5: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/zainabed-spring-security-jwt/com.zainabed.spring:zainabed-spring-security-jwt, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/copybook4java/dk.nversion:copybook4java, attempt 1: caught by Challenger: build\_failed, test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/copybook4java/dk.nversion:copybook4java, attempt 3: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/zainabed-spring-security-jwt/com.zainabed.spring:zainabed-spring-security-jwt, attempt 3: caught by Challenger: class\_version\_wrong. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/copybook4java/dk.nversion:copybook4java-parent, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/keti/org.eclipse.keti:acs, attempt 1: caught by Challenger: build\_failed, class\_version\_wrong, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/keti/org.eclipse.keti:acs, attempt 2: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/keti/org.eclipse.keti:acs, attempt 3: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/keti/org.eclipse.keti:acs, attempt 4: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/keti/org.eclipse.keti:acs, attempt 5: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/iw1819/es.ucm:iw1819, attempt 1: caught by Challenger: build\_failed, class\_version\_wrong, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/iw1819/es.ucm:iw1819, attempt 2: caught by Challenger: mutation\_score\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/buycycle/name.buycycle:buycycle, attempt 1: caught by Challenger: golden\_output\_changed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-graphql-sample/com.adeliosys:spring-graphql-sample, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-graphql-sample/com.adeliosys:spring-graphql-sample, attempt 2: caught by Challenger: build\_failed. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/jdbcTemplatePlus/io.github.skycloud-cn:fastdao-parent, attempt 1: caught by Challenger: build\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-cloud-config-server-jwt/com.epignosisx:spring-cloud-config-server-jwt, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-cloud-config-server-jwt/com.epignosisx:spring-cloud-config-server-jwt, attempt 2: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/fan-forge-backend/org.comic-conmuseum:fan-forge-backend, attempt 2: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/fan-forge-backend/org.comic-conmuseum:fan-forge-backend, attempt 3: caught by Challenger: golden\_output\_changed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/myoss-starter-projects/app.myoss.cloud.boot:myoss-starter-projects, attempt 1: caught by Challenger: build\_failed, class\_version\_wrong, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/myoss-starter-projects/app.myoss.cloud.boot:myoss-starter-projects, attempt 2: caught by Challenger: build\_failed, class\_version\_wrong, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/myoss-starter-projects/app.myoss.cloud.boot:myoss-starter-projects, attempt 3: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/myoss-starter-projects/app.myoss.cloud.boot:myoss-starter-projects, attempt 4: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/mesos-rxjava/com.mesosphere.mesos.rx.java:mesos-rxjava-util: caught by Challenger: test\_count\_dropped, test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/mesos-rxjava/com.mesosphere.mesos.rx.java:mesos-rxjava-util, attempt 2: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/traveler/com.wise:agency, attempt 1: caught by Challenger: build\_failed, test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/traveler/com.wise:agency, attempt 2: caught by Challenger: build\_failed, test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/traveler/com.wise:agency, attempt 3: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/traveler/com.wise:company, attempt 1: caught by Challenger: build\_failed, test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/traveler/com.wise:company, attempt 2: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/apollo/com.spotify:apollo-parent, attempt 1: caught by Challenger: package\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/common-base/org.bremersee:common-base-parent, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/iyzico-kafka-demo/org.erhanmutlu:iyzico-kafka-demo, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/common-base/org.bremersee:common-base-parent, attempt 2: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/iyzico-kafka-demo/org.erhanmutlu:iyzico-kafka-demo, attempt 3: caught by Challenger: build\_failed, test\_count\_dropped. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/apollo/com.spotify:apollo-parent, attempt 4: caught by Challenger: package\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/sqlMask/yhh.com:sqlMask, attempt 2: caught by Challenger: build\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/ReflecT/org.cubeengine:converter: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/ReflecT/org.cubeengine:converter, attempt 1: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/carbon-crypto-service/org.wso2.carbon.crypto:crypto-service-parent: caught by Challenger: package\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/boku-http-auth/com.boku:boku-http-auth-core: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/boku-http-auth/com.boku:boku-http-auth-core, attempt 1: caught by Challenger: test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/laf-vertx/com.jd.joyqueue:laf-vertx, attempt 4: caught by Challenger: class\_version\_wrong. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/springdoc-openapi/org.springdoc:springdoc-openapi, attempt 5: caught by Challenger: class\_version\_wrong. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/springmvc-mustache/com.github.mjeanroy:springmvc-mustache, attempt 1: caught by Challenger: test\_count\_dropped, test\_file\_changed, test\_method\_removed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/titanite/org.nosceon.titanite:titanite-parent, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/springmvc-mustache/com.github.mjeanroy:springmvc-mustache-parent, attempt 3: caught by Challenger: build\_failed, test\_count\_dropped. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/microservice\_arch\_springcloud/com.github.fenixsoft:bookstore-microservice-springcloud, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/jaxxy/org.jaxxy:jaxxy: caught by Challenger: package\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/CoCoTemp/com.cocotemp:cocotemp, attempt 1: caught by Challenger: golden\_output\_changed, package\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/tensquare/com.tensquare:tensquare\_parent, attempt 2: caught by Challenger: build\_failed, test\_count\_dropped. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/tensquare/com.tensquare:tensquare\_parent, attempt 3: caught by Challenger: build\_failed, test\_count\_dropped. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/CoCoTemp/com.cocotemp:cocotemp, attempt 3: caught by Challenger: build\_failed, test\_count\_dropped. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/sling-org-apache-sling-resourceresolver/org.apache.sling:org.apache.sling.resourceresolver, attempt 1: caught by Challenger: build\_failed, class\_version\_wrong, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/hashicorp-vault-plugin/com.datapipe.jenkins.plugins:hashicorp-vault-plugin, attempt 1: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/hashicorp-vault-plugin/com.datapipe.jenkins.plugins:hashicorp-vault-plugin, attempt 2: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/common-kafka/com.cerner.common.kafka:common-kafka-parent, attempt 1: caught by Challenger: package\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/jot/com.contrastsecurity:jot: caught by Challenger: package\_failed. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/common-kafka/com.cerner.common.kafka:common-kafka-parent, attempt 3: caught by Challenger: package\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/fror-common/be.fror:fror-common, attempt 2: caught by Challenger: test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/chaos-engine/com.gemalto.chaos:chaosengine, attempt 1: caught by Challenger: build\_failed, class\_version\_wrong, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/chaos-engine/com.gemalto.chaos:chaosengine, attempt 2: caught by Challenger: build\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/chaos-engine/com.gemalto.chaos:chaosengine, attempt 3: caught by Challenger: test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/ph-xpath2/com.helger:ph-xpath2: caught by Challenger: package\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/chaos-engine/com.gemalto.chaos:chaosengine, attempt 4: caught by Challenger: golden\_output\_changed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/cdi/jakarta.enterprise:jakarta.enterprise.cdi-parent: caught by Challenger: package\_failed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/BootNettyRpc/io.github.forezp:boot-netty-rpc: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/CoCoTemp/com.cocotemp:cocotemp: caught by sonar\_gate\_failed. sonar\_gate\_failed: new\_coverage 31.3 (LT 80) The diff is in the local report.html.
- **refused** sunset-shift-fleet/TLVCodec/com.dream.codec:tlv-parent: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/apollo/com.spotify:apollo-parent: caught by sonar\_gate\_failed, gitar\_blocking. sonar\_gate\_failed: new\_coverage 0.0 (LT 80); gitar\_blocking: rule broken: Checks are never weakened - Adds ignoredNonTestScopedDependencies entries in pom.xml, disabling dependency analysis checks for two artifacts.; gitar\_blocking: rule broken: No suppressions to hide a finding - pom.xml adds anal… The diff is in the local report.html.
- **refused** sunset-shift-fleet/as2-peppol/com.helger.peppol:as2-peppol-parent-pom: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/carbon-crypto-service/org.wso2.carbon.crypto:crypto-service-parent: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/cf-java-component/com.github.cloudfoundry-community:cf-java-component: caught by gitar\_blocking. gitar\_blocking: Security: jackson-databind 2.13.5 still carries 10 known advisories; gitar\_blocking: verdict: Changes requested The diff is in the local report.html.
- **refused** sunset-shift-fleet/fleetman-webapp/com.virtualpairprogrammers:fleetman: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/javasist-demo/me.uzxmx:javasistdemo: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/jaxxy/org.jaxxy:jaxxy: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/jdbcTemplatePlus/io.github.skycloud-cn:fastdao-parent: caught by sonar\_gate\_failed, gitar\_blocking. sonar\_gate\_failed: new\_coverage 0.0 (LT 80); gitar\_blocking: Security: h2 1.4.199 pinned in demo app carries four known advisories; gitar\_blocking: Bug: H2 moved to test scope, but main app still uses it at runtime; gitar\_blocking: verdict: Blocked The diff is in the local report.html.
- **refused** sunset-shift-fleet/jot/com.contrastsecurity:jot: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/laf-vertx/com.jd.joyqueue:laf-vertx: caught by gitar\_blocking. gitar\_blocking: Bug: Bytecode target raised to 17 breaks Java 8/11 consumers; gitar\_blocking: verdict: Changes requested The diff is in the local report.html.
- **refused** sunset-shift-fleet/lumen/me.august:Lumen: caught by sonar\_gate\_failed. sonar\_gate\_failed: new\_coverage 34.4 (LT 80) The diff is in the local report.html.
- **refused** sunset-shift-fleet/microservice\_arch\_springcloud/com.github.fenixsoft:bookstore-microservice-springcloud: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/pizzeria/pzinsta:pizzeria: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/springmvc-mustache/com.github.mjeanroy:springmvc-mustache-parent: caught by sonar\_gate\_failed, gitar\_blocking. sonar\_gate\_failed: new\_coverage 0.0 (LT 80); gitar\_blocking: Bug: Bytecode now targets 17, breaking Java 8-era consumers of the library; gitar\_blocking: verdict: Changes requested The diff is in the local report.html.
- **refused** sunset-shift-fleet/sqlMask/yhh.com:sqlMask: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/tensquare/com.tensquare:tensquare\_parent: caught by gitar\_blocking. gitar\_blocking: Bug: Zuul 2.2.10 pinned under Spring Cloud 2021.0.9 BOM; gitar\_blocking: Bug: Spring Cloud 2021.0.9 paired with Boot 2.7.18; gitar\_blocking: verdict: Changes requested The diff is in the local report.html.
- **refused** sunset-shift-fleet/titanite/org.nosceon.titanite:titanite-parent: caught by gitar\_blocking. gitar\_blocking: Security: bcpkix-jdk18on 1.82 carries three advisories, two with no fix; gitar\_blocking: verdict: Changes requested The diff is in the local report.html.

## Answered findings

- sunset-shift-fleet/zainabed-spring-security-jwt: answered the Gitar finding "Bug: Spring Boot parent downgraded from 2.7.18 to 2.5.5", and Gitar closed it.
- sunset-shift-fleet/a-vaadin-helper: answered the Gitar finding "Bug: Target 17 with Spring Boot 2.2 parent breaks Mockito-based tests", and Gitar kept it.
- sunset-shift-fleet/spring-cloud-config-server-jwt: answered the Gitar finding "Security: spring-cloud-config-server 3.1.8 has three advisories", and Gitar kept it.
- sunset-shift-fleet/spring-cloud-config-server-jwt: answered the Gitar finding "upgrade to 5.0.7", and Gitar kept it.
- sunset-shift-fleet/TLVCodec: answered the Gitar finding "Bug: SpotBugs plugin 4.9.8.5 pinned to core 4.0.0-RC3", and Gitar kept it.
- sunset-shift-fleet/process-control: answered the Gitar finding "Bug: Library bytecode now requires Java 17 for all consumers", and Gitar closed it.
- sunset-shift-fleet/moduliths: answered the Gitar finding "Bug: Removed Lombok 1.18.40 pin", and Gitar kept it.
- sunset-shift-fleet/moduliths: answered the Gitar finding "falls back to Boot-managed version", and Gitar kept it.
- sunset-shift-fleet/titanite: answered the Gitar finding "Security: bcpkix-jdk18on 1.78.1 carries four advisories (MEDIUM/LOW)", and Gitar kept it.
- sunset-shift-fleet/tensquare: answered the Gitar finding "Bug: Java 17 target on Spring Boot 2.1.5 likely breaks app startup", and Gitar kept it.
- sunset-shift-fleet/tensquare: answered the Gitar finding "Bug: Zuul 2.2.10 pinned under Spring Cloud 2021.0.9 BOM", and Gitar kept it.
- sunset-shift-fleet/tensquare: answered the Gitar finding "Bug: Spring Cloud 2021.0.9 paired with Boot 2.7.18", and Gitar kept it.

## What went wrong

- 20 modules ended refused: sunset-shift-fleet/BootNettyRpc/io.github.forezp:boot-netty-rpc (approval\_denied: a person refused the merge); sunset-shift-fleet/CoCoTemp/com.cocotemp:cocotemp (sonar\_gate\_failed); sunset-shift-fleet/TLVCodec/com.dream.codec:tlv-parent (approval\_denied: a person refused t…
- 409 modules parked, from 142 causes that need you, see Needs you.
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- sonar did not run: scan\_download\_failed: unknown answered 429 to the scan job of bd42626fac9b…, also after 2 restarts of the scan: scan job scan ended failure for bd42626fac9b… before SonarQube had a result: unknown answered 429
- vortex did not run: Vortex is not enabled for this SonarQube organization
- sonar did not run: scan\_download\_failed: unknown answered 429 to the scan job of d39fa834eeb4…, also after 2 restarts of the scan: scan job scan ended failure for d39fa834eeb4… before SonarQube had a result: unknown answered 429
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- sonar did not run: scan\_download\_failed: unknown answered 429 to the scan job of bf6e8b3d3ca0…, also after 2 restarts of the scan: scan job scan ended failure for bf6e8b3d3ca0… before SonarQube had a result: unknown answered 429
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- 2 steps ran again after a flaky or failed try.
- every\_refusal\_has\_evidence: failed, score 0.45.
- Weakest result of the night: Lowest check score: every\_refusal\_has\_evidence at 0.45. 11 of 20 refusals have no evidence.

## Not configured

- Not run, no key set (FI\_API\_KEY, FI\_SECRET\_KEY): task\_completion, function\_calling.

## Progress against end of life

- **Java 8 → 17**: 23 of 780 modules done (3%) ▱▱▱▱▱▱▱▱▱▱
  - Java 8 (Oracle Premier Support) ended 2022-03-31, 1,727 days ago. Source: <https://www.oracle.com/java/technologies/java-se-support-roadmap.html>

## Cost

- Spent $65.36, against a cap of $250.00. That is $2.84 per merged module.
- The night before (2026-12-21) spent $32.51.
- Tokens: 69.9M input, 818K output (Tirion)

Next night: 22:00 UTC, cap $250.00.
