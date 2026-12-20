import { isPending, type Finding } from './model.js';

// n and p in Archivos (#1149, part 2): the next or the one before still to
// resolve, in the diff's order, from the current one. Without a current
// one, from where the list is scrolled: `below` is the first finding (of the
// order) at or under the top of the view, or -1 if all are above it.

export type Step = { id: string; note?: string } | { note: string };

export function stepFinding(order: Finding[], cur: string | null, dir: 1 | -1, below: number): Step {
  if (!order.length) return { note: 'No hay hallazgos.' };

  const left = order.filter(isPending);
  if (!left.length) return { note: 'No quedan hallazgos sin resolver.' };

  const i = cur ? order.findIndex((f) => f.id === cur) : -1;
  if (i < 0) {
    const start = below < 0 ? order.length : below;
    const next = dir > 0 ? order.slice(start).find(isPending) : order.slice(0, start).filter(isPending).pop();

    return { id: (next ?? (dir > 0 ? left[0] : left[left.length - 1])).id };
  }

  for (let k = 1; k <= order.length; k++) {
    const f = order[(((i + dir * k) % order.length) + order.length) % order.length];
    if (f.id === cur) return isPending(f) ? { id: f.id, note: 'Es el único sin resolver.' } : { id: f.id };
    if (!isPending(f)) continue;

    const wrapped = dir > 0 ? i + k >= order.length : i - k < 0;

    return wrapped ? { id: f.id, note: dir > 0 ? 'De vuelta al primero sin resolver.' : 'De vuelta al último sin resolver.' } : { id: f.id };
  }

  return { note: 'No quedan hallazgos sin resolver.' };
}

// Where a finding is in a list, as the popover says it: «3/8». The popover
// gives it those still to resolve, or an answer's marks.
export function positionOf(order: Finding[], id: string): string {
  const i = order.findIndex((f) => f.id === id);

  return i < 0 ? '' : `${i + 1}/${order.length}`;
}
