import type { Ordered } from './model.js';

// Where each issue goes in the drawing of the order, as a git history's:
// one row each, what's needed always above who needs it, and a lane per
// issue still to come that something above leads to.

export interface GraphNode {
  issue: Ordered;
  // One of the needed ones that isn't of those delegated together.
  outside: boolean;
  lane: number;
}
export interface GraphLine {
  from: number;
  to: number;
  // The lane it goes down by: the one of who needs it.
  lane: number;
}
export interface Graph {
  nodes: GraphNode[];
  lines: GraphLine[];
  lanes: number;
  // Without a line to any other.
  loose: Ordered[];
}

export function graphOf(issues: Ordered[], all: Ordered[]): Graph {
  const mine = new Set(issues.map((i) => i.item));
  const needs = new Map(issues.map((i) => [i.item, (i.waits ?? []).map((x) => x.item)]));
  const outside = all.filter((i) => !mine.has(i.item) && [...needs.values()].some((n) => n.includes(i.item)));
  const every = [...outside, ...issues];
  const kids = (item: string) => issues.filter((i) => needs.get(i.item)!.includes(item));
  const linked = every.filter((i) => needs.get(i.item)?.length || kids(i.item).length);
  const loose = issues.filter((i) => !linked.includes(i));

  // Each after all it needs; what follows from the last one, first, so a chain stays together.
  const rows: Ordered[] = [];
  const placed = new Set<string>();
  const ready = (i: Ordered) => (needs.get(i.item) ?? []).every((n) => placed.has(n) || !linked.some((l) => l.item === n));
  const place = (i: Ordered) => {
    if (placed.has(i.item) || !ready(i)) return;
    placed.add(i.item);
    rows.push(i);
    kids(i.item).forEach(place);
  };
  linked.forEach(place);
  // In a circle, which only a mistake makes: as they came.
  rows.push(...linked.filter((i) => !placed.has(i.item)));

  const at = new Map(rows.map((i, n) => [i.item, n]));
  // Through another one it's needed already: the line would say it twice.
  const reaches = (from: string, to: string): boolean => (needs.get(from) ?? []).some((n) => n === to || reaches(n, to));
  const direct = (item: string) => {
    const own = needs.get(item) ?? [];
    return own.filter((n) => at.has(n) && at.get(n)! < at.get(item)! && !own.some((o) => o !== n && at.get(o)! < at.get(item)! && reaches(o, n)));
  };
  const lanes: Array<string | null> = [];
  const laneOf = new Map<string, number>();
  const take = (item: string, prefer?: number) => {
    const free = prefer !== undefined && !lanes[prefer] ? prefer : lanes.findIndex((l) => !l);
    const lane = free < 0 ? lanes.length : free;
    lanes[lane] = item;
    laneOf.set(item, lane);
  };
  const nodes = rows.map((issue) => {
    if (!laneOf.has(issue.item)) take(issue.item);
    const lane = laneOf.get(issue.item)!;
    lanes[lane] = null;
    for (const k of rows) if (direct(k.item).includes(issue.item) && !laneOf.has(k.item)) take(k.item, lane);

    return { issue, lane, outside: !mine.has(issue.item) };
  });
  const lines = rows.flatMap((i, to) => direct(i.item).map((n) => ({ from: at.get(n)!, to, lane: laneOf.get(i.item)! })));

  return { nodes, lines, lanes: Math.max(1, lanes.length), loose };
}

// What has to do with one of them: all it needs and all that need it.
export function relatedTo(item: string, issues: Ordered[]): Set<string> {
  const out = new Set([item]);
  const up = (k: string) =>
    issues
      .find((i) => i.item === k)
      ?.waits?.forEach((x) => {
        if (!out.has(x.item)) up(add(x.item));
      });
  const down = (k: string) =>
    issues.forEach((i) => {
      if (i.waits?.some((x) => x.item === k) && !out.has(i.item)) down(add(i.item));
    });
  const add = (k: string) => (out.add(k), k);
  up(item);
  down(item);

  return out;
}
