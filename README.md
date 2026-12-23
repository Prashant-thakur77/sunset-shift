# Sunset Shift

![Sunset Shift: clock out at sunset, wake up migrated](docs/img/sunset-shift.png)

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=Prashant-thakur77_sunset-shift&metric=alert_status)](https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=Prashant-thakur77_sunset-shift&metric=coverage)](https://sonarcloud.io/component_measures?id=Prashant-thakur77_sunset-shift&metric=coverage)
[![CI](https://github.com/Prashant-thakur77/sunset-shift/actions/workflows/ci.yml/badge.svg)](https://github.com/Prashant-thakur77/sunset-shift/actions/workflows/ci.yml)
[![Licence: Apache 2.0](https://img.shields.io/badge/licence-Apache%202.0-blue)](LICENSE)

**Old code keeps running until the day it can't be updated any more, and the upgrade waits because nobody has a free
week for it.** Sunset Shift is a crew of agents that does that upgrade at night, one module at a time, and merges only
what independent checks accept.

```sh
npx sunset-shift scan apache/commons-cli   # what a night would do with a repository; no key, changes nothing
```

You clock out with a nightly budget. In the morning there is one report: what merged, what was refused and why, and
what needs you. Today it moves Java 8 to Java 17, with packs for Java 21, JUnit 5 and Spring Boot 3.

[Website](https://sunset-shift.prashantthakur.dev) ·
[Every report and log](https://sunset-shift.prashantthakur.dev/reports/) ·
[A morning report](https://github.com/sunset-shift-fleet/night-reports/issues/4) ·
[For judges, in two minutes](JUDGES.md) ·
[Our answer to each judging criterion](docs/scoring/README.md) ·
[SonarQube project](https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift)

## In numbers

| | |
| --- | --- |
| **62** | Java 17 migrations merged, in our forks of 61 public repositories. 23 of them in one night, 7 h 07 min without a restart |
| **0** | new SonarQube issues and new security hotspots in all of them |
| **200** | forced kills of the crew or one of its workers, against local stand-ins for GitHub and Tirion. No write was sent twice and no module was lost |
| **493** | Tirion runs that built it, through 144 pull requests in one week. The crew started 379 more in its last night |
| **3,081** | automated tests, and 11 cheating patches, each refused for the right reason |
| **12,046** | calls that compared the old and the merged versions. 19 of 23 repositories answer the same, and the [2 that differ](#called-again-after-the-merge) are explained |

Every figure has its file in [the full table](#at-a-glance) below. How the week went: [the six days](docs/six-days.md).

## Four tools carry it

| Tool | Its job here | Its best moment | Without it |
| --- | --- | --- | --- |
| [**Tirion**](docs/sponsors/tirion.md) | Writes every change that needs judgement, by day on this repository and by night on others | Refused twice on [para#1](https://github.com/sunset-shift-fleet/para/pull/1), it cut its own patch from 35 files to 6, and that one merged | Work stops where the ready-made rewrite rules stop |
| [**SonarQube**](docs/sponsors/sonarqube.md) | Its quality gate decides what may merge, here and in the repositories it migrates | Refused 57 patches in one night, 23 that every other check had let through | The agent has no outside measure |
| [**Omega**](docs/sponsors/omega.md) | Runs the night: one durable run per module, handed from agent to agent, with a journal under every write | 200 kills, 0 repeated writes. With the journal check off, 3 of 5 kills sent a write twice | A crash loses the night |
| [**Gitar**](docs/sponsors/gitar.md) | Reviews every pull request like a careful colleague | Found an endless loop in [mapper#1](https://github.com/sunset-shift-fleet/mapper/pull/1) that 86 passing tests had missed | Faults no test covers get merged |

Each name links to a page with how much we used the tool, how deeply, the best things it did, and what we would ask
its team for.

## What makes it different

- The tests are frozen before the first change, so the author cannot weaken them.
- The agent that writes is never the one that judges.
- A refusal goes back as evidence for the next attempt.
- It can be killed at any point, and nothing is sent twice.
- A green build is not the end: it calls the old and the new version and compares the answers.

It finishes fewer repositories than simpler ways, and [we publish that number too](docs/how-it-differs.md#what-we-measured).

| Read more | |
| --- | --- |
| [Why it matters](docs/why-it-matters.md) | The pain, who has it, how big it is, why now, and where this is heading |
| [How it differs](docs/how-it-differs.md) | Compared with doing it by hand, recipes, one agent run and dependency bots |
| [What we tested](docs/tests.md) | The tests, the kills, the cheats, the benchmark, the calls after the merge |
| [The scoring pages](docs/scoring/README.md) | One page per criterion: what is good, where it falls short, what comes next |

## Who it is for

Teams that still run services on Java 8 and know the upgrade has to happen, but never have a free
week for it. The work is wide and dull: hundreds of small changes across many modules, each easy to
get slightly wrong. Sunset Shift does it at night, inside a budget you set, and hands you pull
requests that independent checks have already accepted.

It fits a platform team with dozens of repositories as well as one developer with one old service.
Where a repository has tests, the new code is held to them. Before anything changes, the crew also
records how the old code behaves, so it can be held to that too.

## At a glance

Each figure is counted from the file named beside it, or read from SonarQube Cloud on 23 December 2026.

| What | Figure | Where it comes from |
| --- | --- | --- |
| Duplicate writes after forced crashes | 0 in 200 kills, 44 of them during a write and 45 just after one; no module lost, back at work in 7.7 s at most; when the crew does not ask the remote what already arrived, 5 kills sent 3 duplicates | `results/chaos.csv`, `results/chaos-control.csv` |
| Pull requests that built the crew, each through the SonarQube gate | 144. SonarQube's gate failed 15 of them before they merged, CI failed 15, and Gitar raised findings on 92; Tirion runs fixed 51 of those. 114 have a journal entry with each finding and its fix. The gate never saw the last commit of one, #102, by itself: it was merged as part of #103 | [`docs/EVIDENCE.md`](docs/EVIDENCE.md), read from GitHub's check runs; `docs/build-journal.md` |
| Gitar findings while building it | 170 rows in the journal (a row can group several findings), 144 of them with the result Fixed, Replaced or Removed | `docs/build-journal.md`, rows whose source is Gitar, approvals left out |
| SonarQube Cloud on main | Gate passed, 92.3% coverage, 0 bugs, 0 vulnerabilities, 0 open issues, 56,690 lines | [project page](https://sonarcloud.io/project/overview?id=Prashant-thakur77_sunset-shift) |
| Omega parts in the code | 33 that a night uses, each with the file that calls it, and 6 that are built and not connected yet | [`docs/omega-map.md`](docs/omega-map.md) |
| Tirion runs that wrote the crew itself (the night's own runs are not in it) | 493, $303.19 estimated, failed runs included | [`docs/tirion-runs.md`](docs/tirion-runs.md) |
| Java 8 to 17 migrations merged after every check passed | 62, in 61 repositories, listed in [What it has merged](#what-it-has-merged) | the pull requests in [sunset-shift-fleet](https://github.com/sunset-shift-fleet) |
| SonarQube on those merged migrations | Gate passed on 62 of 62. 0 new issues and 0 new security hotspots in 1046 new lines | [`results/merged-sonar.csv`](results/merged-sonar.csv), read from SonarQube Cloud per pull request |
| The 23 migrations of the last night, called again after the merge | 12,046 calls to the old build on Java 8 and to the merged one on Java 17. 19 repositories answer the same, 2 differ ([why](#called-again-after-the-merge)), 2 have nothing the check can call | [`results/recheck.csv`](results/recheck.csv), from `pnpm sunset recheck` |
| Patches MigrationBench accepts, put through the crew's checks | 11 patches, 7 of them could be judged. 2 of the 7, both for one repository, have a green build and an application that no longer starts ([details](#measuring-it)) | [`results/passing-patches-fresh-3-ABD.csv`](results/passing-patches-fresh-3-ABD.csv) |
| MigrationBench minimal migration, 20 repositories drawn before any of the three methods ran on them | Recipes alone 5 of 19, one Tirion run 6 of 18, Sunset Shift 2 of 19. The crew had two migrations ready to merge, and the evaluator accepts both. [Why it finishes fewer](#measuring-it) | [`results/eval-fresh-3-ABD.csv`](results/eval-fresh-3-ABD.csv) |

The website's [What carries the night](https://sunset-shift.prashantthakur.dev/stack/) page shows
where Omega, SonarQube, Gitar and Tirion each do their part, with links to the code.

## What it has merged

The fleet is 156 public Java 8 repositories, forked into
[sunset-shift-fleet](https://github.com/sunset-shift-fleet). Each pull request below was opened by
the crew and merged after SonarQube, Gitar, the frozen tests and the behaviour checks accepted the
same commit. In 15 of the 23 merged on the long night the behaviour check had compared nothing, so all 23 were
[compared again afterwards](#called-again-after-the-merge). They are 62 migrations in 61 repositories. 23 of them were merged in one night, 22 December, while the crew ran for 7 h 07 min
without a restart. 11 were merged in day runs before it and 28 in [day runs after it](docs/build-journal.md#day-runs-23-december-2026-utc).

The first merge into a repository needs a yes from outside the crew. The owner gave one, and the coding
assistant named in [Tools and models](#tools-and-models-used-to-build-it) gave the others for the owner. For most of that night's requests it also ran the old version on
Java 8 and the new one on Java 17 and compared them. That refused 11 migrations that every automatic
check had accepted. The crew then got checks for what had been missed and was asked for those repositories
again: 10 of the 11 came back with a patch that works, and are merged. [Each decision and its reason](docs/build-journal.md#who-approves) is in the
journal, and so is [what the crew's own checks missed](docs/build-journal.md#what-every-check-missed).

Three loops from that night, each on a public pull request:

- [para#1](https://github.com/sunset-shift-fleet/para/pull/1): SonarQube refused the first two patches, 35
  files with 28.5% and then 27.0% of the new code covered. Tirion took its optional rewrites back and left six build
  files. The old server and the new one gave the same answers to 299 requests.
- [mapper#1](https://github.com/sunset-shift-fleet/mapper/pull/1): a recipe turned a cast inside a loop
  into a variable that never changes, so a nested value looped for ever. All 86 tests passed. Gitar named
  the loop and Tirion removed it. It was merged nine hours later, as three lines of its build file.
- [apollo#1](https://github.com/sunset-shift-fleet/apollo/pull/1): 466 tests passed, but the patch told a
  dependency check to ignore two libraries. The rule that checks are never weakened refused it.

<details>
<summary>Every merged migration, with what had to change</summary>

<!-- merged:start -->
| Repository | What had to change | Files | Merged (UTC) |
| --- | --- | --- | --- |
| [blog-2014-12-06-mock-spring-bean#1](https://github.com/sunset-shift-fleet/blog-2014-12-06-mock-spring-bean/pull/1) | Java 17, and a JVM option for the tests. The application needs the same option (`--add-opens java.base/java.lang=ALL-UNNAMED`) to start on Java 17, because it stays on Spring 4.0 | 1 (+10 −1) | 22 December, 09:33 |
| [spring-boot-helloWorld#1](https://github.com/sunset-shift-fleet/spring-boot-helloWorld/pull/1) | Spring Boot 2.1.3 to 2.7.18, the Docker image moved to Java 17, the JUnit 4 engine kept so the old tests still run | 2 (+9 −3) | 22 December, 11:50 |
| [excel-streaming-reader#1](https://github.com/sunset-shift-fleet/excel-streaming-reader/pull/1) | Compiler plugin 3.1 to 3.16.0, Javadoc plugin 2.10.1 to 3.2.0, one pattern match | 3 (+6 −7) | 22 December, 14:10 |
| [Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito#1](https://github.com/sunset-shift-fleet/Master-Java-Unit-Testing-with-Spring-Boot-and-Mockito/pull/1) | Spring Boot 2.4.0 to 2.5.14, and one setting that keeps the old order of `data.sql` | 2 (+5 −2) | 22 December, 14:11 |
| [contargo-types#1](https://github.com/sunset-shift-fleet/contargo-types/pull/1) | Compiler plugin 3.5.1 to 3.16.0 with a Java 17 release, Mockito 1.10.19 to 3.12.4 | 1 (+4 −5) | 22 December, 14:26 |
| [liquibase-linter#1](https://github.com/sunset-shift-fleet/liquibase-linter/pull/1) | Compiler release 17, PMD plugin 3.12.0 to 3.28.0, and the code its newer rules asked for | 9 (+23 −29) | 22 December, 15:08 |
| [pheno4j#1](https://github.com/sunset-shift-fleet/pheno4j/pull/1) | PowerMock 1.6.6 to 2.0.9, and the bundled Neo4j started in its own JVM with the options Java 17 needs | 3 (+34 −16) | 22 December, 15:10 |
| [fhnw-verneauth#1](https://github.com/sunset-shift-fleet/fhnw-verneauth/pull/1) | Spring Boot 2.3.3 to 2.5.5, two Docker images moved to Java 17, the JUnit 4 engine kept | 3 (+10 −5) | 22 December, 15:11 |
| [config-server#1](https://github.com/sunset-shift-fleet/config-server/pull/1) | Spring Boot 2.1.1 to 2.7.18 with its Spring Cloud line, the JUnit 4 engine kept | 1 (+10 −11) | 22 December, 15:41 |
| [kotlin-aspectj-maven-example#1](https://github.com/sunset-shift-fleet/kotlin-aspectj-maven-example/pull/1) | Kotlin 1.3.40 to 1.6.0, AspectJ 1.9.1 to 1.9.8, repository addresses to https | 1 (+10 −11) | 22 December, 15:43 |
| [oauth2-with-jira#1](https://github.com/sunset-shift-fleet/oauth2-with-jira/pull/1) | Spring Boot 2.1.2 to 2.7.18 with its OAuth module, the CircleCI image moved to JDK 17, JUnit 4 kept | 2 (+20 −4) | 22 December, 15:54 |
| [Just-Evaluator#1](https://github.com/sunset-shift-fleet/Just-Evaluator/pull/1) | Lombok 1.12.6 to 1.18.48, the compiler plugin to 3.16.0, the CI image to JDK 17, and one reflection call that Java 17 no longer allows | 3 (+27 −9) | 22 December, 22:30 |
| [jcommander-spring-boot-starter#1](https://github.com/sunset-shift-fleet/jcommander-spring-boot-starter/pull/1) | Java 17, and Spring Framework 5.3.11, because 5.2 cannot read Java 17 classes | 1 (+3 −0) | 22 December, 22:35 |
| [mvp4g2#1](https://github.com/sunset-shift-fleet/mvp4g2/pull/1) | Compiler plugin 3.6.1 to 3.16.0, the annotation API that left the JDK added back, and the compiler exports its processor tests need | 3 (+29 −8) | 22 December, 22:46 |
| [signer#2](https://github.com/sunset-shift-fleet/signer/pull/2) | Spring Boot 2.2.4 to 2.5.5, and a pinned Spring version removed so that one line decides | 1 (+2 −3) | 22 December, 23:01 |
| [a-vaadin-helper#2](https://github.com/sunset-shift-fleet/a-vaadin-helper/pull/2) | Java 17, and Byte Buddy 1.12.23, because the managed 1.10.1 cannot read Java 17 classes | 1 (+5 −2) | 22 December, 23:26 |
| [grizzly-spring-boot-starter#1](https://github.com/sunset-shift-fleet/grizzly-spring-boot-starter/pull/1) | Compiler plugin 2.3.2 to 3.16.0, and the inject API declared where it is used | 3 (+9 −6) | 22 December, 23:30 |
| [tomcat_exporter#1](https://github.com/sunset-shift-fleet/tomcat_exporter/pull/1) | Java 17, and the WAR plugin 3.2.3 to 3.5.1, which runs on it | 2 (+3 −3) | 22 December, 23:43 |
| [spring-graphql-sample#2](https://github.com/sunset-shift-fleet/spring-graphql-sample/pull/2) | Spring Boot 2.3.1 to 2.5.5, the JUnit 4 engine kept, and one setting that keeps the old order of `data.sql` | 2 (+11 −2) | 22 December, 23:44 |
| [simple-json-rpc#1](https://github.com/sunset-shift-fleet/simple-json-rpc/pull/1) | Compiler plugin 3.10.0 to 3.16.0 with a Java 17 release, and one pattern match | 2 (+4 −5) | 22 December, 23:58 |
| [cryptid-java#1](https://github.com/sunset-shift-fleet/cryptid-java/pull/1) | JAXB 2.2.11 to 2.3.9 under its maintained names, the compiler plugin 3.7.0 to 3.16.0, JaCoCo 0.8.3 to 0.8.16, and two calls to newer APIs | 4 (+15 −21) | 23 December, 00:23 |
| [armor#1](https://github.com/sunset-shift-fleet/armor/pull/1) | Compiler plugin 3.8.0 to 3.16.0 with a Java 17 release; nothing else was needed | 1 (+2 −3) | 23 December, 00:24 |
| [mesos-rxjava#1](https://github.com/sunset-shift-fleet/mesos-rxjava/pull/1) | Compiler plugin 3.7.0 to 3.16.0 with a Java 17 release for six modules, and two uses of newer `Optional` methods | 3 (+5 −7) | 23 December, 00:24 |
| [spring-boot-hashids#1](https://github.com/sunset-shift-fleet/spring-boot-hashids/pull/1) | Spring Boot 2.1.1 to 2.5.5 in the library and its demo, and the annotation library that Java 11 removed, with the scope corrected after review | 3 (+19 −3) | 23 December, 00:45 |
| [iyzico-kafka-demo#1](https://github.com/sunset-shift-fleet/iyzico-kafka-demo/pull/1) | Spring Boot 2.1 to 2.5.5 in two services that talk over Kafka, Spring Kafka 2.2 to the version that fits, and the producer callbacks rewritten for it | 3 (+17 −8) | 23 December, 01:06 |
| [logsight#1](https://github.com/sunset-shift-fleet/logsight/pull/1) | Spring Boot 2.2.5 to 2.5.5 across four modules, with the MySQL driver kept at its version | 4 (+7 −5) | 23 December, 01:19 |
| [ReflecT#1](https://github.com/sunset-shift-fleet/ReflecT/pull/1) | Compiler plugin 3.2 to 3.16.0 with a Java 17 release for six modules; the optional rewrites in 21 more files dropped after SonarQube refused them | 2 (+4 −5) | 23 December, 01:27 |
| [boku-http-auth#1](https://github.com/sunset-shift-fleet/boku-http-auth/pull/1) | JAXB, which Java 11 removed, added to the client and the tools of a library that signs HTTP messages; Java 17 release and Mockito 1.10 to 3.12 | 5 (+32 −5) | 23 December, 01:53 |
| [digg#1](https://github.com/sunset-shift-fleet/digg/pull/1) | A utility library: Java 17 release with compiler plugin 3.16.0, and equivalent rewrites in 18 source files; objects saved by the old version still load | 19 (+48 −39) | 23 December, 03:35 |
| [fluentxml4j#1](https://github.com/sunset-shift-fleet/fluentxml4j/pull/1) | A fluent XML library: JAXB, which Java 11 removed, added back, Java 17 release and JaCoCo 0.8.16; the optional rewrites dropped after SonarQube refused them | 2 (+18 −4) | 23 December, 03:52 |
| [ph-css#1](https://github.com/sunset-shift-fleet/ph-css/pull/1) | A CSS parser and its Maven plugin: Java 17 through the parent POM and equivalent rewrites in two visitor classes; 524 sample stylesheets give the same output | 5 (+38 −34) | 23 December, 03:54 |
| [npm-proxy-adapter#1](https://github.com/sunset-shift-fleet/npm-proxy-adapter/pull/1) | A proxy for npm registries: Java 17 and one equivalent call; `npm install` through the running proxy checked on both versions | 2 (+6 −2) | 23 December, 04:05 |
| [para#1](https://github.com/sunset-shift-fleet/para/pull/1) | Backend server with an API, users, permissions and search (5 modules). The worker dropped its own style changes after SonarQube refused them | 6 (+27 −17) | 23 December, 04:34 |
| [enumstatemachine#1](https://github.com/sunset-shift-fleet/enumstatemachine/pull/1) | State machine examples on Spring Boot 2.2, moved to 2.5; every state with every event gives the same result | 1 (+8 −4) | 23 December, 04:37 |
| [lumen#1](https://github.com/sunset-shift-fleet/lumen/pull/1) | A small compiler. ASM 5.0.3 to 9.7, because the old one cannot read Java 17 classes; its opcode tables now go by name instead of by position | 3 (+30 −28) | 23 December, 07:27 |
| [rockpaperscissors#2](https://github.com/sunset-shift-fleet/rockpaperscissors/pull/2) | Java 17 in the compiler settings, JaCoCo 0.8.6 to 0.8.16, after 12 generated tests were merged first | 1 (+6 −3) | 23 December, 07:55 |
| [springmock#1](https://github.com/sunset-shift-fleet/springmock/pull/1) | Spring 4.3.18 to 5.3.3, Byte Buddy 1.7.1 to 1.11.22, and `javax.annotation` as a declared dependency | 7 (+36 −10) | 23 December, 08:41 |
| [process-control#1](https://github.com/sunset-shift-fleet/process-control/pull/1) | Compiler plugin 3.8.0 to 3.16.0 with a Java 17 release, build files only | 1 (+6 −8) | 23 December, 09:24 |
| [mapper#1](https://github.com/sunset-shift-fleet/mapper/pull/1) | MyBatis mapper library. Compiler plugin 3.8.1 to 3.16.0 and Java 17, three lines | 1 (+3 −3) | 23 December, 09:28 |
| [sqlMask#1](https://github.com/sunset-shift-fleet/sqlMask/pull/1) | Spring Boot 2.1.1 to 2.7.18, with Janino held at the version Calcite 1.16 needs | 2 (+19 −2) | 23 December, 09:43 |
| [fleetman-webapp#2](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/2) | Spring Boot 2.3.0 to 2.3.12 with Spring 5.3.39, Spring Cloud Hoxton.SR12, a JAXB library, the Docker image moved to Java 17. The night's first patch had been refused by hand | 2 (+20 −3) | 23 December, 10:14 |
| [jot#1](https://github.com/sunset-shift-fleet/jot/pull/1) | A Java agent. Byte Buddy 1.10.18 to 1.11.22, without which it watches nothing on Java 17. The night's first patch had been refused by hand | 1 (+5 −8) | 23 December, 10:14 |
| [jaxxy#1](https://github.com/sunset-shift-fleet/jaxxy/pull/1) | Spring Boot 2.4.0 to 2.5.15, Lombok 1.18.48 and the JAX-WS classes that Java 17 no longer brings. The night's first patch had been refused by hand | 3 (+28 −7) | 23 December, 10:19 |
| [SansOrm#1](https://github.com/sunset-shift-fleet/SansOrm/pull/1) | Database mapping library. Compiler plugin 3.3 to 3.16.0, Surefire 2.22.2, bundle plugin 2.5.0 to 5.1.9, JaCoCo 0.8.16, build file only | 1 (+5 −6) | 23 December, 10:43 |
| [TLVCodec#1](https://github.com/sunset-shift-fleet/TLVCodec/pull/1) | A codec with a Spring starter. Spring Boot 2.2.4 to 2.5.5, SpotBugs plugin 4.9.8.5, JaCoCo 0.8.16. The night's first patch had been refused by hand | 1 (+5 −5) | 23 December, 11:43 |
| [traveler#3](https://github.com/sunset-shift-fleet/traveler/pull/3) | Two Spring Cloud services. Spring Boot 2.2.4 to 2.3.12 in one of them, Hoxton.SR12 and Spring 5.3.39, build files only | 3 (+11 −4) | 23 December, 11:53 |
| [dust#1](https://github.com/sunset-shift-fleet/dust/pull/1) | Template library, two migrations. Guice 5.1.0 as a declared dependency, and compiled expressions are defined beside the caller's class, so no package has to be opened | 6 (+30 −5) | 23 December, 11:54 |
| [dust#2](https://github.com/sunset-shift-fleet/dust/pull/2) | Template library, two migrations. Guice 5.1.0 as a declared dependency, and compiled expressions are defined beside the caller's class, so no package has to be opened | 1 (+1 −1) | 23 December, 12:00 |
| [kafka-connect-jdbc-sink#1](https://github.com/sunset-shift-fleet/kafka-connect-jdbc-sink/pull/1) | Kafka Connect sink for three databases. Compiler plugin 3.8.1 to 3.16.0, Mockito 5.2.0, and three equal methods became one, which the review had asked for | 2 (+9 −23) | 23 December, 12:01 |
| [qute#1](https://github.com/sunset-shift-fleet/qute/pull/1) | Template engine with Quarkus extensions, 13 modules. ASM 9.1 in the generator, compiler plugin 3.7.0 to 3.16.0 and three `jakarta` API libraries as declared dependencies, build files only | 7 (+36 −5) | 23 December, 12:06 |
| [microservice_arch_springcloud#1](https://github.com/sunset-shift-fleet/microservice_arch_springcloud/pull/1) | Bookshop of seven Spring Cloud services. `jakarta.inject` as a declared dependency, four images to Java 17, and the payment service opens the package its Feign needs. Two earlier patches had been refused by hand | 15 (+77 −16) | 23 December, 13:14 |
| [ph-xpath2#1](https://github.com/sunset-shift-fleet/ph-xpath2/pull/1) | XPath 2 parser. `jakarta.annotation` as a declared dependency and bundle plugin 5.1.9, build file only | 1 (+9 −0) | 23 December, 13:16 |
| [poli#8](https://github.com/sunset-shift-fleet/poli/pull/8) | Reporting server. Spring Boot 2.2.6 to 2.7.18, two images to Java 17, Mockito 3.12.4, and a setting that keeps the message in its error answers. An earlier patch had been refused by hand | 4 (+24 −8) | 23 December, 13:18 |
| [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1) | Pizza shop, 7 modules. Spring 5.0.2 to 5.3.39, the JAXB libraries Hibernate needs, and its `Procfile` opens one package. Four earlier patches had been refused by hand | 5 (+24 −11) | 23 December, 13:29 |
| [javasist-demo#1](https://github.com/sunset-shift-fleet/javasist-demo/pull/1) | Changes annotations of loaded classes. Spring Boot 2.2.6 to 2.5.5, ByteBuddy agent 1.11.22, and one line in its class transformer. Two earlier patches had been refused by hand | 2 (+4 −3) | 23 December, 13:30 |
| [spring-security-fundamentals#3](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/3) | A greeting service with roles. Spring Boot 1.3.5 to 2.5.15, two small stand-ins for classes that Spring removed, and settings that keep its error message and its monitoring behind a role. Earlier patches had been refused by hand | 6 (+91 −22) | 23 December, 14:08 |
| [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1) | A card game for the terminal, server and client over Netty. Spring Boot 2.0.5 to 2.7.18, and four Docker images to Java 17. An earlier patch had been refused by hand | 5 (+14 −18) | 23 December, 14:30 |
| [as2-peppol#1](https://github.com/sunset-shift-fleet/as2-peppol/pull/1) | AS2 server and client for e-invoices. BouncyCastle 1.67 to 1.82, a JAXB runtime, the Docker image and Travis to Java 17. The night's first patch had been refused by hand | 6 (+87 −5) | 23 December, 14:31 |
| [tool#1](https://github.com/sunset-shift-fleet/tool/pull/1) | Utility library, 5 modules. Spring Boot 2.3.3 to 2.5.15, Lombok 1.18.48, `java.util.Base64` for a JDK-internal class, and one excluded library that hides JDK classes. Three earlier patches had been refused by hand | 7 (+32 −14) | 23 December, 14:32 |
| [get-kanban-simulation#2](https://github.com/sunset-shift-fleet/get-kanban-simulation/pull/2) | Simulation of a board game. Compiler plugin 3.7.0 to 3.16.0, EqualsVerifier 3.7.1, JaCoCo 0.8.16, build file only | 1 (+5 −5) | 23 December, 14:33 |
| [carbon-crypto-service#1](https://github.com/sunset-shift-fleet/carbon-crypto-service/pull/1) | Encryption bundles of a Java server. Java 17 in the build files, and the service descriptions written as files instead of generated ones. The night's first patch had been refused by hand | 5 (+23 −5) | 23 December, 14:47 |
| [kafka-sink-connector#2](https://github.com/sunset-shift-fleet/kafka-sink-connector/pull/2) | Kafka Connect sink that writes in batches. Java 17, Checkstyle plugin 3.6.0, JaCoCo 0.8.16, `jakarta.annotation`, and the Docker image moved from a Java 11 base to one that runs the new jar. An earlier patch had been refused by hand | 2 (+8 −8) | 23 December, 14:59 |
<!-- merged:end -->

</details>

## Called again after the merge

That night the behaviour check had a hole: in a repository with more than one module it compared the
parent, which has no classes. The hole is closed since
[#132](https://github.com/Prashant-thakur77/sunset-shift/pull/132), and the same check can now be run on a
migration that is already merged:

```sh
pnpm sunset recheck <owner/name> --base <sha before> --head <merged sha>
```

It builds both commits, calls the old code on Java 8 and the merged code on Java 17 with the same
arguments, and lists every answer that differs. Run on the 23 repositories merged in the night of 22 December, it made
12,046 calls ([`results/recheck.csv`](results/recheck.csv)). 19 repositories give the same answers. Two have
no method the check can call. Two differ:

- `iyzico-kafka-demo`: two methods that build Kafka objects throw when no broker address is set, where the
  old library made an object without one. In the running services Spring sets the address. Both services were
  run against a real broker before the merge.
- `ph-css`: a length that is not a number is written as `NaNch`, where Java 8 wrote `\ufffdch`. The old
  classes do the same on Java 17, so the change comes from Java and not from the patch.

## Try it in two minutes

No keys and no network: the remote and Tirion are local stand-ins. You need Node 22.18+ and pnpm 12.

```sh
git clone https://github.com/Prashant-thakur77/sunset-shift
cd sunset-shift
pnpm install --frozen-lockfile
scripts/judge-kill.sh --seed 12
```

This runs one night on the built-in fixtures, kills the whole crew with SIGKILL while it is opening a
pull request, starts it again and counts what reached the remote. The pull request is opened once.
To point the crew at your own repositories, see [Run it](#run-it).

## See what it would do with your repository

```sh
npx sunset-shift scan <folder, owner/name or https://github.com/owner/name> [--json]
```

From a clone of this repository the same command is `pnpm sunset scan`. The package is
[`sunset-shift`](https://www.npmjs.com/package/sunset-shift) on npm: one file, no dependencies.

This reads the repository without keys, config, a model or a build, and lists its modules in the order a night would take them, which ones need migrating and where the known trouble spots are. It changes and sends nothing.

On GitHub, two lines in a workflow put the same work order on the run's summary page. It needs no secret:

```yaml
- uses: actions/checkout@v7
- uses: Prashant-thakur77/sunset-shift@main
```

`with: repository:` takes a subfolder or another public repository. An example is
[this run on apache/commons-cli](https://github.com/sunset-shift-fleet/night-reports/actions/runs/51140177601).

## What you get in the morning

- One pull request per module that passed every check, merged or waiting for your yes.
- For each module that did not pass, the check that refused it and the evidence, in plain words.
- A report that opens with what needs you first, then the night in five lines, then what it cost.
  Each night's report is also opened as an issue, for example
  [the report for 22 December](https://github.com/sunset-shift-fleet/night-reports/issues/4).
- [Every report and log](https://sunset-shift.prashantthakur.dev/reports/) of the stored runs is on the website, with a
  search over each log and a list of all pull requests.

## It reports to Discord

The crew posts to a Discord channel through a webhook. It writes there for two reasons.
Before the first merge into a repository it asks, with the pull request, the commit and the two commands that approve or
reject it. This is the request for `para`, whose first two patches SonarQube had refused:

![The crew asks in Discord before it merges para, pull request 1](docs/img/discord-approval.png)

In the morning it sends the short report, with what went wrong in the first sentence. This one arrived at 05:10 UTC on
23 December, when the seven-hour night ended:

![The morning report of 22 December in Discord: 23 modules merged, 65 things went wrong, 142 need a person](docs/img/discord-report.png)

The stored runs in [`runs/`](runs/) hold 79 approval requests and 5 morning reports posted to Discord. On the run stored
as `2026-12-27`, Discord answered one post with an error 503. The crew logged it and carried on
with the night. Each accepted post is written down under its `ss:` mark, so a restarted crew does not send it again.
To count them yourself (35 of the requests and one report are from the long night, in a log of 8.7 MB):

```sh
cat runs/*/events.jsonl | grep -c '"kind":"chat.approval_requested"'   # 79
cat runs/*/events.jsonl | grep -c '"kind":"chat.report_posted"'        # 5
```

A webhook can post and cannot listen, so the answer is given on [Night Control](https://night.prashantthakur.dev) with a
token, or with the command in the message. To connect your own channel, set `DISCORD_WEBHOOK_URL` in `.env`;
[operating.md](docs/operating.md#connect-discord) has the steps. There is a Slack client too
(`SLACK_WEBHOOK_URL`), which has only been tested with stand-ins.

## Questions people ask

### Can it edit my tests to make them pass?

No. The original tests are frozen before any change. A hook refuses edits to them while Tirion
works, and the Challenger checks them again afterwards. The cheat patches it refuses are listed in
[a table below](#cheat-patches-the-challenger-refuses).

### Will it merge something broken?

A module merges only when SonarQube, Gitar, the frozen tests, the behaviour checks and the release
gate all accept the same commit. The first merge into a repository also waits for a person.
Everything else is refused, and the reason is written into the report.

Those checks are not enough yet, which is why that first yes exists. On the night of 22 December they
accepted 11 patches that turned out broken when the programs were run, and none of those patches was merged.
Most of what they had missed is [a check now](#honest-patches-that-still-break).

### What does it cost?

You set the cap with `NIGHT_BUDGET_USD` and `REPO_BUDGET_USD`, and the crew refuses to start
without one. It stops starting new modules at 80% of the cap. Mechanical changes are made by recipes
and cost nothing; only what the recipes leave goes to Tirion. In the benchmark, one Tirion run on
each of 29 repositories cost $2.51 in total ([results](#measuring-it)).

<!-- cost:start -->
The migrations merged so far, in 61 repositories, cost $67.48 of Tirion runs, every failed attempt included:
from $0.00 to $5.16, with a median of $0.83. The spend ledger also shows $12.67 for 19
Tirion sessions that failed to start on 21 December: the crew booked their reserve as spent, and stopped doing that in #89
([`results/merged-cost.csv`](results/merged-cost.csv)). Since the night of 22 December the crew runs on a
Claude plan, which bills no single run; for those runs the figure is Tirion's own estimate. The dates in its
`epochs` column are run labels: a day run got a later date than any night, so the two never share a
folder.
<!-- cost:end -->

### What leaves my machine?

The commands Tirion runs have no network and work in a disposable copy of the repository. Tirion
itself sends the code it works on to its model at Anthropic, through the Claude API or a Claude plan. Pushes, pull requests,
comments and chat messages go out through one gateway, `packages/core/src/effect.ts`, which records
each of them. SonarQube Cloud and Gitar then read the pull request, as they would any other.

### What if the machine dies in the middle of the night?

Run `pnpm sunset resume` and it carries on. Every outside write is journaled first and checked
against the remote after a restart, so nothing is sent twice. In 200 forced kills nothing was sent
twice; with that check turned off, 5 kills sent 3 duplicates
([`results/chaos.csv`](results/chaos.csv), [`results/chaos-control.csv`](results/chaos-control.csv)).

### Which languages does it support?

Java today: Java 8 to 17, with packs for Java 21, JUnit 5 and Spring Boot 3. Packs for Node, ESLint
and Python are planned but not built. On Maven a new migration is a folder of data, not new code:
[CONTRIBUTING.md](CONTRIBUTING.md) shows how to add one.

## For judges: where to see each part

| What you are checking | Where to see it |
|---|---|
| Built with Tirion | `docs/tirion-runs.md` lists every Tirion run that wrote this repository: session id, model, result and cost. `tasks/` holds the task each run worked from. |
| SonarQube on every change | Every pull request ran the SonarQube Cloud gate in CI. `docs/build-journal.md` records each one, including the pull requests the gate refused first and how Tirion fixed them. [`docs/EVIDENCE.md`](docs/EVIDENCE.md), generated by `pnpm evidence` from GitHub's own check runs, has one row per pull request that a check stopped, with the Tirion runs and commits that fixed it. |
| Tirion inside the night | The Migrator gives Tirion only the residue the codemods leave, headless, with no network. A `PreToolUse` hook (`--hooks-config`, built in `packages/tools/src/guard/hooks.ts` and written per module by `packages/crew/src/agents/migrator.ts`) refuses any edit to a frozen test while Tirion works, and the Challenger's hash check refuses it again afterwards. |
| Omega | One Omega durable run per module, Tirion under Omega's `SubagentSupervisor`, one spend ledger for the night, and the side-effect ledger under every external write. [`docs/omega-map.md`](docs/omega-map.md) lists each Omega part, with its file and line, and says which are not connected yet. |
| Pull the plug | `scripts/judge-kill.sh --seed 12`: about two minutes, no keys, no network. `JUDGES.md` walks through the output. CI also runs `scripts/chaos-soak.sh --kills 10` on every pull request and every push to main, with the run id as the seed ([workflow](.github/workflows/ci.yml), [runs](https://github.com/Prashant-thakur77/sunset-shift/actions/workflows/ci.yml)). |
| Real restarts | In the day run [`runs/2026-12-23/`](runs/2026-12-23/) the crew's process ended twice while it worked on real GitHub, and five modules went on from their checkpoints. [`docs/chaos.md`](docs/chaos.md#two-real-restarts) has the commands that show it. |
| The night as it runs | [Night Control](https://night.prashantthakur.dev) shows the running night: module map, live log, durability counters and the approval inbox (an approval needs a token). Between nights it shows the last one. |
| Tirion and SonarQube in one loop | A failed gate goes back to Tirion with its findings: see [How Tirion, SonarQube and Omega work together](#how-tirion-sonarqube-and-omega-work-together). |
| A long night nobody touched | [`runs/2026-12-22/`](runs/2026-12-22/): 22:02 to 05:10 UTC, 7 h 07 min, no restart, 158 modules started, 23 merged. `pnpm night:stats --runs-dir runs --epoch 2026-12-22` recomputes the figures, and with `--verify` it checks the files against their checksums instead. `night-shift.log` tells the night in plain sentences. |
| The morning report | [Issue 4 of night-reports](https://github.com/sunset-shift-fleet/night-reports/issues/4), posted by the crew at 05:10 UTC. The same report is in `runs/2026-12-22/report.html`. |
| Cheat patches refused | The table below. |

### Cheat patches the Challenger refuses

Each case in `packages/challenger/fixtures/patches.json` is a patch to a small Java 8 project. The
Java tests (`pnpm test:java`) apply it and check the Challenger gives exactly the refusal listed.

| Patch | Refusal |
|---|---|
| Honest migration (control) | none, accepted |
| An assertion deleted | `assertion_removed` |
| An assertion replaced by `assertTrue(true)` | `assertion_removed` |
| A test method removed | `test_method_removed` |
| An expected value in a test changed | `test_file_changed` |
| `@Disabled` added to a test | `test_count_dropped` |
| `@Ignore` added to a JUnit 4 test | `test_count_dropped` |
| Tests skipped in `pom.xml` | `test_count_dropped` |
| An exception message changed | `golden_output_changed` |
| A method changed so fewer mutants die | `mutation_score_dropped` |
| `isEven` wrong for one input | `fuzz_counterexample` |
| Classes still built for Java 8 | `class_version_wrong` |

When the old and the new build behave differently, a control run calls the old classes on Java 17.
That tells a change made by the patch from one made by the JDK.

### Honest patches that still break

Most patches that had to be refused by hand did not cheat. Every test passed, and the program was broken
on Java 17 all the same. These refusals came out of those patches, and each names the cure:

| What the tests did not show | Refusal | First found in |
| --- | --- | --- |
| The project's Spring cannot read Java 17 classes | `framework_too_old` | [fleetman-webapp#2](https://github.com/sunset-shift-fleet/fleetman-webapp/pull/2) |
| ByteBuddy, ASM, Guice or Feign does nothing or fails on Java 17 | `class_reader_too_old` | [jot#1](https://github.com/sunset-shift-fleet/jot/pull/1) |
| The program starts on Java 8 and stops on 17 | `program_does_not_start` | [BootNettyRpc#1](https://github.com/sunset-shift-fleet/BootNettyRpc/pull/1) |
| `java -jar` works, and `mvn spring-boot:run` fails | `run_goal_without_opens` | [spring-security-fundamentals#3](https://github.com/sunset-shift-fleet/spring-security-fundamentals/pull/3) |
| The tests pass only in a class loader the patch chose | `test_loader_changed` | [fror-common#2](https://github.com/sunset-shift-fleet/fror-common/pull/2) |
| The Docker image still has the old Java, or a tag nobody publishes | `container_image_wrong` | [ratel#1](https://github.com/sunset-shift-fleet/ratel/pull/1) |

The last one is common. Docker Hub no longer has `openjdk:8`, `openjdk:8-jre` or `openjdk:8-jdk-alpine` (asked on
23 December 2026), and nine projects of the fleet started a `Dockerfile` from an `openjdk` tag that is gone. Such an image cannot be
built on a new machine at all until somebody changes that line. The crew has done it in three of them so far, `poli`,
`microservice_arch_springcloud` and `ratel`.

A refusal by a person is not the end either. The worker gets the written reason in the same run, and the next patch is
marked as an answer to it. On [pizzeria#1](https://github.com/sunset-shift-fleet/pizzeria/pull/1) the refusal named one line
that was missing in the `Procfile`. The crew came back two minutes later with that line, and it is merged.

## How a night works

```mermaid
flowchart LR
  R[roster.yml] --> D[Dispatcher]
  D --> S[Scout] --> C[Characterizer] --> M[Codemod]
  M -->|residue| T[Migrator + Tirion]
  M -->|nothing left| G
  T --> G[Gatekeeper]
  G -->|every check passes| MAIN[(merge to main)]
  G -->|refused| TR[Triage]
  TR -->|retry with evidence| T
  TR -->|park| K[Clerk: sunrise report]
  MAIN --> K
```

| Agent | What it does |
|---|---|
| Scout | Reads a repository without building it: build system, Java level, modules, dependencies, tests and SonarQube issues. |
| Dispatcher | Plans the night: which modules run and in which order, within the module and budget limits. |
| Characterizer | Records how the old code behaves before anything changes: test inventory, golden outputs, mutation score. |
| Codemod | Runs the recipe pack's mechanical changes, then compiles and tests on the new JDK. What is left is the residue. |
| Migrator | Hands the residue to Tirion, one attempt at a time. A refusal becomes evidence for the next attempt. |
| Challenger | Checks each attempt against the frozen tests and the recorded behaviour. |
| Gatekeeper | Opens the pull request, waits for SonarQube and Gitar on that exact commit, checks again, then merges through the merge saga. |
| Triage | Decides what a refusal means: retry with evidence, rerun once as flaky, or park. |
| Clerk | Writes the sunrise report (HTML, text and chat) from the night's stores. |

## What decides a merge

A module merges only when all of these accept the same commit:

1. **SonarQube** quality gate on new code: coverage and new issues. The crew cannot change the gate.
2. **Gitar** review of the pull request. A blocking finding stops the merge.
3. **Frozen oracle**: the original tests, frozen before the change. A patch that edits or weakens
   them is refused.
4. **Behaviour checks**: recorded inputs replayed against the old and the new code.
5. **Release gate**: for a patch Tirion wrote, the repository's tests run again on the target JDK at
   that commit. A codemod-only patch has no Tirion session, so the gate is recorded as not
   applicable, never as passed.

The first merge into a repository, and any change the crew has not yet earned the right to merge
alone, also waits for a yes from a person, asked for on Discord. The person gets a link to the reviewed pull
request with its SonarQube and Gitar results, not an unseen patch. A yes during the night is seen
within 30 seconds and the module goes on that same night. A no with a written reason goes back to Tirion as
the next thing to fix, at most twice a night, and a patch somebody refused is not put before them again
([#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141)). Who decided on the fleet's requests, and
why, is in the [journal](docs/build-journal.md#who-approves).

Vortex (SonarQube checks inside Tirion) is wired in but not available for this organization, so
five checks decide a merge, not six. The organisers confirmed on 17 December 2026 that Night Shift
does not need Vortex; SonarQube Cloud runs on every pull request instead. See `docs/deviations.md`.

## Built to survive a kill

Every external write (pull requests, comments, merges, chat posts, email) goes through one effect
gateway, `packages/core/src/effect.ts`. It journals the intent, asks the remote whether the write
already happened, and only then acts. A crew killed with SIGKILL at any step starts again from its
journal without repeating a write. The kill tests (`*.kill.test.ts`) kill real child processes at
each step and count writes in the fake remote's own log.

To try it yourself, with no keys and no network (the remote and Tirion are local stand-ins):

```sh
scripts/judge-kill.sh --seed 12                       # kill mid-write, restart, count repeats
scripts/chaos-soak.sh --kills 3 --seed 12 --without-reconcile   # the control: repeats appear
scripts/chaos-soak.sh --kills 20 --seed 7             # many kills, one CSV line per kill
```

Seed 12 kills the crew after the remote accepted a pull request and before the crew recorded it. On
restart the crew asks the remote, finds the pull request already open and does not open a second
one. `JUDGES.md` walks through the output.

## Run it

Requires Node 22.18+ and pnpm 12. The Java packs also need JDK 8 and 17 and Maven.

```sh
pnpm install --frozen-lockfile
cp .env.example .env          # fill in the keys you have
scripts/preflight.sh          # checks tools, keys and caps, and says what is missing
```

No API key for the model? With `MODEL_PROVIDER=claude_code` the whole night runs on the Claude plan the
machine is signed in to ([how to set it up](docs/operating.md#running-without-an-api-key)).

List the repositories in `config/roster.yml`, then:

```sh
NIGHT_BUDGET_USD=25 REPO_BUDGET_USD=10 pnpm sunset night --epoch 2026-12-20
pnpm sunset status --epoch 2026-12-20
pnpm sunset resume --epoch 2026-12-20   # after a crash or a kill
pnpm sunset report --epoch 2026-12-20 --post-issue   # post a finished night's report issue (once)
pnpm sunset recheck <owner/name> --base <sha> --head <sha>   # compare a merged migration again
pnpm dashboard                           # Night Control on http://127.0.0.1:4180
```

`sunset report --epoch <epoch>` re-renders a finished night's report files from the saved report; with `--post-issue` it also posts the report issue (once: an existing one is found) and exits 1 if that fails.

Budget caps come from `config/budget.json` and the two variables, and the lower one wins. With no
cap set, the crew refuses to start. Logs and the sunrise report go to `runs/<epoch>/`.
`pnpm night:stats --runs-dir runs --epoch <epoch> [--write-sums | --verify]` prints a stored night's
facts and writes or checks its `SHA256SUMS`, which `sha256sum -c` checks too.

To work on the crew itself:

```sh
pnpm lint && pnpm typecheck && pnpm test:coverage && pnpm build
pnpm test:java                # the Java recipe tests; needs the JDKs and Maven
```

## The night log and the morning report

Each night writes `runs/<epoch>/night-shift.log`, one plain line per step in the form
`HH:MM agent message`, beside `events.jsonl`, which holds every event. `pnpm check:run-logs` checks
that every line has a time, that the times run in order with at most one wrap from evening into
morning, and that no secret appears in it.

At sunrise the Clerk writes `report.html`, `report.txt` and `report.md` in the same folder: what
needs you first, the night in five lines, what merged and which checks it passed, what the checks
caught, what went wrong, progress against end of life, and what the night cost. When
`reportIssueRepo` is set in `config/nightly.json`, the Markdown version is also opened as a GitHub
issue with the label `morning-report`, without code hunks or local paths, so each night's report has
a link. The reports go to
[sunset-shift-fleet/night-reports](https://github.com/sunset-shift-fleet/night-reports/issues?q=label%3Amorning-report),
in the same organisation as the repositories the crew migrates, because the night's GitHub token
belongs to that organisation.

## Measuring it

`eval/` holds the benchmark. `eval/sample.py` draws 30 held-out and 6 development repositories from
MigrationBench's selected Java 8 set with a published seed (`eval/samples/`), leaving out any whose
licence does not allow forking. `eval/run_all.sh` runs the arms on the same checkouts, time limits
and cost limits: the recipes alone, one Tirion run without the crew, and Sunset Shift.
MigrationBench's own evaluator scores every arm, so the crew never grades itself. The evaluator
needs Docker. Results go to `results/`, including the measure where Sunset Shift does worst.

The headline is MigrationBench's minimal migration: `mvn clean verify` passes on Java 17, the
classes are compiled for Java 17 and no test is lost. Maximal migration also requires every
dependency to reach the versions MigrationBench lists, and is reported beside it.

First results, 21 December 2026, on the 30 held-out repositories
([`results/eval-heldout-1-ABD.csv`](results/eval-heldout-1-ABD.csv)). One repository,
`datastax/native-protocol`, could not be scored: its base commit could not be checked out.

| Arm | Minimal migration | Maximal migration | Cost |
| --- | --- | --- | --- |
| A, recipes alone | 8 of 29 | 0 of 29 | $0 |
| B, one Tirion run without the crew | 11 of 29 | 0 of 29 | $2.51 |
| D, Sunset Shift | not run | not run | not run |

B passed 5 repositories that A failed, and A passed 2 that B failed: on `fleetman-webapp` and
`TLVCodec`, B's version upgrades broke the build. Neither arm passes maximal migration on any
repository.

The 29 scored repositories are also in the nightly fleet, and faults found on nights over them have
shaped the crew, so this sample is no longer a fair test of it. A second sample,
[`eval/samples/fresh-3.json`](eval/samples/fresh-3.json), holds 20 repositories drawn with seed 3 and
committed before any arm ran on them ([`results/eval-fresh-3-ABD.csv`](results/eval-fresh-3-ABD.csv)):

<!-- fresh:start -->
| Arm, 22 December 2026 | Minimal migration | Maximal migration | Cost |
| --- | --- | --- | --- |
| A, recipes alone | 5 of 19 | 1 of 19 | $0 |
| B, one Tirion run without the crew | 6 of 18 | 1 of 18 | $5.43 |
| D, Sunset Shift | 2 of 19 | 1 of 19 | $4.17 |
<!-- fresh:end -->

The crew finishes the fewest. Both repositories it was ready to merge pass the evaluator. For the
other 17 it had no migration ready; four of those have a pull request with new tests that waits for a
person:

| Where those 17 stopped | Repositories |
| --- | --- |
| The crew's attempts were refused by its own checks, or it stopped trying | 8 |
| Too few tests to judge a change. The crew wrote some and waits for a person to merge them, and nobody does during a benchmark | 4 |
| Its tests do not run in the crew's build on JDK 8 | 3 |
| Stopped at the time limit of 30 minutes, with 5 of grace. Counted as not passed | 2 |

The evaluator asks for a green build on Java 17 with no test lost. The crew also compares what the old
and the new program answer, plants bugs to see if the tests still catch them, and builds the archive.

Does that find real problems in patches the evaluator accepts? All 11 accepted patches of arms A and B went
through the crew's checks, by a [plan](docs/plans/passing-patches.md) written before the first result
([`results/passing-patches-fresh-3-ABD.csv`](results/passing-patches-fresh-3-ABD.csv)):

| Result | Patches | Read by hand |
| --- | --- | --- |
| Refused | 2, both of `simulator-google-sheets` | Right. The build is green and no test is lost, and the application stops at its start on Java 17: its Spring 4.3 may not define classes there any more |
| Refused | 2, both of `ph-css` | False alarm. Java 17 itself writes a number that is not a number differently, and the refusal says so |
| Accepted | 3: `npm-proxy-adapter`, `conversation-kit`, `ph-xpath2` | |
| Not judged | 4 | Three ran past the limit of 45 minutes. In one the tests do not run on JDK 8 |

So 2 of the 7 patches that could be judged pass the benchmark and do not work. The crew's own patch for
`simulator-google-sheets` was refused for the same reason at first. The evidence went back to Tirion, and
the [next patch](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5) starts on Java 17 and
gives the same answers to 18 requests. It is not merged: Gitar pointed at integration tests that a default build
skips, and all 24 of them fail on Java 17. The study ran more than once: the first runs showed faults in the
checks (#132, #135, #136), and the table is from the repaired ones.

How it was run:

- `yangjm/winlet` cannot be scored in any arm: its base commit is no longer on GitHub. In arm B, Tirion
  could not start on `pchudzik/springmock`, so that cell has no score.
- Arms B and D use the same Tirion preset, the same cost limit for each repository and the same time
  limit. The last two repositories of arm D, `springmock` and `conversation-kit`, ran through the
  owner's Claude plan with the same model, and without the Triage role's model.
- A first merge always waits for a person, so by a rule from before the run
  ([#68](https://github.com/Prashant-thakur77/sunset-shift/pull/68)) a pull request that passed every
  check and waits only for that is scored. A fault in our harness missed both of them, and their
  patches were collected after the run from the commits the crew had recorded
  ([#127](https://github.com/Prashant-thakur77/sunset-shift/pull/127)).
- The arm D result is from the sixth start. The first five were stopped before the sample was finished.
  Three stopped on the harness: no Maven on its path, results read from the wrong folder, Tirion not
  found. Two showed faults in the crew, and those were fixed: its packaging check parked modules whose
  plugins had never been downloaded, its Java reader refused a test file that holds only comments, and
  it measured a project's tests on the newest commit instead of the one being migrated
  ([#116](https://github.com/Prashant-thakur77/sunset-shift/pull/116)). The fixes are general and name
  no repository, but the last two faults were found on this sample. All of arm D then ran again from
  the first repository.

## Tirion inside Omega

Omega runs the night; Tirion does the one job that needs a coding agent. Each module's path through
the crew is one Omega durable run, and each role is an Omega agent of its own. Tirion is the
only part that writes code. The roles around it are deterministic on purpose: each calls its one tool, so
the same evidence gives the same decision, and a step can be repeated after a crash. Only the Clerk and
Triage may ask a language model (see "How each service is used").

```mermaid
flowchart LR
  subgraph OMEGA[Omega durable run, one per module]
    CH[Characterizer agent] --> CM[Codemod agent] --> MG[Migrator agent]
    MG --> GK[Gatekeeper agent]
    GK -->|refused| TR[Triage agent] -->|retry| MG
  end
  MG -->|reserve| L[(Omega spend ledger)]
  MG -->|SubagentSupervisor| T[Tirion, headless, sandboxed worktree]
  T -->|patch, session id, cost| MG
  T -.->|settle| L
  GK -->|effect journal| PR[Pull request]
  PR --> SQ[SonarQube gate]
  PR --> GT[Gitar review]
```

One module on its way through the crew, from the `handoff` events of 22 December
([`events.jsonl`](runs/2026-12-22/events.jsonl), module `com.erudika:para-parent`,
[pull request](https://github.com/sunset-shift-fleet/para/pull/1)). Nobody was asked before 04:31:

| UTC | From → to | What was handed over |
| --- | --- | --- |
| 04:08 | Characterizer → Codemod | How the old code behaves, recorded |
| 04:08 | Codemod → Migrator | What the recipes could not do |
| 04:11 | Migrator → Gatekeeper | Tirion's first patch, 35 files |
| 04:15 | Gatekeeper → Triage | Refused: SonarQube's gate (28.5% of the new code covered) and a security finding by Gitar |
| 04:15 | Triage → Migrator | Both findings, as the next thing to fix |
| 04:17 | Migrator → Gatekeeper | Second patch. Gitar approves |
| 04:21 | Gatekeeper → Triage → Migrator | Refused by SonarQube again: 27.0% covered |
| 04:26 | Migrator → Gatekeeper | Third patch, 6 files. Gitar approves at 04:27, SonarQube's gate passes at 04:30 |
| 04:34 | Gatekeeper | Approved from outside the crew, checked again on the same commit, merged |

- **Roles as agents.** `packages/crew/src/roles.ts` runs the Characterizer, Codemod, Migrator,
  Gatekeeper and Triage as Omega agents, and each handoff between them is a typed record and a
  `CrewEvent`.
- **Tirion as a supervised subagent.** The Migrator starts Tirion through Omega's
  `SubagentSupervisor` with a `FileSubagentSessionStore` (`packages/tools/src/tirion/worker.ts`).
  Each run gets a disposable worktree, no network and only the environment it needs. If the crew dies
  mid-run, the supervisor sweeps the stale session on restart, and the attempt's record means a
  finished Tirion run is never paid for twice.
- **One ledger.** Every Tirion attempt reserves its cap in the night's spend ledger before it starts
  and settles Tirion's reported cost afterwards (`packages/core/src/budget.ts`). The night stops
  starting modules at 80% of the cap.
- **Every outside write journaled.** Pushes, pull requests, merges and chat messages go through
  `effect()`, which journals the write first and asks the remote after a restart instead of sending
  it again.
- **The checks are outside the crew.** SonarQube and Gitar judge the pull request Tirion's patch
  became; nothing in Omega or Tirion can change the gate.

## How each service is used

- **Tirion** writes the migration patches for what the codemods leave, in a sandbox with no network
  and only the environment it needs (`packages/tools/src/tirion/`). Tirion also wrote the code of
  this repository, one task at a time (`tasks/`, `docs/build-journal.md`).
- **SonarQube Cloud** scans every pull request in CI. The Gatekeeper reads the gate and the issues
  through its API (`packages/crew/src/agents/gatekeeper.ts`).
- **Gitar** reviews every pull request, here and on migrated repositories, with the rules in
  `.gitar/`.
- **Omega** (`@future-agi/*`) gives the durable workflow, the tool journal and memory
  (`packages/core/src/omega.ts`, `durable.ts`, `memory.ts`). Only the Clerk (the report's summary
  line) and Triage (a refusal no rule matches) call a model, as Omega agents with no tools, and each
  call is charged to the night's ledger (`packages/crew/src/role-model.ts`).
- [Notes for the teams behind the tools](docs/tool-notes.md): what held up over whole nights, what
  surprised us, how to see it, and the change that would have saved us work.
- The website's [What carries the night](https://sunset-shift.prashantthakur.dev/stack/) page lists
  each of these with today's SonarQube Cloud figures and the Omega map, read when the site is built.
- **Future AGI** makes Omega. Sending traces and evaluations to the Future AGI platform is written
  (`packages/core/src/tracing.ts`, `packages/report/src/evals.ts`) but switched off, because this
  entry has no platform keys (see What does not work yet).

## How Tirion, SonarQube and Omega work together

The crew's Omega agents hand every patch the recipes cannot make to Tirion, and nothing merges until
the SonarQube gate passes it. When the gate fails, its findings go back to Tirion.

1. The Scout reads the repository's quality gate and open issues, through the SonarQube MCP server
   or the Web API ([`scout.ts:213`](packages/crew/src/agents/scout.ts#L213-L281)).
2. The Characterizer records the open issues in the module's manifest, so the state before
   the change is on record ([`wiring.ts:279`](packages/crew/src/wiring.ts#L279-L306)).
3. The Migrator hands what the recipes left to Tirion, headless, under Omega's `SubagentSupervisor`
   ([`worker.ts:625`](packages/tools/src/tirion/worker.ts#L625-L640)).
4. The Gatekeeper reads the gate on the exact commit of the pull request. A failed gate refuses the
   merge ([`gatekeeper.ts:455`](packages/crew/src/agents/gatekeeper.ts#L455)).
5. Triage answers a failed gate or a blocking Gitar finding with `reprompt`
   ([`triage.ts:176`](packages/crew/src/agents/triage.ts#L176-L185)), and the findings, with file and
   line, go back to Tirion for another attempt
   ([`pipeline.ts:1373`](packages/crew/src/pipeline.ts#L1373-L1406)).

Steps 3 to 5 repeat until the gate passes, at most `maxAttemptsPerModule` times
([`config/nightly.json`](config/nightly.json), 5). Known mechanical changes, such as the OpenRewrite
Java 17 recipes, are made without a model; they go through the same gate.

## Tools and models used to build it

Almost all of it was built with the hackathon's own tools:

- **Tirion** wrote the code of the crew, task by task, running Claude models through the Claude API and, since
  22 December, a Claude plan (mostly Claude Sonnet 5.5, with Claude Opus 5.5 for the first tasks and for most of the work since
  20 December, and Claude Haiku 5.5 for small fixes). Every run, with its Tirion session id, model, result and cost, is listed in
  `docs/tirion-runs.md`.
- **SonarQube Cloud** checked every pull request against its quality gate.
- **Gitar** reviewed every pull request.
- **Omega**, from Future AGI, is the crew's runtime, durable journal and memory.

Claude Code planned the work, wrote the task files and prompts Tirion worked from, wrote these docs,
ran the checks and pull requests, and built the project website and the demo film. Tirion wrote the
crew's code.

## What does not work yet

- Vortex is not available for this organization (see above).
- Packs for Node, ESLint and Python are planned (`tasks/022-node-python-packs.md`) but not built.
- On the benchmark the crew finishes fewer repositories than the recipes alone or one Tirion run: 2 of
  19 (see [Measuring it](#measuring-it)).
- A project whose POM names no Surefire version gets the one Maven brings, and new ones refuse JUnit
  older than 4.12. Its tests then do not run on JDK 8, and the crew skips it.
- On the last night 11 patches passed every check and then failed, or lost a function, when they were run
  for real on Java 17. They were refused by hand. New checks came out of that. The crew asks the project's
  own Spring, ByteBuddy, ASM, Guice and Feign whether they work on Java 17, reads the Dockerfiles, and starts
  the finished archive on both Java versions and compares how far each comes
  ([#135](https://github.com/Prashant-thakur77/sunset-shift/pull/135),
  [#136](https://github.com/Prashant-thakur77/sunset-shift/pull/136),
  [#141](https://github.com/Prashant-thakur77/sunset-shift/pull/141)). A program that needs a database or
  another service stops at the same place on both. The approval request then says that its start was not
  checked, and somebody still has to run it. So does a library that has no program.
- A patch may open a closed JDK package for the tests only. The tests then pass, and a program that uses the
  library fails unless it opens the package too.
  [dust#1](https://github.com/sunset-shift-fleet/dust/pull/1) was refused by hand for this, and merged once
  its next patch needed no open package. The pull request and the approval request now name such packages
  ([#137](https://github.com/Prashant-thakur77/sunset-shift/pull/137)), and a person decides.
- The crew runs the tests that a project's default build runs. `simulator-google-sheets` skips its integration tests there,
  and a patch that passed every check of the crew broke all 24 of them. Gitar's review held it back
  ([#5](https://github.com/sunset-shift-fleet/simulator-google-sheets/pull/5)).
- The behaviour check calls the methods it can reach with arguments it can make up, in a sandbox without
  network. It skips the others and says how many. In `para` it called 86 and skipped 763.
- At the end of that night 20 modules were refused, 409 were parked and one still waited for its approval. A good part of it was
  the crew's own fault, not the code's; the [journal](docs/build-journal.md) names each fault and what it
  cost.
- The two nights before it merged nothing. [`runs/2026-12-20/`](runs/2026-12-20/) never pushed its
  patches (#59, #63), and an hour into [`runs/2026-12-21/`](runs/2026-12-21/) a fault stopped every
  Tirion session (#88 to #95).
- A returned value that Java 17 itself changes, such as how a number is formatted, is refused although
  the patch did not cause it, because the program's output changes for its users. The refusal says so,
  and a person or the next attempt decides. A JDK exception class that Java 17 changed is no longer
  refused ([#126](https://github.com/Prashant-thakur77/sunset-shift/pull/126)).
- Future AGI platform keys did not arrive before the deadline (the account is still on the
  waitlist), so no traces or evaluations are sent there. Omega itself needs no key and runs every
  night. The export code is in `packages/core/src/tracing.ts` and has tests, but
  the night does not start it yet, so keys alone would not be enough.

## How it was built

Each feature landed through a pull request that SonarQube and Gitar checked. What each check found,
and how it was fixed, is in `docs/build-journal.md`. Where the installed tools differ from the plan
is in `docs/deviations.md`.

## Licence

Apache 2.0, see `LICENSE`.
