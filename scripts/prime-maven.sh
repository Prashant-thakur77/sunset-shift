#!/usr/bin/env bash
# Fills the Maven repository at SUNSET_HOME/m2 online with every dependency and plugin the
# challenger fixtures use, on JDK 8 and on JDK 17, so the Java tests can run Maven with -o.
set -euo pipefail

: "${JAVA8_HOME:?JAVA8_HOME is not set}"
: "${JAVA17_HOME:?JAVA17_HOME is not set}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
home="${SUNSET_HOME:-$HOME/.cache/sunset-shift}"
repo="$home/m2"
work="$home/prime/java8 module"
mkdir -p "$repo" "$(dirname "$work")"

for fixture in "$root"/packages/challenger/fixtures/java8-module; do
  rm -rf "$work"
  cp -R "$fixture" "$work"
  (cd "$work" && JAVA_HOME="$JAVA8_HOME" PATH="$JAVA8_HOME/bin:$PATH" \
    mvn -B --no-transfer-progress "-Dmaven.repo.local=$repo" test)
  rm -rf "$work/target"
  # The patch fixtures use the same dependencies and plugins with release 17.
  (cd "$work" && JAVA_HOME="$JAVA17_HOME" PATH="$JAVA17_HOME/bin:$PATH" \
    mvn -B --no-transfer-progress "-Dmaven.repo.local=$repo" -Dmaven.compiler.release=17 test)
  rm -rf "$work"
done
echo "Maven repository primed at $repo"
