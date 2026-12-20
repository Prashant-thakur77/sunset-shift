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
