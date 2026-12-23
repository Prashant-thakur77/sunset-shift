# Sunrise report 2026-12-24

Good morning. While you slept (10:23 to 12:08 UTC; scouting from 10:20), the crew moved 7 of 79 modules to Java 17, and 51 things went wrong, see below.

**Verdict: 7 modules merged; 31 things need you.**

Merged 7 on 2026-12-24; 7 modules were refused, 55 parked, and 10 skipped. The Challenger refused 14 attempts, then merged 5 and parked 8.

## Needs you

- **Old code does not build or test on the old JDK (1)**: The crew could not record how the code behaves before the move, so it changed nothing. Make the module build and run its tests on the old JDK, then run the night again. To act: `pnpm sunset status --epoch 2026-12-24`
  - qute qute-quarkus-parent: cannot capture: Maven failed on the old JDK: Failed to execute goal on project qute-quarkus: Could not resolve dependencies for project…; blocks 8; waited 2 min
- **The patch of new tests was refused (1)**: To act: `pnpm sunset status --epoch 2026-12-24`
  - BootNettyRpc boot-netty-rpc-core: refused: boot-netty-rpc-core/pom.xml is outside boot-netty-rpc-core/src/test/; blocks 5; waited 5 min
- **Waiting for a module it depends on (22)**: The module waits for another module that did not finish. Deal with that module first. To act: `pnpm sunset status --epoch 2026-12-24`
  - pizzeria model: dependency pzinsta:pizzeria refused; blocks 5; waited less than a minute
  - copybook4java copybook4java-codegen-maven-plugin: dependency dk.nversion:copybook4java refused; waited 1 h 0 min
  - copybook4java copybook4java-codegen-maven-test: dependency dk.nversion:copybook4java refused; waited 1 h 0 min
  - 10 modules, one cause: dependency com.github.fenixsoft:bookstore-microservice-springcloud refused; waited 8 min: microservice\_arch\_springcloud bookstore-microservice-platform-configuration, microservice\_arch\_springcloud bookstore-microservices-domain-account, microservice\_arch\_springcloud bookstore-microservices-domain-payment, microservice\_arch\_springcloud bookstore-microservices-domain-security, microservice\_arch\_springcloud bookstore-microservices-domain-warehouse, microservice\_arch\_springcloud bookstore-microservices-library-infrastructure, microservice\_arch\_springcloud bookstore-microservices-library-testing, microservice\_arch\_springcloud bookstore-microservices-platform-gateway, microservice\_arch\_springcloud bookstore-microservices-platform-registry, microservice\_arch\_springcloud bookstore-microservices-report-aggregation
  - pizzeria util: dependency pzinsta:pizzeria refused; waited less than a minute
  - 3 modules, one cause: dependency com.smallnico.ratel:landlords refused; waited 11 min: ratel landlords-client, ratel landlords-common, ratel landlords-server
  - 5 modules, one cause: dependency cn.novelweb:tool refused; waited 6 min: tool tool-all, tool tool-annotation, tool tool-core, tool tool-ip, tool tool-video
- **Ran out of attempts (1)**: The module used every attempt without passing the checks. Read the last refusal and decide whether to try again or move it by hand. To act: `pnpm sunset status --epoch 2026-12-24`
  - lsql lsql-parent: 5 of 5 attempts made; the last was refused by Class reader too old; blocks 4; waited 42 min
- **The fix stopped changing (2)**: Two attempts in a row gave the same patch, so the crew stopped. Read the last attempt and finish the change by hand or give the module a hint. To act: `pnpm sunset status --epoch 2026-12-24`
  - BootNettyRpc boot-netty-rpc: attempt 4 gave the patch of attempt 3; blocks 2; waited less than a minute
  - copybook4java copybook4java-parent: attempt 2 gave the patch of attempt 1; waited 56 min
- **A step failed with an error (1)**: A step stopped on an error, often from a service such as GitHub. Read the error, fix its cause and run the night again. To act: `pnpm sunset status --epoch 2026-12-24`
  - ph-xpath2: omega delegated-work from-subagent exited 1 without JSON: Unknown subagent session: subagent\_session\_f9d9f57a-a861-4f88-8cd6-2cf9826e7179; waited 51 min
