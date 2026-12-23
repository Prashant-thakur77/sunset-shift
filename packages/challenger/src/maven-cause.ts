/**
 * The first `[ERROR]` line of Maven's output that states a cause, for the reason of a failed
 * capture. The end of the output is the reactor summary, which says nothing a maintainer can act on.
 */
import { redact } from "@sunset-shift/core";

/** Same limit as the end of the output that the reason held before. */
export const CAUSE_MAX_CHARS = 1500;

const CAUSE_TEXTS = [
  "Failed to execute goal",
  "Could not resolve",
  "Could not find artifact",
  "COMPILATION ERROR",
  "TestNG support requires version",
];

/** Lines that are help, stack trace hints or reactor summary rows, never a cause. */
const NOT_CAUSE = [
  "[Help ",
  "-> [Help",
  "Re-run Maven",
  "To see the full stack trace",
  "For more information about the errors",
  "After correcting the problems",
  "mvn <args> -rf",
  "SKIPPED",
  "SUCCESS [",
  "FAILURE [",
  "Reactor Summary",
];

/** A plugin that could not be resolved: `Plugin a:b:1 or one of its dependencies could not be resolved`. */
function pluginUnresolved(body: string): boolean {
  return body.includes("Plugin ") && body.includes("could not be resolved");
}

function isCause(body: string): boolean {
  if (NOT_CAUSE.some((text) => body.includes(text))) return false;
  if (CAUSE_TEXTS.some((text) => body.includes(text))) return true;
  return pluginUnresolved(body) || /\.java:\[\d+,\d+\]/.test(body);
}

/** Replaces each absolute folder path of `text` by its last segment: local paths say nothing. */
function withoutFolders(text: string): string {
  return text
    .split(" ")
    .map((token) => {
      const start = token.indexOf("/");
      if (start < 0 || token.startsWith("http") || token.includes("://")) return token;
      if (start > 0 && !/^[(["'=]/.test(token)) return token;
      const last = token.lastIndexOf("/");
      return last === start && start === 0 && token.length === 1
        ? token
        : `${token.slice(0, start)}${token.slice(last + 1)}`;
    })
    .join(" ");
}

/** The first cause line of `output`, redacted and cut, or `undefined` when none states one. */
export function mavenCause(output: string): string | undefined {
  for (const raw of output.split("\n")) {
    const at = raw.indexOf("[ERROR]");
    if (at < 0) continue;
    const body = raw.slice(at + "[ERROR]".length).trim();
    if (body === "" || !isCause(body)) continue;
    return redact(withoutFolders(body)).slice(0, CAUSE_MAX_CHARS);
  }
  return undefined;
}
