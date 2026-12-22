/**
 * The cause of a machine fault (task 067): the first line of its reason with what differs between
 * modules taken out, so that one fault on three modules reads the same and three faults of their own
 * do not. The repository, the module, paths, numbers, hashes and session ids become placeholders,
 * and so does a GitHub `owner:branch` head reference of the repository's owner.
 */
export function faultCause(reason: string, repo: string, module: string): string {
  const line = reason.split("\n", 1)[0] ?? "";
  const name = repo.split("/").at(-1) ?? repo;
  const owner = repo.includes("/") ? (repo.split("/")[0] ?? "") : "";
  return line
    .split(" ")
    .filter((word) => word !== "")
    .map((word) => causeWord(word, { repo, name, module, owner }))
    .join(" ");
}

type Names = { repo: string; name: string; module: string; owner: string };

/** Characters kept around a word: `error:` stays `error:`, `(o/a)` becomes `(<path>)`. */
const EDGE = new Set(["'", '"', "`", "(", ")", "[", "]", "{", "}", "<", ">", ",", ";", ":", "."]);
const HEX = /^[0-9a-f]{7,}$/i;
const DIGIT = /\d/;

function causeWord(word: string, names: Names): string {
  let start = 0;
  let end = word.length;
  while (start < end && EDGE.has(word.charAt(start))) start++;
  while (end > start && EDGE.has(word.charAt(end - 1))) end--;
  const core = word.slice(start, end);
  const placeholder = placeholderOf(core, names);
  return placeholder === undefined
    ? word
    : `${word.slice(0, start)}${placeholder}${word.slice(end)}`;
}

function placeholderOf(core: string, names: Names): string | undefined {
  if (core === "") return undefined;
  if (isHeadRef(core, names.owner)) return "<head>";
  if (core === names.repo || core === names.name) return "<repo>";
  if (core === names.module) return "<module>";
  if (core.includes("/") || core.includes("\\")) return "<path>";
  // Numbers, hashes and session ids: anything with a digit, or a long hexadecimal word.
  if (DIGIT.test(core) || HEX.test(core)) return "<id>";
  return undefined;
}

/**
 * A GitHub head reference `owner:branch` of the repository's owner, whatever the branch is called.
 * Plain string comparison, no pattern; GitHub owner names compare without case.
 */
function isHeadRef(core: string, owner: string): boolean {
  if (owner === "") return false;
  const colon = core.indexOf(":");
  if (colon <= 0 || colon === core.length - 1) return false;
  return core.slice(0, colon).toLowerCase() === owner.toLowerCase();
}