- **Other causes (3)**: To act: `pnpm sunset status --epoch 2026-12-24`
  - simulator-google-sheets: Gitar still blocks the merge with the finding "Bug: Tests were run before the change, not after the Java 17 migration; verdict: Changes requested", and Tirion…; waited 1 h 27 min
  - traveler agency: Gitar still blocks the merge with the finding "Bug: Spring Framework forced to 5.3.39 on Boot 2.3.12 parent; verdict: Changes requested", and Tirion left the…; waited 47 min
  - traveler: Gitar still blocks the merge with the finding "Quality: Framework/Boot upgrade ships with no post-change test evidence; verdict: Changes requested", and…; waited 36 min

## Skipped

- **Other (10)**
  - TLVCodec tlv: already targets Java 17: the base build asks for release 17, which the baseline JDK cannot compile; nothing to migrate
  - TLVCodec tlv-spring: Failed to execute goal on project tlv-spring: Could not resolve dependencies for project com.dream.codec:tlv-spring:jar:2.0.0: The following artifacts could…
  - TLVCodec tlv-spring-boot-starter: Failed to execute goal on project tlv-spring-boot-starter: Could not resolve dependencies for project com.dream.codec:tlv-spring-boot-starter:jar:2.0.0: The…
  - dust dust-jaxrs: Failed to execute goal on project dust-jaxrs: Could not resolve dependencies for project se.l4.dust:dust-jaxrs:jar:0.5-SNAPSHOT: The following artifacts could…
  - dust dust-jaxrs-resteasy: Failed to execute goal on project dust-jaxrs-resteasy: Could not resolve dependencies for project se.l4.dust:dust-jaxrs-resteasy:jar:0.5-SNAPSHOT: The…
  - dust dust-servlet: Failed to execute goal on project dust-servlet: Could not resolve dependencies for project se.l4.dust:dust-servlet:jar:0.5-SNAPSHOT: The following artifacts…
  - dust dust-validation: Failed to execute goal on project dust-validation: Could not resolve dependencies for project se.l4.dust:dust-validation:jar:0.5-SNAPSHOT: The following…
  - qute qute-core: already targets Java 17: the base build asks for release 17, which the baseline JDK cannot compile; nothing to migrate
  - qute qute-generator: Failed to execute goal on project qute-generator: Could not resolve dependencies for project io.quarkus.qute:qute-generator:jar:1.0-SNAPSHOT: The following…
  - qute qute-rxjava: Failed to execute goal on project qute-rxjava: Could not resolve dependencies for project io.quarkus.qute:qute-rxjava:jar:1.0-SNAPSHOT: The following…

## The night in five lines

- 10:23  controller     night 2026-12-24 started: 17 repositories, 79 modules queued, cap $100.00
- 10:26  migrator       sunset-shift-fleet/poli com.shzlw.poli:poli: a command of Tirion's was refused; continuing the same session with the crew's build result (1 of 3)
- 10:26  migrator       sunset-shift-fleet/poli com.shzlw.poli:poli: Tirion was refused a command its output does not name, so the crew runs the build itself in the worktree, offline
- 10:43  clerk          sunset-shift-fleet/SansOrm com.zaxxer:sansorm: merged as \#1
- 12:08  controller     night ended: 7 merged, 7 refused, 55 waiting for a person; spent $8.39 of $100.00

## Merged

- **merged** sunset-shift-fleet/SansOrm/com.zaxxer:sansorm: 1, receipt f40dd28730fb7c7fbf12a3fd447b834a6bb7689f2f4c5f82c0e4da8617d5dab0
  - Changed: 1 file changed; 0 removed.
- **merged** sunset-shift-fleet/TLVCodec/com.dream.codec:tlv-parent: 1, receipt ac88283e9f5ec9f5a64e10e5b6be938f124de295a914036fed7ed69147638f63
  - Changed: 1 file changed; 0 removed.
- **merged** sunset-shift-fleet/dust/se.l4.dust:dust-base: 1, receipt 30cee6f2464113ae6c294a6fb62eb813e40627d0c9038420f5b36ecb47237402
  - Changed: 6 files changed; 0 removed; tests not known before, 149 after.
- **merged** sunset-shift-fleet/dust/se.l4.dust:dust-core: 2, receipt dc041a3de46b4d34873769641db26150b30619c21633080bd5e3e4606e1649aa
  - Changed: 0 removed; tests not known before, 149 after.
