import type { ThreadEntry } from '@ui/components/conversation/entries.js';

// Where the issue's spec goes in its chat (#1086): after what was said
// before it was asked for. What was written in the chat while it went on
// (from a preview, or the page of its change) goes among its messages, by
// when, each with the cards it asked for; what came once it ended, after it.

export interface Placed<E> {
  at: string;
  entries: E[];
}

export function aroundSpec<M extends { at: string }, C, B>(
  entries: Array<ThreadEntry<M, C, B>>,
  spec: { startedAt: string; endedAt: string | null },
): { before: Array<ThreadEntry<M, C, B>>; among: Array<Placed<ThreadEntry<M, C, B>>>; after: Array<ThreadEntry<M, C, B>> } {
  const start = entries.findIndex((e) => e.kind === 'message' && e.m.at >= spec.startedAt);
  if (start < 0) return { before: entries, among: [], after: [] };

  const among: Array<Placed<ThreadEntry<M, C, B>>> = [];
  const after: Array<ThreadEntry<M, C, B>> = [];
  // An answer may go after messages it read that came once it had started: it keeps its place.
  let at = '';
  entries.slice(start).forEach((e, i, rest) => {
    if (e.kind === 'message' && e.m.at > at) at = e.m.at;
    // What the work waits for is said at the end.
    const waits = e.kind === 'block' && i === rest.length - 1;

    if (waits || (spec.endedAt !== null && at > spec.endedAt)) after.push(e);
    else if (e.kind === 'message' || !among.length) among.push({ at, entries: [e] });
    else among.at(-1)!.entries.push(e);
  });

  return { before: entries.slice(0, start), among, after };
}
