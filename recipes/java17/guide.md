# Java 17 migration rules

The OpenRewrite codemod has already run. You get its residue: compile errors with file and line,
failing tests and dependency conflicts. Fix only those. Never edit, delete, disable or weaken a test.

## Smallest change

Make the smallest change that builds and passes the tests on Java 17. Raise a dependency, plugin
or framework version only when the build or the tests fail without it, and then to the lowest
version that works; the minimums under "Build plugins and libraries known to break on 17" are
such cases. Do not move a framework such as Spring Boot to a new major or minor line unless
there is no other way to build. Name each version you raised in your summary, with the reason.

## When the gate refuses the coverage of new code

`new_coverage 21.4 (LT 80)` means that most of the lines this patch changed are lines no test runs.
Leaving the patch as it is fails again. The crew's recipe leaves out the steps that only restyle code, so
look for optional edits of your own: `instanceof` patterns, text blocks, `Integer.valueOf`,
`ThreadLocalRandom`. Put such lines back as they were in the base commit (`git diff` shows them) wherever no
test covers them, and keep only what the build and the tests need on 17. Do not touch a test and do
not write one to raise the number.

## Removed Java EE and CORBA modules (JDK 11)

- JAXB (`javax.xml.bind`): add `jakarta.xml.bind:jakarta.xml.bind-api` 2.3.x (keeps the `javax`
  package) and a runtime, `org.glassfish.jaxb:jaxb-runtime` 2.3.x, scoped to runtime. Do not move
  to the `jakarta.xml.bind` package unless the whole module moves to Jakarta EE 9.
- A library may need JAXB when the module's own code does not: Hibernate 5.2 stops at start with
  `NoClassDefFoundError: javax/xml/bind/JAXBException`. Add the two libraries to the module that
  brings Hibernate, even when nothing fails to compile and no test fails.
- JAX-WS (`javax.xml.ws`, `javax.jws`): `jakarta.xml.ws:jakarta.xml.ws-api` 2.3.x and
  `com.sun.xml.ws:jaxws-rt` 2.3.x.
- Activation (`javax.activation`): `jakarta.activation:jakarta.activation-api` 1.2.x.
- Annotations (`javax.annotation.PostConstruct`, `PreDestroy`, `Generated`, `Resource`):
  `jakarta.annotation:jakarta.annotation-api` 1.3.x.
- These libraries get scope `compile` (a JAXB or JAX-WS implementation: `runtime`) in every module whose main
  code needs them. The crew's recipe adds `jakarta.annotation-api` that way: keep it. Everything
  compiles and every test passes with `provided`, and then an application that starts itself stops with
  `ClassNotFoundException: javax.annotation.PostConstruct`, or never calls its start-up method. Keep
  `provided` only in a WAR or EJB module that already takes its server API that way.
- CORBA, `javax.transaction` from the JDK, and `java.se.ee` are gone; add the library or remove
  the use.

## Other removed APIs

- `java.util.jar.Pack200` (removed in 14): there is no replacement in the JDK. Use the Apache
  Commons Compress `Pack200` classes or remove the feature.
- `sun.misc.BASE64Encoder` and `BASE64Decoder`: `java.util.Base64`.
- Nashorn (`jdk.nashorn`, removed in 15): `org.openjdk.nashorn:nashorn-core` 15.x.
- `Thread.destroy()`, `Thread.stop(Throwable)`, `Runtime.runFinalizersOnExit`: remove the call.

## Strong encapsulation (JDK 16 and 17)

- Deep reflection into JDK internals (`setAccessible(true)` on a private field of `java.*`, or
  `sun.*` and `com.sun.*.internal` classes) fails with `InaccessibleObjectException`. Replace it
  with a public API. For `String.value`, use `toCharArray()`, `getBytes(...)` or `chars()`.
- `--add-opens` is a last resort. If a library (not the module's own code) needs it, add it to the
  Surefire `argLine` for that package only, with a comment naming the library, and report it.
  `--illegal-access` no longer exists in 17.
- When the program needs a package opened, every process that runs its tests needs it too. Set it in Failsafe
  as well as in Surefire, also when the default build skips the integration tests (`skipIntegrationTests`,
  `skipITs`, a profile), and say in the result which tests the build skips. Seen: `simulator-google-sheets`, where 32
  unit tests passed on 17 and all 24 integration tests failed.
- Before you add an `argLine`, look for one in the parent POM. `@{argLine}` keeps what JaCoCo wrote there
  while the build runs. When the parent's own `argLine` holds late values itself (`@{...}`, as in the
  Jenkins plugin parent), write `${argLine}` instead: inside `@{argLine}` they are not filled in, and Java
  ends with `could not open '{jenkins.addOpens}'` before any test.