- **merged** sunset-shift-fleet/kafka-connect-jdbc-sink/com.ibm.eventstreams.connect:kafka-connect-jdbc-sink: 1, receipt f5c8a0caade62ff88185ba98618f8cffadfe312dfe4ab9e6683792ce2195a1b9
  - Changed: 2 files changed; 0 removed; tests not known before, 22 after.
- **merged** sunset-shift-fleet/qute/io.quarkus.qute:qute-parent: 1, receipt ee141e364cab65b89d851210153c4b5cddaee0893a2b9f070688fba3d8c8df46
  - Changed: 7 files changed; 0 removed.
- **merged** sunset-shift-fleet/traveler/com.wise:company: 3, receipt 75595dd70ab5415f651ada0a171bf8e03183acf289098de8df7f16ac81eb166f
  - Changed: 3 files changed; 0 removed; tests not known before, 11 after.

## Pull requests

| Module | Pull request | Checks | Usage |
| --- | --- | --- | --- |
| sunset-shift-fleet/SansOrm/com.zaxxer:sansorm | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.22; 311K input, 4K output (Tirion). |
| sunset-shift-fleet/TLVCodec/com.dream.codec:tlv-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.09; 89K input, 1K output (Tirion). |
| sunset-shift-fleet/dust/se.l4.dust:dust-base | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.61; 885K input, 10K output (Tirion). |
| sunset-shift-fleet/dust/se.l4.dust:dust-core | 2 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate not applicable, Person not applicable | Tirion: cost not recorded; tokens not recorded. |
| sunset-shift-fleet/kafka-connect-jdbc-sink/com.ibm.eventstreams.connect:kafka-connect-jdbc-sink | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.41; 500K input, 6K output (Tirion). |
| sunset-shift-fleet/qute/io.quarkus.qute:qute-parent | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.21; 240K input, 3K output (Tirion). |
| sunset-shift-fleet/traveler/com.wise:company | 3 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.44; 401K input, 7K output (Tirion). |

## Caught

- **refused** sunset-shift-fleet/SansOrm/com.zaxxer:sansorm, attempt 1: caught by Challenger: package\_failed. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/kafka-connect-jdbc-sink/com.ibm.eventstreams.connect:kafka-connect-jdbc-sink, attempt 1: caught by Challenger: build\_failed. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets: caught by Challenger: framework\_too\_old, program\_does\_not\_start. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/copybook4java/dk.nversion:copybook4java-parent, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/lsql/com.w11k.lsql:lsql-parent, attempt 1: caught by Challenger: class\_reader\_too\_old. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/lsql/com.w11k.lsql:lsql-parent, attempt 3: caught by Challenger: class\_reader\_too\_old. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/lsql/com.w11k.lsql:lsql-parent, attempt 5: caught by Challenger: class\_reader\_too\_old. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/TLVCodec/com.dream.codec:tlv-parent: caught by Challenger: framework\_too\_old. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/dust/se.l4.dust:dust-base, attempt 1: caught by Challenger: class\_reader\_too\_old. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/microservice\_arch\_springcloud/com.github.fenixsoft:bookstore-microservice-springcloud, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/qute/io.quarkus.qute:qute-parent, attempt 1: caught by Challenger: class\_reader\_too\_old. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/BootNettyRpc/io.github.forezp:boot-netty-rpc, attempt 1: caught by Challenger: build\_failed, test\_count\_dropped. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/BootNettyRpc/io.github.forezp:boot-netty-rpc, attempt 2: caught by Challenger: framework\_too\_old. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/BootNettyRpc/io.github.forezp:boot-netty-rpc, attempt 3: caught by Challenger: golden\_output\_changed. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/copybook4java/dk.nversion:copybook4java: caught by sonar\_gate\_failed. sonar\_gate\_failed: new\_coverage 73.4 (LT 80); sonar\_gate\_failed: issue java:S8786 at copybook4java-codegen-maven-plugin/src/main/java/dk/nversion/copybook/codegen/CopyBookConverter.java:27: Simplify this regular expression to reduce its runtime, as it has super-linear performance due to backtrackin… The diff is in the local report.html.
- **refused** sunset-shift-fleet/microservice\_arch\_springcloud/com.github.fenixsoft:bookstore-microservice-springcloud: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/pizzeria/pzinsta:pizzeria: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/poli/com.shzlw.poli:poli: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/ratel/com.smallnico.ratel:landlords: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/spring-security-fundamentals/org.example:spring-security-fundamentals: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.
- **refused** sunset-shift-fleet/tool/cn.novelweb:tool: caught by approval\_denied: a person refused the merge. No evidence line was recorded. The diff is in the local report.html.

