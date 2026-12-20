import type { Db } from '@platform/db/db.js';
import { isCommand } from '@domains/chat/constants.js';
import { currentPart, isClosed, partName, partOf, partSays, threadOf, type SpecPart, type SpecThread } from '@domains/chat/parts.js';
import { listCards } from '@domains/chat/actions/store.js';
import { conversationsOf, foldedCounts, listMessages, listTogether, type PartConversation } from '@domains/chat/store.js';
import { marksOfConversation } from '@domains/review/findings/answers.js';
import { lastSessionOf } from '@domains/spec/store.js';
import { specIssueOf } from '@domains/chat/spec.js';
import { joined } from '../spec/thread.js';
import { chatActionView, type ChatActionView } from './actions/view.js';
import type { ChatMessageView, ChatPartRead, ChatPartView, ChatThreadView } from './types.js';
import { shown, withMarks, type Talk } from './talk.js';

// One chat for a spec and its parts (#1209): each has its conversation, with
// its branch, its sessions and its cards, and here they're read as one. The
// page open says which one a message goes to. What was said in a closed part
// folds into a line of its own; what's written there later is listed on its
// page, and everywhere else folds with it: it isn't the work in progress.

// A change asked from a closed part, for the one in progress (actions/part-change.ts).
export const PART_CHANGE = 'part-change';

export interface ThreadPlace {
  spec: SpecThread;
  // The part of the page open.
  here: SpecPart;
  conversations: PartConversation[];
}

export async function threadPlace(db: Db, repo: string, items: string[]): Promise<ThreadPlace | null> {
  const spec = await threadOf(db, repo, items);
  const here = spec && partOf(spec, items);

  if (!spec || !here) return null;

  const conversations = await conversationsOf(db, spec);

  return { spec, here, conversations: conversations.map((c) => (isClosed(c.part) && c.part !== here ? { ...c, closedN: c.last } : c)) };
}

// The ones with something listed on this page: the rest are folded whole, and nothing in them is news here.
export const listedIn = ({ here, conversations }: ThreadPlace) => conversations.filter((c) => !isClosed(c.part) || c.part === here);

const keyOf = (part: SpecPart) => (part.position === null ? 'spec' : String(part.position));

// `<conversation>:<n>`: a message's number is only its conversation's.
export const messageId = (conversation: string, n: number) => `${conversation}:${n}`;

const ID = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):([1-9]\d{0,8})$/i;

export function readMessageId(id: string | undefined): { conversation: string; n: number } | undefined {
  const match = id === undefined ? null : ID.exec(id);

  return match ? { conversation: match[1]!, n: Number(match[2]) } : undefined;
}

// The spec's own conversation is also what was said while it was written.
const specSession = (db: Db, repo: string, spec: SpecThread) => {
  const issue = specIssueOf(spec.item, repo);

  return issue === null ? Promise.resolve(null) : lastSessionOf(db, repo, issue);
};

const ALL = 100_000;

async function saidInFolded(db: Db, repo: string, place: ThreadPlace, part: SpecPart, login: string): Promise<Talk> {
  const own = place.conversations.filter((c) => c.part === part);
  const talks = await Promise.all(
    own.map(async (c): Promise<Talk> => {
      const [{ messages }, cards, marked] = await Promise.all([
        listMessages(db, c.id, login, { before: (c.closedN ?? 0) + 1, limit: ALL }),
        listCards(db, c.id),
        marksOfConversation(db, c.id),
      ]);

      return {
        messages: withMarks(
          messages.filter((m) => !isCommand(m)).map((m) => inThread(shown(c.id, m), c.id, keyOf(part))),
          marked,
        ),
        actions: cards.filter((a) => (a.messageN ?? 0) <= (c.closedN ?? 0)).map((a) => ({ ...chatActionView(a, login), conversation: c.id, on: a.item })),
        more: false,
      };
    }),
  );
  const talk = { messages: talks.flatMap((t) => t.messages), actions: talks.flatMap((t) => t.actions), more: false };

  return part.position === null ? joined(db, talk, await specSession(db, repo, place.spec), ALL) : talk;
}

