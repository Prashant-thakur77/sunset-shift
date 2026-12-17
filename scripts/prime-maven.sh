#!/usr/bin/env bash
# Fills the Maven repository at SUNSET_HOME/m2 online with every dependency and plugin the
# challenger fixtures use, on JDK 8 and on JDK 17, so the Java tests can run Maven with -o.
# Maven Central sometimes fails a download, so each mvn runs up to 3 times with a pause between.
set -euo pipefail

: "${JAVA8_HOME:?JAVA8_HOME is not set}"
: "${JAVA17_HOME:?JAVA17_HOME is not set}"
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
echo "Maven repository primed at $repo"
