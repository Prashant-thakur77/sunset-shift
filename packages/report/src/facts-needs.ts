/**
 * Groups the things that need a person by root cause. A module parked only because a dependency is
 * parked is listed under that dependency's item; a parked module and the approval it waits for are
 * one item. Reads only the `PersonFact`s that `collectFacts` made.
 */
import type { Fact, NeedItem, PersonFact } from "./facts.js";

const DEPENDENCY_PREFIX = "dependency ";
const PARKED_SUFFIX = " parked";

/** The module id a "dependency X parked" reason names; `undefined` for any other reason. */
export function dependencyOf(reason: string): string | undefined {
  if (!reason.startsWith(DEPENDENCY_PREFIX)) return undefined;
  const rest = reason.slice(DEPENDENCY_PREFIX.length);
  const end = rest.indexOf(PARKED_SUFFIX);
  return end > 0 ? rest.slice(0, end) : undefined;
}

/** `cryptid:cryptid-core` is shown as `cryptid-core`: the part after the last colon. */
export function shortModule(module: string): string {
  const at = module.lastIndexOf(":");
  return at >= 0 && at < module.length - 1 ? module.slice(at + 1) : module;
}

/** The raw build output a reason may carry after its own words; the report cuts it off. */
const MAVEN_TAIL = "; end of Maven output";
/** The longest reason the report shows; the full reason stays in the facts and in `sunset status`. */
export const REASON_LIMIT = 160;

/**
 * A reason as the report shows it: without the Maven output after `; end of Maven output`, then at
 * most `REASON_LIMIT` characters, cut at a word boundary with `…`.
 */
export function shortReason(reason: string): string {
  const cut = reason.indexOf(MAVEN_TAIL);
  const head = (cut >= 0 ? reason.slice(0, cut) : reason).trim();
  if (head.length <= REASON_LIMIT) return head;
  const room = head.slice(0, REASON_LIMIT - 1);
  const space = room.lastIndexOf(" ");
  return `${(space > 0 ? room.slice(0, space) : room).trimEnd()}…`;
}

const isCode = (word: string): boolean => {
  if (word === "") return false;
  for (const ch of word) {
    const lower = ch >= "a" && ch <= "z";
    const digit = ch >= "0" && ch <= "9";
    if (!lower && !digit && ch !== "_") return false;
  }
  return word.charAt(0) >= "a" && word.charAt(0) <= "z";
};

/**
 * The code a reason starts with: the word before its first colon (`capture_failed: ...`), else its
 * `dependency` for a `dependency x parked` reason, else `other`.
 */
export function reasonCode(reason: string): string {
  const text = reason.trim();
  const colon = text.indexOf(":");
  if (colon > 0 && isCode(text.slice(0, colon))) return text.slice(0, colon);
  return text.startsWith(DEPENDENCY_PREFIX) ? "dependency" : OTHER_GROUP;
}

/** The group of reasons that start with no code. */
export const OTHER_GROUP = "other";

/** A reason without the code it starts with, which the group's heading already says. */
export function reasonAfterCode(reason: string, code: string): string {
  const text = reason.trim();
  return text.startsWith(`${code}:`) ? text.slice(code.length + 1).trim() : text;
}

/** The group of items waiting for an approval; it comes first. */
export const APPROVAL_GROUP = "approval";

/** What a cause means and what a person can do, per reason code. */
export const CAUSES: Readonly<Record<string, { heading: string; meaning: string | null }>> = {
  [OTHER_GROUP]: { heading: "Other causes", meaning: null },
  [APPROVAL_GROUP]: {
    heading: "Waiting for your approval",
    meaning: "These changes wait for a person to approve them before the crew goes on.",
  },
  capture_failed: {
    heading: "Old code does not build or test on the old JDK",
    meaning:
      "The crew could not record how the code behaves before the move, so it changed nothing. Make the module build and run its tests on the old JDK, then run the night again.",
  },
  same_patch: {
    heading: "The fix stopped changing",
    meaning:
      "Two attempts in a row gave the same patch, so the crew stopped. Read the last attempt and finish the change by hand or give the module a hint.",
  },
  test_keeper_failed: {
    heading: "Tests could not be kept working",
    meaning:
      "The Test-keeper could not make the module's tests pass after the move. Read the failing tests in the attempt's log and fix them or the change.",
  },
  manifest_tampered: {
    heading: "Frozen tests changed or went missing",
    meaning:
      "The manifest of the frozen tests did not match its stored hash, so nothing was merged. Check who changed the frozen tests, then start the module again.",
  },
  attempt_limit: {
    heading: "Ran out of attempts",
    meaning:
      "The module used every attempt without passing the checks. Read the last refusal and decide whether to try again or move it by hand.",
  },
  error: {
    heading: "A step failed with an error",
    meaning:
      "A step stopped on an error, often from a service such as GitHub. Read the error, fix its cause and run the night again.",
  },
  dependency: {
    heading: "Waiting for a module it depends on",
    meaning:
      "The module waits for another module that did not finish. Deal with that module first.",
  },
};

export interface NeedGroup {
  /** The reason code, or `approval`. */
  code: string;
  /** The cause in words, or the code itself when it is not known. */
  heading: string;
  /** What it means and what a person can do; null for an unknown code. */
  meaning: string | null;
  items: NeedItem[];
}

