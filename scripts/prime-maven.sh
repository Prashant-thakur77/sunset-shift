#!/usr/bin/env bash
# Fills the Maven repository at SUNSET_HOME/m2 online with every dependency and plugin the
# challenger fixtures use, on JDK 8, 17 and 21, so the Java tests can run Maven with -o.
# The fixtures of the java21 and spring-boot-3 recipe packs are included.
# Maven Central sometimes fails a download, so each mvn runs up to 3 times with a pause between.
set -euo pipefail

: "${JAVA8_HOME:?JAVA8_HOME is not set}"
: "${JAVA17_HOME:?JAVA17_HOME is not set}"
: "${JAVA21_HOME:?JAVA21_HOME is not set}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
home="${SUNSET_HOME:-$HOME/.cache/sunset-shift}"
repo="$home/m2"
work="$home/prime/java8 module"
mkdir -p "$repo" "$(dirname "$work")"

max_tries=3
pause=15

# retry_mvn <jdk home> <mvn arguments...>: runs mvn in the current directory under that JDK.
retry_mvn() {
  local jdk="$1"
  shift
  local try=1
  while true; do
    if JAVA_HOME="$jdk" PATH="$jdk/bin:$PATH" mvn -B --no-transfer-progress "-Dmaven.repo.local=$repo" "$@"; then
      return 0
    fi
    echo "mvn failed on try $try of $max_tries (JAVA_HOME=$jdk, arguments: $*)" >&2
    if [[ "$try" -ge "$max_tries" ]]; then
      return 1
    fi
    try=$((try + 1))
    sleep "$pause"
  done
}

# The behaviour checks: PIT 1.17.4 (the last release on Java 8) with its JUnit 5 plugin, the
# pinned dependency plugin that reads the test class path, and the JUnit Platform launcher in the
# version the fixture's JUnit 5.13.4 needs.
dependency_plugin="org.apache.maven.plugins:maven-dependency-plugin:3.8.1"
artifacts=(
  "org.pitest:pitest:1.17.4"
  "org.pitest:pitest-entry:1.17.4"
  "org.pitest:pitest-command-line:1.17.4"
  "org.pitest:pitest-junit5-plugin:1.2.3"
  "org.junit.platform:junit-platform-launcher:1.13.4"
)

for fixture in "$root"/packages/challenger/fixtures/java8-module; do
  rm -rf "$work"
  cp -R "$fixture" "$work"
  (cd "$work" && retry_mvn "$JAVA8_HOME" test)
  # The Characterizer's line coverage: JaCoCo, run from the command line, never in the POM.
  (cd "$work" && retry_mvn "$JAVA8_HOME" org.jacoco:jacoco-maven-plugin:0.8.16:prepare-agent test org.jacoco:jacoco-maven-plugin:0.8.16:report)
  (cd "$work" && retry_mvn "$JAVA8_HOME" "$dependency_plugin:build-classpath" -Dmdep.includeScope=test "-Dmdep.outputFile=$home/prime/classpath.txt")
  rm -rf "$work/target"
  # The patch fixtures use the same dependencies and plugins with release 17.
  (cd "$work" && retry_mvn "$JAVA17_HOME" -Dmaven.compiler.release=17 test)
  (cd "$work" && retry_mvn "$JAVA17_HOME" -Dmaven.compiler.release=17 "$dependency_plugin:build-classpath" -Dmdep.includeScope=test "-Dmdep.outputFile=$home/prime/classpath.txt")
  rm -rf "$work"
done

for jdk in "$JAVA8_HOME" "$JAVA17_HOME"; do
  for artifact in "${artifacts[@]}"; do
    (cd "$home/prime" && retry_mvn "$jdk" "$dependency_plugin:get" "-Dartifact=$artifact" -Dtransitive=true)
  done
done
rm -f "$home/prime/classpath.txt"

