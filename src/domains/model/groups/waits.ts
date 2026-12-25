import type { Wait } from './types.js';

type Edge = Pick<Wait, 'issue' | 'needs'>;

// The waits that can hold together, in the order given: one said twice, of
// an issue with itself, or that would leave issues waiting for each other
// stays out, so none waits forever.
export function withoutCycles(waits: Wait[], had: Edge[] = []): Wait[] {
  const needs = new Map<string, Set<string>>();
  const add = ({ issue, needs: other }: Edge) => needs.set(issue, (needs.get(issue) ?? new Set()).add(other));
  had.forEach(add);

  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);

    return [...(needs.get(from) ?? [])].some((next) => reaches(next, to, seen));
  };

  return waits.filter((w) => {
    if (needs.get(w.issue)?.has(w.needs) || reaches(w.needs, w.issue)) return false;
    add(w);

    return true;
  });
}
