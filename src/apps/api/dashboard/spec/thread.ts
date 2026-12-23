import type { Db } from '@platform/db/db.js';
import { isAskMark, listAsks, type PrototypeAsk } from '@domains/spec/prototype-asks.js';
import { listMessages, type SpecMessage, type SpecSession } from '@domains/spec/store.js';
import type { ChatMessageView } from '../chat/types.js';
import type { Talk } from '../chat/talk.js';

// An issue and its change have one conversation, wherever it's read: the
// chat's messages, the spec's (#1086) and the changes asked live to its
// prototypes (#931), each kept where it was written and shown in its place.
// The dashboard draws the spec's itself (SpecThread.tsx) and takes the
// asks from here; over a preview, all of it goes as one list (joined).

const RONIN = 'ronin';

// How many messages go over a preview: the rest are in the dashboard.
export const MAX_JOINED = 60;

// A change asked live, as two messages: the person's, with the prototype
// and the element it points at, and ronin's, with the version it left. Both
// when it was asked, so the answer goes after its message.
export function askMessages(a: PrototypeAsk): ChatMessageView[] {
  const base = { n: 0, at: a.createdAt, replyTo: null };
  const asked: ChatMessageView = {
    ...base,
    id: `ask-${a.id}`,
    author: a.author,
    login: a.author,
    fromAgent: false,
    text: a.text,
    status: a.status === 'queued' ? 'queued' : 'done',
    refs: [{ kind: 'prototype', n: a.n, ...(a.pick ? { element: { label: a.pick.label } } : {}) }],
  };
  if (a.status === 'queued') return [asked];

  return [
    asked,
    {
      ...base,
      id: `ask-${a.id}-answer`,
      author: RONIN,
      login: null,
      fromAgent: true,
      text: a.status === 'working' ? '' : a.reply || (a.status === 'done' ? 'Listo.' : 'No salió.'),
      status: a.status,
      ...(a.version !== null ? { note: `Prototipo ${a.n} · v${a.version}` } : {}),
    },
  ];
}

// The spec's message as the chat's: its files open in the dashboard.
function specMessage(m: SpecMessage): ChatMessageView {
  const ronin = m.author === RONIN;

  return {
    id: `spec-${m.n}`,
    n: 0,
    author: m.author,
    login: ronin ? null : m.author,
    fromAgent: ronin,
    at: m.createdAt,
    text: m.text,
    status: m.status,
    replyTo: null,
    ...(m.endedAt ? { endedAt: m.endedAt } : {}),
    ...(m.steps.length ? { steps: m.steps } : {}),
    ...(m.attachments.length ? { files: m.attachments.map(({ name, size }) => ({ name, size })) } : {}),
  };
}

// A spec asked for without saying where to start has an empty first message.
const says = (m: SpecMessage) => m.author === RONIN || m.text.trim() !== '' || m.attachments.length > 0;

// Lists in order each, as one by when: each keeps its own order, also when
// an answer goes after the messages it read while it was written, though it
// started before them.
function merged(...lists: ChatMessageView[][]): ChatMessageView[] {
  const placed = lists.flatMap((list) => {
    let at = '';

    return list.map((m) => {
      if (m.at > at) at = m.at;

      return { at, m };
    });
  });

  return placed.sort((a, b) => a.at.localeCompare(b.at)).map(({ m }) => m);
}

// The chat's, with what was said in the spec and asked of its prototypes in
// its place, the last of it.
export async function joined(db: Db, talk: Talk, session: SpecSession | null, max = MAX_JOINED): Promise<Talk> {
  if (!session) return talk;

  const [messages, asks] = await Promise.all([listMessages(db, session.id), listAsks(db, session.id)]);
  // With earlier ones of the chat out of sight, the spec's before them are too.
  const from = talk.more ? (talk.messages[0]?.at ?? '') : '';
  const ofSpec = merged(messages.filter((m) => says(m) && !isAskMark(m)).map(specMessage), asks.flatMap(askMessages));
  const shown = ofSpec.filter((m) => m.at >= from);
  const all = merged(talk.messages, shown);
  const last = all.slice(-max);
  const cut = last.length < all.length;

  return {
    messages: last,
    // A card goes with the messages around it.
    actions: cut ? talk.actions.filter((card) => card.at >= last[0]!.at) : talk.actions,
    more: talk.more || cut || shown.length < ofSpec.length,
  };
}