# The probes of framework-reader.java.test.ts run against the real jars: old and new Spring and
# ByteBuddy. Only the jar is needed, so no transitive dependencies. A jar that is there is skipped.
real_jars=(
  "org.springframework:spring-core:3.2.5.RELEASE"
  "org.springframework:spring-core:5.0.9.RELEASE"
  "org.springframework:spring-core:5.2.6.RELEASE"
  "org.springframework:spring-core:5.3.39"
  "net.bytebuddy:byte-buddy:1.10.18"
  "net.bytebuddy:byte-buddy:1.11.22"
  "com.google.inject:guice:3.0"
  "com.google.inject:guice:5.0.1"
  "javax.inject:javax.inject:1"
  "aopalliance:aopalliance:1.0"
  "com.google.guava:guava:33.7.2-jre"
  "com.google.guava:failureaccess:1.0.3"
)
for coordinate in "${real_jars[@]}"; do
  IFS=: read -r group name version <<<"$coordinate"
  if [[ -s "$repo/${group//.//}/$name/$version/$name-$version.jar" ]]; then
    continue
  fi
  (cd "$home/prime" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:get" "-Dartifact=$coordinate" -Dtransitive=false)
done

# The java17 recipe pack: the OpenRewrite plugin and recipe artifact, and what the recipe adds to
# the fixtures (JAXB API and runtime). The recipe runs on JDK 8: the plugin compiles the project
# first, and javax.xml.bind does not exist on JDK 17. `test` then runs on JDK 17 on the result.
# These arguments are the command of recipes/java17/pack.yml;
# packages/crew/src/recipes/pack.test.ts checks that they match.
rewrite=(
  org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run
  -Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-migrate-java:3.42.1
  # {packDir} of the pack is its folder; quoted, as the workspace path may hold a space.
  "-Drewrite.configLocation=$root/recipes/java17/rewrite.yml"
  -Drewrite.activeRecipes=sunsetshift.Java17
  -Drewrite.failOnInvalidActiveRecipes=true
  # The same extra arguments as stepArgs() in packages/crew/src/agents/codemod.ts: the plugin's POM and
  # version cache below SUNSET_HOME (this is what lets the offline run find the JAXB versions). The
  # fixtures are unmigrated (Java level 8, not above the JDK 8 of the step), so the run compiles;
  # stepArgs() skips compilation only for a module whose level is above the step's JDK.
  "-Drewrite.pomCacheDirectory=$home/rewrite-cache"
)
for fixture in "$root"/packages/challenger/fixtures/java8-module "$root"/packages/crew/fixtures/java8-jaxb "$root"/packages/crew/fixtures/java8-annotations; do
  rm -rf "$work"
  cp -R "$fixture" "$work"
  # A repository of its own: OpenRewrite skips what the repository above SUNSET_HOME ignores.
  git init --quiet "$work"
  (cd "$work" && retry_mvn "$JAVA8_HOME" test)
  rm -rf "$work"/target "$work"/*/target
  (cd "$work" && retry_mvn "$JAVA8_HOME" "${rewrite[@]}")
  rm -rf "$work"/target "$work"/*/target
  # Resolves every dependency and plugin of the migrated project, so that the build below, which
  # can fail before it needs them, leaves nothing out. Only real download failures are retried.
  (cd "$work" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:go-offline")
  # codemod.java.test.ts reads the runtime class path of the annotations fixture with this goal.
  (cd "$work" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:tree" -Dscope=runtime)
  # The JAXB fixture still fails on JDK 17 after the codemod (reflection and Pack200), by design.
  # This build is not retried and its status does not end the script; it only fetches what it needs.
  if ! (cd "$work" && JAVA_HOME="$JAVA17_HOME" PATH="$JAVA17_HOME/bin:$PATH" \
    mvn -B --no-transfer-progress "-Dmaven.repo.local=$repo" --fail-at-end test); then
    echo "JDK 17 build of $(basename "$fixture") after the codemod failed (expected for java8-jaxb)"
  fi
  rm -rf "$work"
done
# The java21 recipe pack: the same plugin and recipe artifact as java17, and the recipe UpgradeToJava21.
# It runs on JDK 17 (the fixture is a Java 17 project); the build afterwards runs on JDK 21.
# These arguments are the command of recipes/java21/pack.yml;
# packages/crew/src/recipes/packs-java.test.ts checks that they match.
rewrite21=(
  org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run
  -Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-migrate-java:3.42.1
  -Drewrite.activeRecipes=org.openrewrite.java.migrate.UpgradeToJava21
  # As above: the plugin's cache below SUNSET_HOME, and the same extra argument as stepArgs().
  "-Drewrite.pomCacheDirectory=$home/rewrite-cache"
)
for fixture in "$root"/packages/crew/fixtures/java17-seq; do
  rm -rf "$work"
  cp -R "$fixture" "$work"
  git init --quiet "$work"
  (cd "$work" && retry_mvn "$JAVA17_HOME" test)
  rm -rf "$work"/target
  (cd "$work" && retry_mvn "$JAVA17_HOME" "${rewrite21[@]}")
  rm -rf "$work"/target
  (cd "$work" && retry_mvn "$JAVA21_HOME" "$dependency_plugin:go-offline")
  # On JDK 21 the migrated fixture does not compile at release 21 (name clash) and one test fails
  # by design. Release 17 on JDK 21 compiles it, so the build fetches the Surefire provider and the
  # rest. Not retried; its status does not end the script.
  if ! (cd "$work" && JAVA_HOME="$JAVA21_HOME" PATH="$JAVA21_HOME/bin:$PATH" \
    mvn -B --no-transfer-progress "-Dmaven.repo.local=$repo" -Dmaven.compiler.release=17 \
    --fail-at-end test); then
    echo "JDK 21 build of $(basename "$fixture") after the codemod failed (expected for java17-seq)"
  fi
  rm -rf "$work"
done
# The spring-boot-3 recipe pack: Spring Boot 2.7.18 (the fixture), then what the recipe moves it to.
# Codemod and builds run on JDK 17. These arguments are the command of recipes/spring-boot-3/pack.yml.
rewriteboot=(
  org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run
  -Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-spring:6.37.1
  -Drewrite.activeRecipes=org.openrewrite.java.spring.boot3.UpgradeSpringBoot_3_5
  "-Drewrite.pomCacheDirectory=$home/rewrite-cache"
)
for fixture in "$root"/packages/crew/fixtures/boot27; do
  rm -rf "$work"
  cp -R "$fixture" "$work"
  git init --quiet "$work"
  (cd "$work" && retry_mvn "$JAVA17_HOME" test)
  rm -rf "$work"/target
  (cd "$work" && retry_mvn "$JAVA17_HOME" "${rewriteboot[@]}")
  rm -rf "$work"/target
  # An offline run of the recipe looks for this artifact in the local repository (it is an
  # intermediate version of the javax to jakarta step) and reports a failed download without it.
  (cd "$work" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:get" \
    -Dartifact=jakarta.servlet:jakarta.servlet-api:4.0.4 -Dtransitive=false)
  (cd "$work" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:go-offline")
  # One test fails by design after the codemod (trailing slash matching); the build only fetches
  # what it needs. Not retried; its status does not end the script.
  if ! (cd "$work" && JAVA_HOME="$JAVA17_HOME" PATH="$JAVA17_HOME/bin:$PATH" \
    mvn -B --no-transfer-progress "-Dmaven.repo.local=$repo" --fail-at-end test); then
    echo "JDK 17 build of $(basename "$fixture") after the codemod failed (expected for boot27)"
  fi
  rm -rf "$work"
done
# The junit5 recipe pack on JDK 17: the OpenRewrite plugin, rewrite-testing-frameworks, JUnit 4
# and what the recipe adds (JUnit Jupiter from the fixture's junit-bom 5.14.5). These arguments are
# the command of recipes/junit5/pack.yml; packages/crew/src/recipes/pack.test.ts checks that they
# match. PIT reads the test class path before and after (JUnit 4, then JUnit 5), so both builds
# also fetch the dependency plugin's class path, and the JUnit Platform launcher of 5.14.5 is fetched.
junit5_rewrite=(
  org.openrewrite.maven:rewrite-maven-plugin:6.46.1:run
  -Drewrite.recipeArtifactCoordinates=org.openrewrite.recipe:rewrite-testing-frameworks:3.44.0
  -Drewrite.activeRecipes=org.openrewrite.java.testing.junit5.JUnit4to5Migration
  # As in stepArgs(): the plugin's POM and version cache below SUNSET_HOME. The fixture is on
  # Java 17, not above the JDK 17 of the step, so the run compiles.
  "-Drewrite.pomCacheDirectory=$home/rewrite-cache"
)
(cd "$home/prime" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:get" -Dartifact=org.junit.platform:junit-platform-launcher:1.14.5 -Dtransitive=true)
for fixture in "$root"/packages/crew/fixtures/junit4; do
  rm -rf "$work"
  cp -R "$fixture" "$work"
  git init --quiet "$work"
  (cd "$work" && retry_mvn "$JAVA17_HOME" test)
  (cd "$work" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:build-classpath" -Dmdep.includeScope=test "-Dmdep.outputFile=$home/prime/classpath.txt")
  rm -rf "$work"/target
  (cd "$work" && retry_mvn "$JAVA17_HOME" "${junit5_rewrite[@]}")
  rm -rf "$work"/target
  (cd "$work" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:go-offline")
  (cd "$work" && retry_mvn "$JAVA17_HOME" test)
  (cd "$work" && retry_mvn "$JAVA17_HOME" "$dependency_plugin:build-classpath" -Dmdep.includeScope=test "-Dmdep.outputFile=$home/prime/classpath.txt")
  rm -rf "$work" "$home/prime/classpath.txt"
done
echo "Maven repository primed at $repo"
