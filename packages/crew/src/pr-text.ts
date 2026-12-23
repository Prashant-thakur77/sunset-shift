/**
 * The text of a migration pull request: what the change is for, what was checked and what was not.
 * Pure: the same input gives the same text. The hidden markers are not made here; the GitHub client
 * adds them after the body, and the reconcile code finds the pull request by them.
 */

import { redact } from "@sunset-shift/core";
import type { VersionMove } from "./version-moves.js";

/** What the text is made from; every number is optional and a missing one leaves its sentence out. */
export interface PullRequestTextInput {
  module: string;
  pack: string;
  /** Major class version the module's classes had before the change, when known. */
  fromClassMajor?: number | undefined;
  /** Major class version the pack moves the module to. */
  toClassMajor?: number | undefined;
  /** The module type as it is: its Maven packaging (`jar`, `war`, ...). */
  packaging: string;
  /** Tests that ran before the change, failing ones included (the manifest's `totals.executed`). */
  testsRun?: number | undefined;
  /** Calls of tests that already failed before the change (the manifest's `totals.failed`, same unit as `testsRun`; not the number of ids in `failingBefore`). */
  failedBefore?: number | undefined;
  /** Recorded calls compared with the old behaviour. */
  callsCompared?: number | undefined;
  /** Packages (`java.base/java.lang`) the patch opens for the tests only; none leaves the text as it is. */
  testOnlyOpens?: readonly string[] | undefined;
  /** First lines of the Challenger's refusals of earlier attempts that this patch cured. */
  curedRefusals?: readonly string[] | undefined;
  /** What people wrote when they refused earlier patches of this module in the approval inbox. */
  personRefusals?: readonly string[] | undefined;
  /** Version changes against the base branch; given and empty says no version is changed, missing leaves the paragraph out. */
  versionMoves?: readonly VersionMove[] | undefined;
}

/** At most this many version moves are named. */
const MOVES_SHOWN = 12;

/** Each person's refusal is cut to this many characters in the text. */
const PERSON_CHARS = 400;

/** At most this many cured refusals are named. */
const CURED_SHOWN = 3;
/** Each cured refusal is cut to this many characters. */
const CURED_CHARS = 300;

/** The Java version of a class major version (52 is Java 8); `undefined` below Java 1.1's 45. */
export function javaOfClassMajor(major: number | undefined): number | undefined {
  if (major === undefined || !Number.isInteger(major) || major < 45) return undefined;
  return major - 44;
}

/** A name as plain text: no mention, no code span, no HTML comment, no control character. */
export function plainName(name: string): string {
  return Array.from(name, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return " ";
    if (ch === "@") return "(at)";
    if (ch === "`") return "'";
    if (ch === "<" || ch === ">") return "_";
    return ch;
  }).join("");
}

/** Packagings other projects may depend on as a library. */
const LIBRARY_PACKAGINGS: ReadonlySet<string> = new Set(["jar", "bundle", "maven-plugin", "pom"]);

/** A count worth printing: a whole number above 0. */
const positive = (n: number | undefined): n is number =>
  n !== undefined && Number.isSafeInteger(n) && n > 0;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function pullRequestText(input: PullRequestTextInput): string {
  const module = plainName(input.module);
  const pack = plainName(input.pack);
  const from = javaOfClassMajor(input.fromClassMajor);
  const to = javaOfClassMajor(input.toClassMajor);
  const move =
    to === undefined
      ? "to a newer Java"
      : from === undefined
        ? `to Java ${to}`
        : `from Java ${from} to Java ${to}`;
  const target = to === undefined ? "the new Java" : `Java ${to}`;

  const onPurpose =
    `On purpose: compiled classes need ${target} from now on. This is what the change is for.` +
    (LIBRARY_PACKAGINGS.has(input.packaging)
      ? ` If other projects use it as a library, they need ${target} too: release it as a new major version or keep a branch for the older Java.`
      : "");

  const checked: string[] = [];
  if (positive(input.testsRun)) {
    const failed = positive(input.failedBefore) ? input.failedBefore : 0;
    if (failed < input.testsRun) {
      const passed = input.testsRun - failed;
      const verb = passed === 1 ? "passes" : "pass";
      const already = failed > 0 ? ` (${failed} more already failed before it)` : "";
      checked.push(
        `the ${plural(passed, "test", "tests")} that passed before the change ran again on ${target} and ${verb}${already}`,
      );
    }
  }
  checked.push("the test files are unchanged");
  if (positive(input.callsCompared)) {
    checked.push(`${plural(input.callsCompared, "recorded call", "recorded calls")} compared`);
  }

  const opened = (input.testOnlyOpens ?? []).map(plainName);
  const openedNote =
    opened.length === 0
      ? ""
      : ` The tests run with ${opened.join(", ")} opened (--add-opens). If the library itself needs that, a program that uses it on Java ${to ?? 17} has to open the package too.`;

  const cured = (input.curedRefusals ?? [])
    .slice(0, CURED_SHOWN)
    .map((r) => Array.from(plainName(r).replaceAll('"', "'")).slice(0, CURED_CHARS).join(""));
  const curedNote =
    cured.length === 0
      ? []
      : [
          `Asked for by the crew's own checks: an earlier attempt was refused with ${cured.map((r) => `"${r}"`).join("; ")}. This patch passes the same checks.`,
        ];

  const movesNote: string[] = [];
  if (input.versionMoves !== undefined) {
    const all = input.versionMoves;
    const named = all
      .slice(0, MOVES_SHOWN)
      .map((m) => `${plainName(m.name)} ${plainName(m.from)} to ${plainName(m.to)}`);
    const rest = all.length - named.length;
    const list =
      named.length === 0
        ? "no version is changed."
        : `${named.join("; ")}${rest > 0 ? `; and ${rest} more` : ""}. Every other version is the one the base branch has.`;
    movesNote.push(
      `Against the base branch: ${list} Commits before the last one on this pull request are earlier attempts of the crew that it dropped; please judge the whole change against the base branch, not against them.`,
    );
  }

  // Outside text: redacted, then made plain like every other outside name; line breaks become spaces.
  const personNote = (input.personRefusals ?? [])
    .filter((r) => r.trim() !== "")
    .map(
      (r) =>
        `A person refused an earlier patch of this module: ${Array.from(
          plainName(redact(r)).replace(/\s+/g, " ").trim(),
        )
          .slice(0, PERSON_CHARS)
          .join("")}`,
    );

  return [
    `Sunset Shift migrates ${module} ${move} with the ${pack} pack.`,
    onPurpose,
    `Checked: ${checked.join("; ")}.`,
    ...movesNote,
    ...curedNote,
    ...personNote,
    `Not checked: the application was not started in its real surroundings.${openedNote}`,
  ].join("\n\n");
}
