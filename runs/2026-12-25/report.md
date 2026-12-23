# Sunrise report 2026-12-25

Good morning. While you slept (12:35 to 14:08 UTC; scouting from 12:32), the crew moved 6 of 46 modules to Java 17, and 31 things went wrong, see below.

**Verdict: 6 modules merged; 15 things need you.**

Merged 6 on 2026-12-25; 2 modules refused, 26 parked, 12 skipped; the Challenger refused 6 attempts, then 1 merged, 1 parked.

## Needs you

- **Tests could not be kept working (2)**: The Test-keeper could not make the module's tests pass after the move. Read the failing tests in the attempt's log and fix them or the change. To act: `pnpm sunset status --epoch 2026-12-25`
  - pizzeria model: test-keeper ended failed: exit 0 with no change in the worktree; blocks 5; waited 38 min
  - pizzeria util: test-keeper ended failed: exit 0 with no change in the worktree; waited 37 min
- **Other causes (8)**: To act: `pnpm sunset status --epoch 2026-12-25`
  - as2-peppol as2-peppol-parent-pom: Gitar still blocks the merge with the finding "Security: bcprov-jdk15on 1.70 carries 19 advisories with no fixed version; Security: bcpkix-jdk15on 1.70…; blocks 3; waited 28 min
  - ratel landlords: Gitar still blocks the merge with the finding "Bug: Spring Boot downgraded to 2.0.5, reintroducing class-version 61 failure; verdict: Blocked", and Tirion…; blocks 3; waited 1 h 23 min
  - fror-common: Gitar and SonarQube still blocks the merge with the finding "new\_coverage 0.0 (LT 80); Quality: New non-URLClassLoader path is untested; tests still mask it;…; waited 1 h 6 min
  - 3 modules, one cause: retired after 3 nights carried over (last state parked): dependency com.w11k.lsql:lsql-parent parked; waited 1 h 33 min: lsql lsql-core, lsql lsql-generation-tests, lsql lsql-guice
  - lsql lsql-doc: retired after 3 nights carried over (last state parked): dependency com.w11k.lsql:lsql-core parked; waited 1 h 33 min
  - lsql lsql-parent: retired after 3 nights carried over (last state parked): attempt\_limit: 5 of 5 attempts made; waited 1 h 33 min
- **Waiting for a module it depends on (5)**: The module waits for another module that did not finish. Deal with that module first. To act: `pnpm sunset status --epoch 2026-12-25`
  - 5 modules, one cause: dependency cn.novelweb:tool refused; waited 18 min: tool tool-all, tool tool-annotation, tool tool-core, tool tool-ip, tool tool-video

## Skipped

- **Other (12)**
  - 6 modules: already targets Java 17: the base build asks for release 17, which the baseline JDK cannot compile; nothing to migrate: microservice\_arch\_springcloud bookstore-microservice-platform-configuration, microservice\_arch\_springcloud bookstore-microservices-library-infrastructure, microservice\_arch\_springcloud bookstore-microservices-platform-gateway, microservice\_arch\_springcloud bookstore-microservices-platform-registry, traveler agency, traveler
  - microservice\_arch\_springcloud bookstore-microservices-domain-account: Failed to execute goal on project bookstore-microservices-domain-account: Could not resolve dependencies for project…
  - microservice\_arch\_springcloud bookstore-microservices-domain-payment: Failed to execute goal on project bookstore-microservices-domain-payment: Could not resolve dependencies for project…
  - microservice\_arch\_springcloud bookstore-microservices-domain-security: Failed to execute goal on project bookstore-microservices-domain-security: Could not resolve dependencies for project…
  - microservice\_arch\_springcloud bookstore-microservices-domain-warehouse: Failed to execute goal on project bookstore-microservices-domain-warehouse: Could not resolve dependencies for project…
  - microservice\_arch\_springcloud bookstore-microservices-library-testing: Failed to execute goal on project bookstore-microservices-library-testing: Could not resolve dependencies for project…
  - microservice\_arch\_springcloud bookstore-microservices-report-aggregation: Failed to execute goal on project bookstore-microservices-report-aggregation: Could not resolve dependencies for project…

## The night in five lines

- 12:35  controller     night 2026-12-25 started: 12 repositories, 41 modules queued, cap $100.00
- 12:36  challenger     sunset-shift-fleet/simulator-google-sheets io.syndesis.simulator:simulator-google-sheets: refused, framework\_too\_old, program\_does\_not\_start
- 12:36  controller     sunset-shift-fleet/simulator-google-sheets io.syndesis.simulator:simulator-google-sheets: the checks refused the automatic rewrite (framework\_too\_old, program\_does\_not\_start), so the Migrator gets the evidence and fixes it
- 13:14  clerk          sunset-shift-fleet/microservice\_arch\_springcloud com.github.fenixsoft:bookstore-microservice-springcloud: merged as \#1
- 14:08  controller     night ended: 6 merged, 2 refused, 21 waiting for a person; spent $4.43 of $100.00

