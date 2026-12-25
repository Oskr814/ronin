import type { Wait } from '@domains/model/groups/types.js';

// What the agent answered (plugin/skills/order-issues), checked against the
// issues it was given: only waits of the group's, on one of them or of the
// others going on. The circles are taken out when it's saved
// (groups/waits.ts), the person's word first.

const WHY_MAX = 120;
const FOUND_MAX = 160;

interface Known {
  id: string;
  key: string;
}

export interface OrderContext {
  group: Known[];
  others: Known[];
  // Whether the person said something of the order: without it, nothing is theirs.
  said: boolean;
}

const list = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null) : [];

function text(value: unknown, max: number): string {
  const line = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function parseOrder(raw: string, ctx: OrderContext): { waits: Wait[]; dropped: string[] } {
  const answer: unknown = JSON.parse(raw);
  if (typeof answer !== 'object' || answer === null || !Array.isArray((answer as { needs?: unknown }).needs))
    throw new Error('la respuesta no trae las dependencias');

  const { needs, against } = answer as { needs: unknown; against?: unknown };
  const find = (from: Known[], key: unknown) => from.find((i) => typeof key === 'string' && i.key.toLowerCase() === key.trim().toLowerCase());
  const found = new Map(list(against).map((a) => [`${String(a.issue)}|${String(a.needs)}`.toLowerCase(), text(a.found, FOUND_MAX)]));
  const dropped: string[] = [];

  const waits = list(needs).flatMap((n): Wait[] => {
    const issue = find(ctx.group, n.issue);
    const other = find([...ctx.group, ...ctx.others], n.needs);
    if (!issue || !other || issue.id === other.id) {
      dropped.push(`${String(n.issue)} → ${String(n.needs)}`);
      return [];
    }
    const contrary = found.get(`${String(n.issue)}|${String(n.needs)}`.toLowerCase());
    const person = ctx.said && n.from === 'person';

    return [
      {
        issue: issue.id,
        needs: other.id,
        needsKey: other.key,
        why: text(n.why, WHY_MAX),
        source: person ? 'person' : 'read',
        ...(person && contrary ? { against: contrary } : {}),
      },
    ];
  });

  return { waits: waits.sort((a, b) => Number(b.source === 'person') - Number(a.source === 'person')), dropped };
}
