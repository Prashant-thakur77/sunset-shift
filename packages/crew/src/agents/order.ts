/**
 * Leaf-first order of modules. Each module comes after everything it depends on. Modules that
 * depend on each other in a cycle form one unit, reported with its members and moved as one. Ties
 * are broken by id in code unit order, so two runs give the same order.
 */
import { compareCodeUnits } from "@sunset-shift/core";

export interface OrderInput {
  id: string;
  dependsOn: readonly string[];
}

export interface Ordering {
  /** Units in migration order. A unit of one is a plain module; a larger unit is a cycle. */
  units: string[][];
  /** Flat order: the members of each unit in id order, unit by unit. */
  order: string[];
  /** Cycles with their members, in id order. */
  cycles: string[][];
}

/** Strongly connected components by Tarjan's algorithm, iterative so a deep chain cannot overflow the stack. */
function components(
  ids: readonly string[],
  edges: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let counter = 0;
  for (const start of ids) {
    if (index.has(start)) continue;
    const work: { id: string; next: number }[] = [{ id: start, next: 0 }];
    index.set(start, counter);
    low.set(start, counter++);
    stack.push(start);
    onStack.add(start);
    while (work.length > 0) {
      const frame = work[work.length - 1] as { id: string; next: number };
      const targets = edges.get(frame.id) ?? [];
      if (frame.next < targets.length) {
        const to = targets[frame.next++] as string;
        if (!index.has(to)) {
          index.set(to, counter);
          low.set(to, counter++);
          stack.push(to);
          onStack.add(to);
          work.push({ id: to, next: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.id, Math.min(low.get(frame.id) as number, index.get(to) as number));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) {
        low.set(parent.id, Math.min(low.get(parent.id) as number, low.get(frame.id) as number));
      }
      if (low.get(frame.id) === index.get(frame.id)) {
        const members: string[] = [];
        for (;;) {
          const top = stack.pop() as string;
          onStack.delete(top);
          members.push(top);
          if (top === frame.id) break;
        }
        out.push(members.sort(compareCodeUnits));
      }
    }
  }
  return out;
}

export function orderModules(modules: readonly OrderInput[]): Ordering {
  const ids = modules.map((m) => m.id).sort(compareCodeUnits);
  const known = new Set(ids);
  const edges = new Map<string, string[]>();
  for (const m of modules) {
    edges.set(m.id, [...new Set(m.dependsOn)].filter((d) => known.has(d)).sort(compareCodeUnits));
  }
  const comps = components(ids, edges);
  const unitOf = new Map<string, number>();
  comps.forEach((members, i) => {
    for (const id of members) unitOf.set(id, i);
  });
  // Unit graph: a unit waits for the units its members depend on.
  const waiting = comps.map(() => new Set<number>());
  const users = comps.map(() => new Set<number>());
  comps.forEach((members, i) => {
    for (const id of members) {
      for (const dep of edges.get(id) ?? []) {
        const j = unitOf.get(dep) as number;
        if (j !== i) {
          (waiting[i] as Set<number>).add(j);
          (users[j] as Set<number>).add(i);
        }
      }
    }
  });
  const key = (i: number): string => (comps[i] as string[])[0] as string;
  const ready: number[] = [];
  comps.forEach((_, i) => {
    if ((waiting[i] as Set<number>).size === 0) ready.push(i);
  });
  const units: string[][] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => compareCodeUnits(key(a), key(b)));
    const next = ready.shift() as number;
    units.push(comps[next] as string[]);
    for (const user of users[next] as Set<number>) {
      const set = waiting[user] as Set<number>;
      set.delete(next);
      if (set.size === 0) ready.push(user);
    }
  }
  return {
    units,
    order: units.flat(),
    cycles: units.filter((u) => u.length > 1),
  };
}
