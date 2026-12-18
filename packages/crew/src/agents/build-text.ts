/**
 * How Tirion is told to build. Tirion runs with no network, so it must use the Maven repository the
 * crew's own builds fill (`<SUNSET_HOME>/m2`), offline, with the JDK of the target. The crew resolves
 * any missing dependency itself, outside Tirion, with network.
 */

export interface BuildInstructions {
  /** The Maven local repository the crew fills (`-Dmaven.repo.local`). */
  localRepo: string;
  /** The JDK to build with. */
  javaHome: string;
}

/** The task section "Building", as Markdown without its heading. */
export function buildInstructions(build: BuildInstructions): string {
  const command = `mvn -o -B -Dmaven.repo.local=${build.localRepo} test`;
  return [
    `Build and test only with: \`${command}\``,
    `Run it with JAVA_HOME=${build.javaHome} and ${build.javaHome}/bin first on PATH.`,
    "",
    "- Never use `./mvnw` or the Maven wrapper, and never the default `~/.m2`.",
    "- The network is closed on purpose. Do not try to reach it and do not ask for permission to.",
    `- The repository ${build.localRepo} lies outside your worktree. If your sandbox cannot read it, say so in your final text and stop; do not look for another repository.`,
    "- If the fix needs a dependency or plugin that is not in that repository, change the build file (`pom.xml`) anyway, name the missing coordinates (`groupId:artifactId:version`) in your final text, and stop. The crew downloads them and builds again.",
  ].join("\n");
}
