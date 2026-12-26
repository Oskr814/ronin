import { sql, type SqlBool } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { CHAT_EVENT } from './constants.js';
import { hasUnread } from './unread.js';
import type { Conversation, ConversationKind, HistoryEntry, ItemPlace } from './types.js';

// The conversations (store.ts): which one an item opens, and a person's own in a workspace.

type ConversationRow = {
  id: string;
  kind: string;
  repo: string | null;
  workspace_id: string | null;
  owner: string | null;
  title: string | null;
  created_at: Date;
  active_at: Date;
};

const toConversation = (row: ConversationRow, items: string[]): Conversation => ({
  id: row.id,
  kind: row.kind as ConversationKind,
  repo: row.repo,
  workspaceId: row.workspace_id,
  owner: row.owner,
  title: row.title,
  items,
  createdAt: row.created_at.toISOString(),
  activeAt: row.active_at.toISOString(),
});

// Who hears about it: a person's own, only them; an item's, who sees its repo.
export function audienceOf(conversation: Conversation): { to: string } | { repo: string } {
  return conversation.owner !== null ? { to: conversation.owner } : { repo: conversation.repo! };
}

// Inside a transaction it says nothing: whoever opened it does, once it's written.
export function changed(db: Db, conversation: Conversation): void {
  if (db.isTransaction) return;

  publishQuietly(db, { type: CHAT_EVENT, conversation: conversation.id, items: conversation.items, ...audienceOf(conversation) });
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function getConversation(db: Db, id: string): Promise<Conversation | null> {
  // Postgres refuses to compare anything else with a uuid.
  if (!UUID.test(id)) return null;

  const row = await db.selectFrom('conversations').selectAll().where('id', '=', id).executeTakeFirst();
  if (!row) return null;
  const items = await db.selectFrom('conversation_items').select('item').where('conversation_id', '=', id).orderBy('created_at').orderBy('item').execute();

  return toConversation(
    row,
    items.map((i) => i.item),
  );
}

async function conversationUnder(db: Db, items: string[], opts: { withoutIssue?: boolean } = {}): Promise<string | null> {
  if (!items.length) return null;
  let query = db.selectFrom('conversation_items as i').select(['i.item', 'i.conversation_id']).where('i.item', 'in', items);
  if (opts.withoutIssue)
    query = query.where((eb) =>
      eb.not(
        eb.exists(
          eb.selectFrom('conversation_items as o').select('o.item').whereRef('o.conversation_id', '=', 'i.conversation_id').where('o.kind', '=', 'issue'),
        ),
      ),
    );
  const rows = await query.execute();
  const first = items.find((item) => rows.some((r) => r.item === item));

  return rows.find((r) => r.item === first)?.conversation_id ?? null;
}

// A request talked over before it had an issue: that one opens the same
// conversation, unless it has its own already.
async function shareWithIssue(db: Db, conversation: string, issue: string | undefined): Promise<void> {
  if (issue === undefined) return;

  await db
    .insertInto('conversation_items')
    .values({ item: issue, conversation_id: conversation, kind: 'issue' })
    .onConflict((oc) => oc.column('item').doNothing())
    .execute();
}

// The conversation the item opens: its own; a PR's, its issue's; an issue's,
// the one its PR already had before it was linked, unless that one is
// another issue's. Found by the other half, it's the item's from then on:
// a PR closed long ago, which no longer says its issue, still opens it.
export async function findConversation(db: Db, place: ItemPlace): Promise<Conversation | null> {
  const own = await conversationUnder(db, [place.item]);
  if (own) {
    if (place.kind === 'request') await shareWithIssue(db, own, place.related[0]);

    return getConversation(db, own);
  }

  const shared = await conversationUnder(db, place.related, { withoutIssue: place.kind === 'issue' });
  if (!shared) return null;

  await db
    .insertInto('conversation_items')
    .values({ item: place.item, conversation_id: shared, kind: place.kind })
    .onConflict((oc) => oc.column('item').doNothing())
    .execute();
  // Someone may have opened it meanwhile under another: the one written is it.
  const now = await conversationUnder(db, [place.item]);

  return now ? getConversation(db, now) : null;
}

// The item's conversation, made the first time someone writes in it. A PR's
// is its issue's too, and so is a request's, so both open the same one.
export async function openConversation(db: Db, repo: string, place: ItemPlace): Promise<Conversation> {
  for (let attempt = 0; ; attempt++) {
    const found = await findConversation(db, place);
    if (found) return found;

    try {
      const id = await db.transaction().execute(async (trx) => {
        const row = await trx.insertInto('conversations').values({ kind: 'item', repo }).returning('id').executeTakeFirstOrThrow();
        const issue = place.kind !== 'issue' ? place.related[0] : undefined;
        const items = [
          { item: place.item, conversation_id: row.id, kind: place.kind },
          ...(issue !== undefined ? [{ item: issue, conversation_id: row.id, kind: 'issue' }] : []),
        ];
        // In the same order from both halves: two at once wait for each other, never in a circle.
        items.sort((a, b) => (a.item < b.item ? -1 : 1));
        await trx.insertInto('conversation_items').values(items).execute();

        return row.id;
      });

      return (await getConversation(db, id))!;
    } catch (error) {
      // Two people writing the first message at once: the second goes to the first's.
      if (attempt >= 2 || (error as { code?: string }).code !== '23505') throw error;
    }
  }
}

const MAX_TITLE = 80;

// What the history calls it: the first line of its first message.
export function titleOf(text: string): string | null {
  const line = text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim();
  if (!line) return null;

  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1).trimEnd()}…` : line;
}

// A person's new conversation in a workspace, on the code of `repo`.
export async function startConversation(db: Db, c: { workspaceId: string; owner: string; repo: string | null; text: string }): Promise<Conversation> {
  const row = await db
    .insertInto('conversations')
    .values({ kind: 'workspace', workspace_id: c.workspaceId, owner: c.owner, repo: c.repo, title: titleOf(c.text) })
    .returningAll()
    .executeTakeFirstOrThrow();

  return toConversation(row, []);
}

// One made before its first message (a model chosen first) takes its title from it.
export async function nameConversation(db: Db, id: string, text: string): Promise<void> {
  const title = titleOf(text);
  if (title === null) return;

  await db.updateTable('conversations').set({ title }).where('id', '=', id).where('title', 'is', null).execute();
}

// One whose first message couldn't be written: the history never shows an empty one.
export async function dropConversation(db: Db, id: string): Promise<void> {
  await db.deleteFrom('conversations').where('id', '=', id).execute();
}

const HISTORY = 30;

// An answer on its way in conversation `c`, or a message waiting for one.
const beingAnswered = sql<boolean>`exists (
  select 1 from conversation_messages m
  where m.conversation_id = c.id
    and ((m.kind = 'ronin' and m.status = 'working') or (m.kind = 'person' and m.status in ('queued', 'taken', 'told')))
)`;

// A person's own conversations in a workspace, the last used first. `before`:
// the last one already shown.
export async function listHistory(
  db: Db,
  workspaceId: string,
  owner: string,
  opts: { before?: string; limit?: number } = {},
): Promise<{ conversations: HistoryEntry[]; more: boolean }> {
  const limit = opts.limit ?? HISTORY;
  const before = opts.before !== undefined && UUID.test(opts.before) ? opts.before : null;
  const rows = await db
    .selectFrom('conversations as c')
    .leftJoin('conversation_sessions as s', (join) => join.onRef('s.conversation_id', '=', 'c.id').on('s.login', '=', owner))
    .select(['c.id', 'c.title', 'c.active_at'])
    .select(hasUnread(owner).as('unread'))
    .select(beingAnswered.as('busy'))
    .where('c.kind', '=', 'workspace')
    .where('c.workspace_id', '=', workspaceId)
    .where('c.owner', '=', owner)
    .$if(before !== null, (q) =>
      q.where(sql<SqlBool>`(c.active_at, c.id) < (select b.active_at, b.id from conversations b where b.id = ${before} and b.owner = ${owner})`),
    )
    .orderBy('c.active_at', 'desc')
    .orderBy('c.id', 'desc')
    .limit(limit + 1)
    .execute();

  return {
    conversations: rows.slice(0, limit).map((r) => ({ id: r.id, title: r.title, activeAt: r.active_at.toISOString(), unread: r.unread, busy: r.busy })),
    more: rows.length > limit,
  };
}