- Jenkins plugins with an older Jenkins core (seen: 2.303.3) store settings with XStream, which reads fields of
  the JDK. Their tests need these packages of `java.base` opened: `java.lang`, `java.lang.reflect`,
  `java.io`, `java.net`, `java.text`, `java.util`, `java.util.concurrent`, `java.util.concurrent.atomic`,
  `java.util.concurrent.locks`; and `java.awt.font` of `java.desktop`.

## Build plugins and libraries known to break on 17

- Surefire and Failsafe: 2.22.2 or later. Older versions miss JUnit 5 tests.
- A library that reads or writes class files in the shipped code (ByteBuddy, ASM, Javassist, cglib) must know
  class version 61. An old one can fail without a sound: a Java agent on ByteBuddy 1.10.18 installs on 17
  and then sees no class at all, with every test green. ByteBuddy 1.11.22 works and keeps the old
  `Transformer` signature; from 1.12 on its lambda takes five parameters. ASM: 9.1 or later, and pass
  `Opcodes.ASM9` to the visitors.
- A `ClassFileTransformer` in the repository must return `null` for every class but its own. One that always
  returns bytes worked on 8 by luck. On 17 `ByteBuddyAgent.install()` starts a helper process, the JDK loads
  classes of its own while the transformer is registered, and one of them gets the wrong bytes. A later
  `CompletableFuture` that fails can then hang for ever. Compare `classBeingRedefined` or `className` first.
- `maven-compiler-plugin`: 3.8.1 or later; set `maven.compiler.release` or `source`/`target` to 17.
- Mockito: 3.x or later with `mockito-inline` or 5.x; Mockito 1 and 2 fail on 17.
- Lombok: 1.18.22 or later.
- JaCoCo: 0.8.7 or later; older agents crash on class version 61. When the old version comes from a
  parent POM, set the newer version of `jacoco-maven-plugin` in the module's own `pluginManagement`.
- `maven-enforcer-plugin`: a `requireJavaVersion` range that ends below 17, or that the codemod left
  empty, such as `[17,1.9)`, stops every build. Make it `[17,)`.
- ASM, Byte Buddy, javassist and cglib in old versions cannot read class version 61; upgrade them.
- Spring Boot before 2.5.5: `spring-boot-maven-plugin` cannot read class version 61, so the tests
  pass and `mvn package` then fails in `repackage` with "Unsupported class file major version 61".
  Raise the Spring Boot parent or plugin to a 2.x line that supports 17 (2.7.18 is the last one).
  From 2.4 on it no longer brings the JUnit 4 engine: when the tests use JUnit 4, add
  `org.junit.vintage:junit-vintage-engine` in test scope.