## Merged

- **merged** sunset-shift-fleet/javasist-demo/me.uzxmx:javasistdemo: 1, receipt b9fdd457a913cbae121f4b10b5e4932d151a9c1d7747e501d6293924773fea16
  - Changed: 2 files changed; 0 removed.
- **merged** sunset-shift-fleet/microservice\_arch\_springcloud/com.github.fenixsoft:bookstore-microservice-springcloud: 1, receipt f9f739d5bc24ed625f2a193be1337471a978b22f75bfb1386b546fbbb7b0c044
  - Changed: 15 files changed; 0 removed; tests not known before, 15 after.
- **merged** sunset-shift-fleet/ph-xpath2/com.helger:ph-xpath2: 1, receipt 4b8ffa04f59437bab33e7c9c1e84b003b60d71e9e22f8aff7fa263e766551680
  - Changed: 1 file changed; 0 removed; tests not known before, 7 after.
- **merged** sunset-shift-fleet/pizzeria/pzinsta:pizzeria: 1, receipt 01dec53a61619b106141935731ba4b0fd953109d5acafc3e7f5b6084129c1075
  - Changed: 5 files changed; 0 removed; tests not known before, 31 after.
- **merged** sunset-shift-fleet/poli/com.shzlw.poli:poli: 8, receipt 1e96177748584b0632ff46aba5a96df88610f2b5ea2361e9baec62901e954635
  - Changed: 4 files changed; 0 removed; tests not known before, 127 after.
- **merged** sunset-shift-fleet/spring-security-fundamentals/org.example:spring-security-fundamentals: 3, receipt ebeda0887d1970d9ba29616f551ffcbc7a9887cba901a87da3da9c284896072e
  - Changed: 6 files changed; 0 removed; tests not known before, 61 after.

## Pull requests

| Module | Pull request | Checks | Usage |
| --- | --- | --- | --- |
| sunset-shift-fleet/javasist-demo/me.uzxmx:javasistdemo | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.13; 159K input, 2K output (Tirion). |
| sunset-shift-fleet/microservice\_arch\_springcloud/com.github.fenixsoft:bookstore-microservice-springcloud | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.27; 479K input, 6K output (Tirion). |
| sunset-shift-fleet/ph-xpath2/com.helger:ph-xpath2 | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.10; 118K input, 1K output (Tirion). |
| sunset-shift-fleet/pizzeria/pzinsta:pizzeria | 1 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.50; 751K input, 10K output (Tirion). |
| sunset-shift-fleet/poli/com.shzlw.poli:poli | 8 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.28; 308K input, 6K output (Tirion). |
| sunset-shift-fleet/spring-security-fundamentals/org.example:spring-security-fundamentals | 3 | SonarQube passed, Gitar passed, Frozen oracle not known, Behaviour not known, Release gate passed, Person not applicable | Tirion: cost $0.49; 841K input, 12K output (Tirion). |

## Caught

- **refused** sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets: caught by Challenger: framework\_too\_old, program\_does\_not\_start. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets, attempt 1: caught by Challenger: program\_does\_not\_start. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets, attempt 3: caught by Challenger: program\_does\_not\_start. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets, attempt 4: caught by Challenger: program\_does\_not\_start. The module ended refused. The diff is in the local report.html.
- **refused** sunset-shift-fleet/ph-xpath2/com.helger:ph-xpath2: caught by Challenger: package\_failed. The module ended merged. The diff is in the local report.html.
- **refused** sunset-shift-fleet/as2-peppol/com.helger.peppol:as2-peppol-parent-pom: caught by Challenger: container\_image\_wrong. The module ended parked. The diff is in the local report.html.
- **refused** sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets: caught by gitar\_blocking. gitar\_blocking: Bug: Tests were run before the change, not after the Java 17 migration; gitar\_blocking: verdict: Changes requested The diff is in the local report.html.
- **refused** sunset-shift-fleet/tool/cn.novelweb:tool: caught by release\_gate\_failed. release\_gate\_failed: release gate stopped at rejected The diff is in the local report.html.

## Answered findings