## Answered findings

- sunset-shift-fleet/simulator-google-sheets: answered the Gitar finding "Bug: Tests were run before the change, not after the Java 17 migration", and Gitar kept it.
- sunset-shift-fleet/traveler: answered the Gitar finding "Bug: Spring Framework forced to 5.3.39 on Boot 2.3.12 parent", and Gitar kept it.
- sunset-shift-fleet/traveler: answered the Gitar finding "Quality: Framework/Boot upgrade ships with no post-change test evidence", and Gitar kept it.
- sunset-shift-fleet/traveler: answered the Gitar finding "Bug: Spring Framework 5.3 override conflicts with Boot 2.3.12", and Gitar closed it.
- sunset-shift-fleet/traveler: answered the Gitar finding "Bug: spring-boot-maven-plugin 2.5.15 mismatches Boot 2.3.12 parent", and Gitar closed it.

## What went wrong

- 7 modules ended refused: sunset-shift-fleet/copybook4java/dk.nversion:copybook4java (sonar\_gate\_failed); sunset-shift-fleet/microservice\_arch\_springcloud/com.github.fenixsoft:bookstore-microservice-springcloud (approval\_denied: a person refused the merge); sunset-shift-fleet/pizzeria/pzinsta:pizzer…
- 55 modules parked, from 31 causes that need you, see Needs you.
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- sonar did not run: scan\_download\_failed: unknown answered 429 to the scan job of b1d3567d25f4…, also after 2 restarts of the scan: scan job scan ended failure for b1d3567d25f4… before SonarQube had a result: unknown answered 429
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: tlv: nothing to fuzz: no changed public entry point to fuzz; tlv-spring: nothing to fuzz: no changed public entry point to fuzz; tlv-spring-boot-starter: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: dust-core: nothing to fuzz: no changed public entry point to fuzz; dust-jaxrs: nothing to fuzz: no changed public entry point to fuzz; dust-jaxrs-resteasy: nothing to fuzz: no changed public entry point to fuzz; dust-servlet: nothing to fuzz: no changed…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.golden did not run: no entry point to call: 0 calls of 1 entry points; 1 unstable (company.CompanyController\#available()); 1 skipped (company.CompanyApplication\#main(java.lang.String\[\]))
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: tlv: nothing to fuzz: no changed public entry point to fuzz; tlv-spring: nothing to fuzz: no changed public entry point to fuzz; tlv-spring-boot-starter: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: bookstore-microservices-domain-account: nothing to fuzz: no changed public entry point to fuzz; bookstore-microservices-domain-payment: nothing to fuzz: no changed public entry point to fuzz; bookstore-microservices-domain-security: nothing to fuzz: no …
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.golden did not run: no entry point to call: 0 calls of 1 entry points; 1 unstable (company.CompanyController\#available()); 1 skipped (company.CompanyApplication\#main(java.lang.String\[\]))
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: landlords-client: nothing to fuzz: no changed public entry point to fuzz; landlords-server: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: dust-core: nothing to fuzz: no changed public entry point to fuzz; dust-jaxrs: nothing to fuzz: no changed public entry point to fuzz; dust-jaxrs-resteasy: nothing to fuzz: no changed public entry point to fuzz; dust-servlet: nothing to fuzz: no changed…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.golden did not run: the test class path could not be read: find artifact se.l4.dust:dust-base:pom:0.5-SNAPSHOT and 'parent.relativePath' points at wrong local POM &#64; line 5, column 10 -\> \[Help 2\] \[ERROR\] \[ERROR\] To see the full stack trace of the errors, re-run Maven with the -e switch. \[…
- challenger.fuzz did not run: the test class path could not be read: find artifact se.l4.dust:dust-base:pom:0.5-SNAPSHOT and 'parent.relativePath' points at wrong local POM &#64; line 5, column 10 -\> \[Help 2\] \[ERROR\] \[ERROR\] To see the full stack trace of the errors, re-run Maven with the -e switch. \[ER…
- challenger.package did not run: the old code does not package on the old JDK: an artifact the build needs could not be found online either: \[ERROR\] \[ERROR\] Some problems were encountered while processing the POMs: \[ERROR\] The build could not read 1 project -\> \[Help 1\] \[ERROR\] The project se.l4.dust…
- challenger.libraries\_read\_classes did not run: the module: no class path was resolved
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: tool-all: nothing to fuzz: no changed public entry point to fuzz; tool-annotation: nothing to fuzz: no changed public entry point to fuzz; tool-core: nothing to fuzz: no changed public entry point to fuzz; tool-ip: nothing to fuzz: no changed public ent…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.golden did not run: the test class path could not be read: find artifact se.l4.dust:dust-base:pom:0.5-SNAPSHOT and 'parent.relativePath' points at wrong local POM &#64; line 5, column 10 -\> \[Help 2\] \[ERROR\] \[ERROR\] To see the full stack trace of the errors, re-run Maven with the -e switch. \[…
- challenger.fuzz did not run: the test class path could not be read: find artifact se.l4.dust:dust-base:pom:0.5-SNAPSHOT and 'parent.relativePath' points at wrong local POM &#64; line 5, column 10 -\> \[Help 2\] \[ERROR\] \[ERROR\] To see the full stack trace of the errors, re-run Maven with the -e switch. \[ER…
- challenger.package did not run: the old code does not package on the old JDK: an artifact the build needs could not be found online either: \[ERROR\] \[ERROR\] Some problems were encountered while processing the POMs: \[ERROR\] The build could not read 1 project -\> \[Help 1\] \[ERROR\] The project se.l4.dust…
- challenger.libraries\_read\_classes did not run: the module: no class path was resolved
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: core: nothing to fuzz: no changed public entry point to fuzz; generator: nothing to fuzz: no changed public entry point to fuzz; quarkus/core/deployment: nothing to fuzz: no changed public entry point to fuzz; quarkus/core/runtime: nothing to fuzz: no c…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: core: nothing to fuzz: no changed public entry point to fuzz; generator: nothing to fuzz: no changed public entry point to fuzz; quarkus/core/deployment: nothing to fuzz: no changed public entry point to fuzz; quarkus/core/runtime: nothing to fuzz: no c…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.golden did not run: the test class path could not be read: failed. org.apache.commons.exec.ExecuteException: Process exited with an error: 1 (Exit value: 1) -\> \[Help 1\] \[ERROR\] \[ERROR\] To see the full stack trace of the errors, re-run Maven with the -e switch. \[ERROR\] Re-run Maven using …
- challenger.fuzz did not run: the test class path could not be read: failed. org.apache.commons.exec.ExecuteException: Process exited with an error: 1 (Exit value: 1) -\> \[Help 1\] \[ERROR\] \[ERROR\] To see the full stack trace of the errors, re-run Maven with the -e switch. \[ERROR\] Re-run Maven using th…
- challenger.framework\_reads\_classes did not run: module webapp: the test class path could not be read: t find artifact pzinsta:pizzeria:pom:0.0.1-SNAPSHOT and 'parent.relativePath' points at wrong local POM &#64; line 14, column 13 -\> \[Help 2\] \[ERROR\] \[ERROR\] To see the full stack trace of the errors, r…
- every\_refusal\_has\_evidence: failed, score 0.14.
- Weakest result of the night: Lowest check score: every\_refusal\_has\_evidence at 0.14. 6 of 7 refusals have no evidence.

## Not configured

- Not run, no key set (FI\_API\_KEY, FI\_SECRET\_KEY): task\_completion, function\_calling.

## Progress against end of life

- **Java 8 → 17**: 7 of 79 modules done (9%) ▱▱▱▱▱▱▱▱▱▱
  - Java 8 (Oracle Premier Support) ended 2022-03-31, 1,729 days ago. Source: <https://www.oracle.com/java/technologies/java-se-support-roadmap.html>

## Cost

- Spent $8.39, against a cap of $100.00. That is $1.20 per merged module.
- The night before (2026-12-23) spent $14.69.
- Tokens: 10.6M input, 138K output (Tirion)

Next night: 22:00 UTC, cap $100.00.
