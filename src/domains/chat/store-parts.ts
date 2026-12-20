import { sql, type SqlBool } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { changed } from './store-conversations.js';
import { toMessage, type MessageRow } from './store-messages.js';
import { isClosed, type SpecPart, type SpecThread } from './parts.js';
import { hasUnread } from './unread.js';
import type { ChatMessage, Conversation } from './types.js';

// The conversations of a spec and its parts, read as one chat (#1209). A
// closed part's goes up to the message it had when it closed, folded; what
// was written there later is only listed on its own page (thread.ts).

export interface PartConversation {
  id: string;
  part: SpecPart;
  // Its last message when it closed; null while it goes on.
  closedN: number | null;
  // Its last message, with what was written there after it closed.
  last: number;
  // What came of it; null while there's none, '' when it couldn't be made.
  summary: string | null;
}

// Two of one part, if it was written from its issue and its change before they were linked.
export async function conversationsOf(db: Db, thread: SpecThread): Promise<PartConversation[]> {
  const items = thread.parts.flatMap((p) => p.items);
  if (!items.length) return [];

  const rows = await db
    .selectFrom('conversation_items as i')
    .innerJoin('conversations as c', 'c.id', 'i.conversation_id')
    .select(['i.item', 'c.id', 'c.closed_n', 'c.summary'])
    .select((eb) =>
      eb
        .selectFrom('conversation_messages as m')
        .select((m) => m.fn.max('m.n').as('n'))
        .whereRef('m.conversation_id', '=', 'c.id')
        .as('last'),
    )
    .where('i.item', 'in', items)
    .orderBy('c.created_at')
    .execute();

  return thread.parts.flatMap((part) => {
    const own = rows.filter((r, at) => part.items.includes(r.item) && rows.findIndex((o) => o.id === r.id && part.items.includes(o.item)) === at);

    // Closed, but nobody noted it yet: all it has is from before.
    return own.map((r) => ({ id: r.id, part, closedN: isClosed(part) ? (r.closed_n ?? r.last ?? 0) : null, last: r.last ?? 0, summary: r.summary }));
  });
}

// What was said up to now is the part's; from here on, the chat's. Once.
export async function closeConversation(db: Db, conversation: Conversation): Promise<boolean> {
  const row = await db
    .updateTable('conversations')
    .set({
      closed_at: sql`now()`,
      closed_n: sql<number>`(select coalesce(max(n), 0) from conversation_messages where conversation_id = ${conversation.id})`,
    })
    .where('id', '=', conversation.id)
    .where('closed_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  if (row) changed(db, conversation);

  return row !== undefined;
}

export async function saveSummary(db: Db, conversation: Conversation, summary: string): Promise<void> {
  await db.updateTable('conversations').set({ summary }).where('id', '=', conversation.id).execute();
  changed(db, conversation);
}

const PAGE = 50;

// From where each conversation is in the chat's own list.
const spanOf = (c: Pick<PartConversation, 'id' | 'closedN'>) => sql<SqlBool>`(m.conversation_id = ${c.id}::uuid and m.n > ${c.closedN ?? 0})`;

// The chat's last messages `login` sees, oldest first, each with its
// conversation. By when, keeping each conversation's own order: an answer
// moved after what it read goes after it, though it started before.
// `before`: the first one already shown.
export async function listTogether(
  db: Db,
  conversations: Array<Pick<PartConversation, 'id' | 'closedN'>>,
  login: string,
  opts: { before?: { conversation: string; n: number }; limit?: number } = {},
): Promise<{ messages: Array<{ conversation: string; message: ChatMessage }>; more: boolean }> {
  if (!conversations.length) return { messages: [], more: false };

  const limit = opts.limit ?? PAGE;
  const { before } = opts;
  const { rows } = await sql<MessageRow & { conversation_id: string }>`
    with placed as (
      select m.*, max(m.created_at) over (partition by m.conversation_id order by m.n) as placed_at
      from conversation_messages m
      where ${sql.join(conversations.map(spanOf), sql` or `)}
    )
    select * from placed
    where (visible_to is null or visible_to = ${login})
      ${
        before
          ? sql`and (placed_at, conversation_id, n) < (select p.placed_at, p.conversation_id, p.n from placed p where p.conversation_id = ${before.conversation}::uuid and p.n = ${before.n})`
          : sql``
      }
    order by placed_at desc, conversation_id desc, n desc
    limit ${limit + 1}`.execute(db);

  return {
    messages: rows
      .slice(0, limit)
      .map((r) => ({ conversation: r.conversation_id, message: toMessage(r) }))
      .reverse(),
    more: rows.length > limit,
  };
}

// How many messages each closed part folds, as `login` sees them.
export async function foldedCounts(db: Db, conversations: PartConversation[], login: string): Promise<Map<string, number>> {
  const closed = conversations.filter((c) => c.closedN);
  if (!closed.length) return new Map();

  const { rows } = await sql<{ conversation_id: string; count: number }>`
    select m.conversation_id, count(*)::integer as count from conversation_messages m
    where (${sql.join(
      closed.map((c) => sql`(m.conversation_id = ${c.id}::uuid and m.n <= ${c.closedN})`),
      sql` or `,
    )})
      and m.kind in ('person', 'ronin') and (m.text <> '' or m.attachments <> '[]'::jsonb) and (m.visible_to is null or m.visible_to = ${login})
    group by m.conversation_id`.execute(db);

  return new Map(rows.map((r) => [r.conversation_id, r.count]));
}

// Whether any has something `login` didn't read, beyond what's folded.
export async function unreadAmong(db: Db, conversations: Array<Pick<PartConversation, 'id' | 'closedN'>>, login: string): Promise<boolean> {
  if (!conversations.length) return false;

  const rows = await db
    .selectFrom('conversations as c')
    .leftJoin('conversation_sessions as s', (join) => join.onRef('s.conversation_id', '=', 'c.id').on('s.login', '=', login))
    .select('c.id')
    .where(
      'c.id',
      'in',
      conversations.map((c) => c.id),
    )
    .where(hasUnread(login, sql`greatest(coalesce(s.read_n, 0), coalesce(c.closed_n, 0))`))
    .execute();

  return rows.length > 0;
}

// What the person chose last in any of them: a new one starts with it.
export async function lastChoice(
  db: Db,
  conversations: string[],
  login: string,
): Promise<{ mode: 'ask' | 'change' | null; model: string | null; effort: string | null } | null> {
  if (!conversations.length) return null;

  const row = await db
    .selectFrom('conversation_sessions')
    .select(['mode', 'model', 'effort'])
    .where('login', '=', login)
    .where('conversation_id', 'in', conversations)
    .where((eb) => eb.or([eb('mode', 'is not', null), eb('model', 'is not', null), eb('effort', 'is not', null)]))
    .orderBy('active_at', 'desc')
    .executeTakeFirst();

  return row ? { mode: row.mode as 'ask' | 'change' | null, model: row.model, effort: row.effort } : null;
}