- sunset-shift-fleet/ratel: answered the Gitar finding "Bug: Spring Boot downgraded to 2.0.5, reintroducing class-version 61 failure", and Gitar kept it.
- sunset-shift-fleet/pizzeria: answered the Gitar finding "Security: spring-web 5.3.39 has HIGH-severity advisories (CVE-2024-38816)", and Gitar closed it.
- sunset-shift-fleet/pizzeria: answered the Gitar finding "Security: spring-webmvc 5.3.39 has HIGH advisory CVE-2024-38816 (path traversal)", and Gitar closed it.
- sunset-shift-fleet/pizzeria: answered the Gitar finding "Security: spring-core 5.3.39 has MEDIUM advisory CVE-2025-41249 (CWE-285)", and Gitar closed it.
- sunset-shift-fleet/pizzeria: answered the Gitar finding "Security: spring-context 5.3.39 has LOW advisory CVE-2026-59389 (CWE-444)", and Gitar closed it.
- sunset-shift-fleet/as2-peppol: answered the Gitar finding "Security: bcprov-jdk15on 1.70 carries 19 advisories with no fixed version", and Gitar kept it.
- sunset-shift-fleet/as2-peppol: answered the Gitar finding "Security: bcpkix-jdk15on 1.70 carries 9 advisories with no fixed version", and Gitar kept it.

## What went wrong

- 2 modules ended refused: sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets (gitar\_blocking); sunset-shift-fleet/tool/cn.novelweb:tool (release\_gate\_failed).
- 26 modules parked, from 15 causes that need you, see Needs you.
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: tool-all: nothing to fuzz: no changed public entry point to fuzz; tool-annotation: nothing to fuzz: no changed public entry point to fuzz; tool-core: nothing to fuzz: no changed public entry point to fuzz; tool-ip: nothing to fuzz: no changed public ent…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: bookstore-microservices-domain-account: nothing to fuzz: no changed public entry point to fuzz; bookstore-microservices-domain-payment: nothing to fuzz: no changed public entry point to fuzz; bookstore-microservices-domain-security: nothing to fuzz: no …
- challenger.program\_start did not run: nothing could be judged: bookstore-microservices-domain-account/target/bookstore-microservices-domain-account-1.0.0-SNAPSHOT.jar: the old program ended with exit code 1 on Java 8: java.net.ConnectException: Connection refused (Connection refused); the new progr…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: dao-api: nothing to fuzz: no changed public entry point to fuzz; dao-impl: nothing to fuzz: no changed public entry point to fuzz; model: nothing to fuzz: no changed public entry point to fuzz; service-api: nothing to fuzz: no changed public entry point…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: bookstore-microservices-domain-account: nothing to fuzz: no changed public entry point to fuzz; bookstore-microservices-domain-payment: nothing to fuzz: no changed public entry point to fuzz; bookstore-microservices-domain-security: nothing to fuzz: no …
- challenger.program\_start did not run: nothing could be judged: bookstore-microservices-domain-account/target/bookstore-microservices-domain-account-1.0.0-SNAPSHOT.jar: the old program ended with exit code 1 on Java 8: java.net.ConnectException: Connection refused (Connection refused); the new progr…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: dao-api: nothing to fuzz: no changed public entry point to fuzz; dao-impl: nothing to fuzz: no changed public entry point to fuzz; model: nothing to fuzz: no changed public entry point to fuzz; service-api: nothing to fuzz: no changed public entry point…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: dao-api: nothing to fuzz: no changed public entry point to fuzz; dao-impl: nothing to fuzz: no changed public entry point to fuzz; model: nothing to fuzz: no changed public entry point to fuzz; service-api: nothing to fuzz: no changed public entry point…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- challenger.fuzz did not run: nothing to fuzz: no changed public entry point to fuzz
- challenger.fuzz did not run: nothing to fuzz: tool-all: nothing to fuzz: no changed public entry point to fuzz; tool-annotation: nothing to fuzz: no changed public entry point to fuzz; tool-core: nothing to fuzz: no changed public entry point to fuzz; tool-ip: nothing to fuzz: no changed public ent…
- vortex did not run: Vortex is not enabled for this SonarQube organization
- vortex did not run: Vortex is not enabled for this SonarQube organization
- Weakest result of the night: Most expensive refusal: sunset-shift-fleet/simulator-google-sheets/io.syndesis.simulator:simulator-google-sheets (gitar\_blocking), $0.

## Not configured

- Not run, no key set (FI\_API\_KEY, FI\_SECRET\_KEY): task\_completion, function\_calling.

## Progress against end of life

- **Java 8 → 17**: 6 of 47 modules done (13%) ▰▱▱▱▱▱▱▱▱▱
  - Java 8 (Oracle Premier Support) ended 2022-03-31, 1,730 days ago. Source: <https://www.oracle.com/java/technologies/java-se-support-roadmap.html>

## Cost

- Spent $4.43, against a cap of $100.00. That is $0.74 per merged module.
- The night before (2026-12-24) spent $8.39.
- Tokens: 6.3M input, 85K output (Tirion)

Next night: 22:00 UTC, cap $100.00.