/**
 * The items grouped by the code their reason starts with, items waiting for an approval first in
 * their own group. Groups keep the order of their first item; items keep their order. Made from
 * `NeedItem`s alone, so a stored night renders the same way.
 */
export function groupByCause(items: readonly NeedItem[]): NeedGroup[] {
  const groups = new Map<string, NeedItem[]>();
  const approvals = items.filter((i) => i.approval.value);
  if (approvals.length > 0) groups.set(APPROVAL_GROUP, approvals);
  for (const item of items) {
    if (item.approval.value) continue;
    const code = reasonCode(item.reason.value);
    const list = groups.get(code) ?? [];
    list.push(item);
    groups.set(code, list);
  }
  return [...groups].map(([code, list]) => {
    const known = Object.hasOwn(CAUSES, code) ? CAUSES[code] : undefined;
    return {
      code,
      heading: known?.heading ?? code,
      meaning: known?.meaning ?? null,
      items: list,
    };
  });
}

/** `sunset-shift-fleet/nalu` is shown as `nalu`: the part after the last slash. */
export function shortRepo(repo: string): string {
  const at = repo.lastIndexOf("/");
  return at >= 0 && at < repo.length - 1 ? repo.slice(at + 1) : repo;
}

const keyOf = (p: PersonFact) => `${p.repo.value}\n${p.module.value}`;

export interface GroupOptions {
  /** The dashboard address people approve at: `DASHBOARD_PUBLIC_URL` or the loopback address. */
  dashboardUrl: string;
  /** The pull request URL or name of a module, when the night's events hold one. */
  pullRequestOf: (repo: string, module: string) => string | undefined;
}

export function groupNeeds(needs: readonly PersonFact[], options: GroupOptions): NeedItem[] {
  const parked = needs.filter((n) => n.what.value === "parked");
  const byKey = new Map(parked.map((p) => [keyOf(p), p]));
  const resolveDependency = (from: PersonFact, dep: string): PersonFact | undefined => {
    const same = byKey.get(`${from.repo.value}\n${dep}`);
    if (same !== undefined) return same;
    const others = parked.filter((p) => p.module.value === dep);
    return others.length === 1 ? others[0] : undefined;
  };
  /** The parked module at the end of a chain of "dependency parked" reasons. */
  const rootOf = (start: PersonFact): PersonFact => {
    const seen = new Set<PersonFact>([start]);
    let current = start;
    for (;;) {
      const dep = dependencyOf(current.reason.value);
      const next = dep === undefined ? undefined : resolveDependency(current, dep);
      // A cycle ends at the module where it closes.
      if (next === undefined || seen.has(next)) return current;
      seen.add(next);
      current = next;
    }
  };

  const roots = new Map<PersonFact, { blocked: PersonFact[]; approval: PersonFact | undefined }>();
  for (const p of parked) {
    const root = rootOf(p);
    const entry = roots.get(root) ?? { blocked: [], approval: undefined };
    if (root !== p) entry.blocked.push(p);
    roots.set(root, entry);
  }

  const standalone: PersonFact[] = [];
  for (const n of needs) {
    if (n.what.value === "parked") continue;
    const own = n.what.value.startsWith("approval:") ? byKey.get(keyOf(n)) : undefined;
    const entry = own === undefined ? undefined : roots.get(own);
    if (entry !== undefined) {
      // A second approval for a root that already has one is the same need: not listed again.
      entry.approval ??= n;
    } else standalone.push(n);
  }

  const link = (label: string, url: string): { label: string; url: string } => ({ label, url });
  const make = (
    root: PersonFact,
    blocked: readonly PersonFact[],
    approval: PersonFact | undefined,
  ): NeedItem => {
    const isApproval = approval !== undefined || root.what.value.startsWith("approval:");
    const waitedFrom = root.waited.value === "not recorded" && approval ? approval : root;
    const links: { label: string; url: string }[] = [];
    const pr = options.pullRequestOf(root.repo.value, root.module.value);
    if (pr?.startsWith("http")) links.push(link("Pull request", pr));
    if (isApproval) links.push(link("Approve", options.dashboardUrl));
    const prName = pr !== undefined && !pr.startsWith("http") ? ` (pull request ${pr})` : "";
    const src = root.what.source;
    const action: Fact<string> = isApproval
      ? { value: `approve it in the chat message or on the dashboard${prName}`, source: src }
      : root.action;
    const what = approval === undefined ? root.what : approval.what;
    return {
      repo: root.repo,
      module: root.module,
      what: isApproval && what.value === "parked" ? { value: "approval", source: src } : what,
      reason: root.reason,
      action,
      waited: waitedFrom.waited,
      links: { value: links, source: src },
      blocks: { value: blocked.map((b) => shortModule(b.module.value)), source: src },
      approval: { value: isApproval, source: src },
    };
  };

  const items: { item: NeedItem; index: number }[] = [];
  for (const [root, entry] of roots)
    items.push({ item: make(root, entry.blocked, entry.approval), index: items.length });
  for (const n of standalone) items.push({ item: make(n, [], undefined), index: items.length });
  // The item that holds up most modules comes first; ties keep the order of the stores.
  return items
    .toSorted(
      (a, b) => b.item.blocks.value.length - a.item.blocks.value.length || a.index - b.index,
    )
    .map((x) => x.item);
}