- Spring before 5.3.3 (Spring Boot before 2.5.5) does not run on Java 17, even when every test passes.
  Spring 5.1 to 5.3.2 cannot read the new classes ("Unsupported class file major version 61"). Spring 5.0
  and older cannot generate its own ("Unable to make protected final java.lang.Class
  java.lang.ClassLoader.defineClass accessible"). When the module has `@Configuration`,
  `@SpringBootApplication`, `@ComponentScan`, `component-scan` or a `META-INF/spring.factories`, raise
  Spring even if the build is green. Raising only `spring-boot-maven-plugin` gets the packaging through and
  leaves the application unable to start: raise the BOM or parent too, then look for a library the project
  pins that Boot now brings in another version (seen: `johnzon-jsonb` pinned, `johnzon-mapper` from Boot). An `--add-opens` in the test configuration helps the tests only,
  not the application.
  A project with Spring Cloud stays on its Spring Cloud line. Spring Cloud 2020.0 (Boot 2.4 and later) no
  longer reads `bootstrap.yml`, so services that use the configuration server do not start, and Zuul with
  Ribbon no longer finds services in Eureka. No test shows either. For Hoxton use Boot 2.3.12.RELEASE,
  `spring-cloud.version` Hoxton.SR12, the property `spring-framework.version` 5.3.39 and
  `spring-boot-maven-plugin` 2.5.15. Five services of a bookstore ran on 17 that way, gateway included.
  When the project cannot leave Spring 5.0 or older, and only then: an executable JAR can open the package
  itself, with `Add-Opens: java.base/java.lang` in its own manifest (`maven-jar-plugin`, `archive`,
  `manifestEntries`). `mvn spring-boot:run` does not read that manifest: give `spring-boot-maven-plugin` the
  same packages as `<jvmArguments>--add-opens java.base/java.lang=ALL-UNNAMED</jvmArguments>`, or the
  application no longer starts the way its README says. A WAR cannot; its server has to be started with
  `--add-opens java.base/java.lang=ALL-UNNAMED`, so say that in the README and in the result.
  Tomcat's own start script opens the package. A start line of the project that runs the WAR with `java -jar`
  (`webapp-runner`, `jetty-runner`) in a `Procfile`, a script or a `Dockerfile` does not: add the option there.
  A library built for the old Spring Boot line is such a case, above all from 1.5 to 2: it calls constructors
  that Spring Data 2 removed, the address of the actuator moves, and Spring Security 5 refuses a client secret
  stored as plain text ("There is no PasswordEncoder mapped for the id null"). Seen with the Citrus simulator:
  on Boot 2.5.15 every test passed and the program started, but the client login and the activity list
  answered 500. With Boot 1.5.18 kept and `java.base/java.lang` opened in the manifest, all 46 requests got
  the answers of the old program. Try the small change first when Spring is 4.3.14 or later.
  Spring Boot 2.3 and later leave the `message` field out of the default error answer. No test shows it, and a web
  page or client that prints `error + ": " + message` then says "undefined". When the project moves from before 2.3
  to 2.3 or later, set `server.error.include-message=always` in its application settings, which keeps the
  answers as they were (seen: `poli`, 19 of 19 answers the same with it, 17 without). It shows nothing the old
  version did not show; whether to hide the field is the owner's decision, so name it in the summary.
- Spring Boot 2.6 and later refuse beans that need each other: "The dependencies of some of the beans in the
  application context form a cycle", and the program stops at start. A library can bring such a cycle, so no
  edit of the module breaks it. Do not set `spring.main.allow-circular-references`: the reviewer refuses it.
  Spring Boot 2.5.15 also runs on 17 and still allows the cycle; use it when 2.7.18 stops there. A program that
  stopped with 2.7.18 for this reason started on 17 with 2.5.15 and nothing else changed.
- `xml-apis` and other JARs with `javax.xml` or `org.w3c.dom` packages: Java 17 has these packages in its own
  module and no longer loads them from the class path. A program that loads every class it finds, as Hutool's
  `ClassScanner` does, stops there with `ClassNotFoundException: javax.xml.datatype.DatatypeConstants$1`, often
  in a background thread that says nothing. Exclude `xml-apis` where it comes in (usually `xercesImpl`).
- `maven-war-plugin` before 3.3.2 and old `maven-shade-plugin` versions fail on 17 at packaging.

- `findbugs-maven-plugin` does not run on 17. Replace it with
  `com.github.spotbugs:spotbugs-maven-plugin` 4.7 or later, bound to the same phase with the same
  thresholds and filter files.
- Checkstyle from 8.24 on wants `LineLength` directly under `Checker`, not under `TreeWalker`. When a
  raised `maven-checkstyle-plugin` stops with "TreeWalker is not allowed as a parent of LineLength",
  move that module in the configuration file and keep its limit.
  In the same rule file, `JavadocMethod` no longer takes `scope`; write `accessModifiers` (seen with
  `maven-checkstyle-plugin` 3.6.0). `JavadocVariable` keeps `scope`.

The crew also runs `mvn verify -DskipTests`, so plugins bound after the tests must work too. A module
that got through it before must still get through it.

## Checks stay on

Never switch a check off to get a build through: no `jacoco.skip`, `skipTests`, `enforcer.skip`,
`checkstyle.skip` or `testFailureIgnore`, no removed plugin execution, no lower threshold. The
reviewer refuses such a change even when every test passes. Raise the version of the plugin that
fails instead.

## Files that name the Java version

When a file of the repository names the old JDK for building or running this module, move it to 17
with the code: `Dockerfile` base images, `.travis.yml` (`openjdk17`), `.java-version`, `.sdkmanrc`,
`jitpack.yml`. Leave the README alone. Never change anything below `.github/workflows/`: the crew
may not write there, and a person sets the JDK of those jobs.

Name only an image tag that exists. `openjdk:8-slim` has no counterpart `eclipse-temurin:17-slim`:
use `eclipse-temurin:17-jre` for running and `eclipse-temurin:17-jdk` or `17-jdk-alpine` for
building. A rewrite step may have put a tag in that nobody publishes, so read those lines again.

Every stage counts. A build stage on `maven:3-jdk-8` cannot compile for Java 17: use
`maven:3-eclipse-temurin-17`. A server image moves too: `tomcat:8.5.16-jre8` becomes `tomcat:8.5-jdk17`.
The Challenger refuses a patch that leaves an image on an older Java or names a tag Docker Hub does not
have (`container_image_wrong`).

Docker Hub no longer has `openjdk:8`, `8-jdk`, `8-jre`, `8-slim`, `8-jdk-alpine`, `8-jre-alpine` or `12-alpine`,
so a `Dockerfile` that starts from one of them does not build at all until it moves. A new base image brings a
newer distribution: read what the file installs. Alpine has no package `nodejs-npm` any more; it is `npm` now.

## Feign clients

`feign-core` before 11.2 cannot make a client on Java 17 when its interface has a default method: "Unable to
make field static final java.lang.invoke.MethodHandles$Lookup ... IMPL_LOOKUP accessible". The program stops
at start, and tests that replace the client do not show it. Spring Cloud Hoxton brings Feign 10.12. Either
raise Feign, or give the program's jar the manifest entry `Add-Opens: java.base/java.lang.invoke`
(`maven-jar-plugin`, `archive`, `manifestEntries`) and the `jvmArguments` of `spring-boot-maven-plugin` the
same `--add-opens java.base/java.lang.invoke=ALL-UNNAMED`. An `argLine` for the tests is not enough.

## Dates in JSON

Spring Boot 2.3 brings Jackson 2.11, which writes the time zone of a `java.util.Date` as `+00:00` where
earlier versions wrote `+0000`. When the module returns such dates and crosses 2.3, say so in the result.

Do not turn a string that holds binary data (octal escapes such as `\036`, a protobuf descriptor)
into a text block, and undo it when a rewrite step did. Leave generated sources as they are.

## BouncyCastle and keystores

On Java 17 BouncyCastle (`bcprov-jdk15on`, `bcpkix-jdk15on`) before 1.70 cannot open a PKCS12 keystore
with AES encryption, which is what `keytool` of Java 17 and OpenSSL 3 write: "exception decrypting
data", "pad block corrupted". On Java 8 the same versions open it, and the build and most tests do not
notice. Raise both libraries to 1.70 when the module loads keystores or adds the BouncyCastle provider.

## OSGi bundles

- A module with packaging `bundle` runs inside a server or container, not from its own class path. A green
  build and green tests say nothing about whether the container accepts it.
- Before raising `maven-bundle-plugin`, compare `META-INF/MANIFEST.MF` and `OSGI-INF/*.xml` of the old and the
  new JAR. Version 5.1.9 writes `osgi.extender=osgi.component` with `version>=1.3.0` where 3.2.0 did not, for
  classes with component annotations. A container with an older component runtime then does not load the
  bundle. Equinox DS 1.4.400, used by WSO2 Carbon 4.9 and 4.10, offers 1.2.
- `<_dsannotations-options>version;maximum=1.2.0</_dsannotations-options>` does not help with 5.1.9: the build
  stops with "version 1.3.0 exceeds". Version 4.2.1 stopped on JDK 17 with a `ConcurrentModificationException`
  in the project this was tried in.
- When the new requirement is higher than what the project's container offers, stop and say so in the
  result. The container has to be raised first, and that is the owner's decision.

## SecurityManager

`SecurityManager` is deprecated for removal in 17 and still works. Do not add a new use. Code that
calls `System.setSecurityManager` keeps working on 17; leave it unless a test fails.

## Locale data

JDK 9 and later use CLDR locale data by default. Formats of dates, numbers and currencies can
change (for example the German short month names, or the space in French numbers). Fix code that
depends on the exact text, or set `-Djava.locale.providers=COMPAT,CLDR` for that test run only and
report it. Never change an expected value in a test.

## The clock

`LocalDateTime.now()`, `Instant.now()` and `ZonedDateTime.now()` stop at milliseconds on Java 8 and go
further from JDK 9. Code that stores such a value in a `Date`, a JSON field or a database column and
compares it with the original can fail. Cut the value in the main code (`truncatedTo(ChronoUnit.MILLIS)`)
where the module itself takes the time. When the test takes the time and does the round trip on its
own, no change of the main code can help: say so in the summary and stop.
