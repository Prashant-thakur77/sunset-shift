/**
 * How Tirion is told to build. Tirion runs with no network, so it must use the Maven repository the
 * crew's own builds fill (`<SUNSET_HOME>/m2`), offline, with the JDK of the target. The crew resolves
 * any missing dependency itself, outside Tirion, with network.
 */

import { join } from "node:path";
import { MAVEN_LOCAL_DIR, SCRATCH_DIR } from "@sunset-shift/core";

export interface BuildInstructions {
  /** The Maven repository the crew fills; Tirion reads it as the tail (`-Dmaven.repo.local.tail`). */
  localRepo: string;
  /** Absolute path of the worktree; its `.sunset-m2` is the only repository Maven writes to. */
  worktree: string;
  /** The JDK to build with. */
  javaHome: string;
}

/** The task section "Building", as Markdown without its heading. */
export function buildInstructions(build: BuildInstructions): string {
  const scratch = join(build.worktree, SCRATCH_DIR);
  const command = `mvn -o -B -Dmaven.repo.local=${build.worktree}/${MAVEN_LOCAL_DIR} -Dmaven.repo.local.tail=${build.localRepo} test`;
  return [
    `Build and test only with: \`${command}\``,
    `Run it with JAVA_HOME=${build.javaHome} and ${build.javaHome}/bin first on PATH.`,
    "",
    "- Never use `./mvnw` or the Maven wrapper, and never the default `~/.m2`.",
    "- The network is closed on purpose. Do not try to reach it and do not ask for permission to.",
    "- Every read and write stays inside the worktree. Do not `cd` or `ls` outside it, and do not open files outside it.",
    `- The crew's Maven repository (${build.localRepo}) is read-only and needs no inspection. Do not browse it.`,
    `- Scratch files go only in ${scratch} (your $TMPDIR). Use it for \`mktemp\` and any temporary output.`,
    "- Never redirect output to `$HOME`, `/tmp` or any path outside the worktree. A command that reaches outside the worktree is refused and stops the session.",
    "- If the fix needs a dependency or plugin that is not in that repository, change the build file (`pom.xml`) anyway, name the missing coordinates (`groupId:artifactId:version`) in your final text, and stop. The crew downloads them and builds again.",
  ].join("\n");
}
