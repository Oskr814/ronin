import type { Message } from './types.js';

// The chat of an issue and its PR (#1079), wherever it's drawn: the
// dashboard's column and the live preview's (#1084). Its messages, ronin's
// cards and the block of its work, in one list. The shapes are the least
// each needs: ui/ doesn't import the server's types.

export interface EntryMessage {
  n: number;
  at: string;
  // Whose session answers: ronin's answer to each person.
  replyTo: number | null;
  // In a spec's chat (#1209), whose numbers those are: each part's conversation counts its own.
  conversation?: string;
}

export interface EntryCard {
  at: string;
  // The message that asked for it.
  after: number | null;
  conversation?: string;
}

export interface EntryBlock {
  // Null when ronin didn't keep when: it goes last.
  at: string | null;
}

export type ThreadEntry<M, C, B> = { kind: 'message'; m: M } | { kind: 'card'; card: C } | { kind: 'block'; block: B };

// Each card after the answer to the message that asked for it (or that
// message, while there's none), and by when, the one whose message isn't
// shown. The block of its work (#1085), where it blocked: before the first
// message after it, or last.
export function interleave<M extends EntryMessage, C extends EntryCard, B extends EntryBlock>(
  messages: M[],
  cards: C[] = [],
  block: B | null = null,
): Array<ThreadEntry<M, C, B>> {
  const entries = withCards<M, C, B>(messages, cards);
  if (!block) return entries;

  const at = block.at;
  const next = at === null ? -1 : entries.findIndex((e) => e.kind === 'message' && e.m.at > at);
  const entry = { kind: 'block' as const, block };

  return next < 0 ? [...entries, entry] : [...entries.slice(0, next), entry, ...entries.slice(next)];
}

function withCards<M extends EntryMessage, C extends EntryCard, B>(messages: M[], cards: C[]): Array<ThreadEntry<M, C, B>> {
  const after = new Map<M, C[]>();
  const loose: C[] = [];
  for (const card of [...cards].sort((a, b) => a.at.localeCompare(b.at))) {
    const anchor =
      card.after === null ? undefined : messages.findLast((m) => m.conversation === card.conversation && (m.n === card.after || m.replyTo === card.after));
    if (anchor) after.set(anchor, [...(after.get(anchor) ?? []), card]);
    else loose.push(card);
  }

  const entries: Array<ThreadEntry<M, C, B>> = [];
  for (const m of messages) {
    while (loose.length && loose[0]!.at < m.at) entries.push({ kind: 'card', card: loose.shift()! });
    entries.push({ kind: 'message', m });
    for (const card of after.get(m) ?? []) entries.push({ kind: 'card', card });
  }

  return [...entries, ...loose.map((card) => ({ kind: 'card' as const, card }))];
}

// Where a person's message is while ronin answers.
const NOTES: Record<string, string> = { queued: 'en cola', told: 'le llega mientras responde', taken: 'ronin lo está leyendo' };
export const waitNote = (m: Message): string | null => NOTES[m.status] ?? null;

// Someone else's message goes on the left with their name; the person's own, on the right.
export function asMessage<M extends Message & { login: string | null }>(m: M, me: string): Message {
  return { ...m, team: !m.fromAgent && m.login !== null && m.login !== me };
}