const inThread = (m: ChatMessageView, conversation: string, part: string): ChatMessageView => ({
  ...m,
  id: messageId(conversation, m.n),
  conversation,
  part,
});

// A closed part unfolded: its summary, and everything that was said in it.
export async function readPart(db: Db, repo: string, place: ThreadPlace, key: string, login: string): Promise<ChatPartRead | null> {
  const part = place.spec.parts.find((p) => keyOf(p) === key && isClosed(p));
  if (!part) return null;

  const { messages, actions } = await saidInFolded(db, repo, place, part, login);
  const summary = place.conversations.filter((c) => c.part === part).flatMap((c) => c.summary || []);

  return { summary: summary.join('\n\n') || null, messages, actions };
}

// What isn't folded on this page, of every part, by when.
export async function threadTalk(db: Db, place: ThreadPlace, login: string, before?: { conversation: string; n: number }): Promise<Talk> {
  const { conversations } = place;
  const { messages, more } = await listTogether(db, conversations, login, { ...(before ? { before } : {}) });
  const partsBy = new Map(conversations.map((c) => [c.id, c]));
  const [cards, marked] = await Promise.all([
    Promise.all(listedIn(place).map(async (c) => ({ c, cards: await listCards(db, c.id) }))),
    Promise.all(conversations.map(async (c) => [c.id, await marksOfConversation(db, c.id)] as const)),
  ]);
  const marksBy = new Map(marked);

  const listed = messages
    .filter(({ message }) => !isCommand(message))
    .map(({ conversation, message }) => inThread(shown(conversation, message), conversation, keyOf(partsBy.get(conversation)!.part)));
  const withTheirs = new Map(
    conversations.flatMap((c) =>
      withMarks(
        listed.filter((m) => m.conversation === c.id),
        marksBy.get(c.id)!,
      ).map((m) => [m.id, m] as const),
    ),
  );

  return {
    messages: listed.map((m) => withTheirs.get(m.id) ?? m),
    actions: cards.flatMap(({ c, cards: own }) => cardsShown(own, c, messages, { more, earlier: before !== undefined }, login)),
    more,
  };
}

// The cards of the messages read: one whose message is further up comes with
// it, and one with none, with the last ones.
function cardsShown(
  cards: Awaited<ReturnType<typeof listCards>>,
  c: PartConversation,
  messages: Array<{ conversation: string; message: { n: number } }>,
  page: { more: boolean; earlier: boolean },
  login: string,
): ChatActionView[] {
  const read = messages.filter((m) => m.conversation === c.id).map((m) => m.message.n);
  const [first, last] = [read[0], read.at(-1)];

  return cards
    .filter((card) => {
      if (card.messageN === null) return !page.earlier;
      if (card.messageN <= (c.closedN ?? 0)) return false;
      if (page.earlier && (last === undefined || card.messageN > last)) return false;

      return !page.more || (first !== undefined && card.messageN >= first);
    })
    .map((card) => ({ ...chatActionView(card, login), conversation: c.id, on: card.item }));
}

// The chat's frame: whose it is, its closed parts, and where the person writes from.
export async function threadView(db: Db, repo: string, place: ThreadPlace, login: string): Promise<ChatThreadView> {
  const { spec, here, conversations } = place;
  const [counts, session] = await Promise.all([foldedCounts(db, conversations, login), specSession(db, repo, spec)]);
  const inSpec = session ? (await joined(db, { messages: [], actions: [], more: false }, session, ALL)).messages.length : 0;

  const partView = (part: SpecPart): ChatPartView => {
    const own = conversations.filter((c) => c.part === part);

    return {
      key: keyOf(part),
      name: partName(part),
      title: part.title,
      says: partSays(part),
      state: part.state,
      open: part.open,
      closed: isClosed(part),
      page: part.page,
      items: part.items,
      messages: own.reduce((sum, c) => sum + (counts.get(c.id) ?? 0), part.position === null ? inSpec : 0),
    };
  };
  const current = currentPart(spec);

  return {
    item: spec.item,
    title: spec.title,
    total: spec.total,
    here: keyOf(here),
    current: current ? keyOf(current) : null,
    parts: spec.parts.map(partView),
    conversations: conversations.map((c) => c.id),
  };
}
