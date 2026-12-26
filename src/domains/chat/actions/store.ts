import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';

// What ronin asks for from the chat (#1081), kept in `chat_actions`. Each
// step is a conditional update (`… where id = ? and status in (…)`), so two
// clicks, two tabs or two people never run one twice:
//
//   asking ─┬─> refused                                not in the page's list
//           ├─> running ─> done | failed               at once
//           ├─> failed                                 the API didn't take it in time
//           ├─> held ─┬─> asking                       an answer that waits for the changes
//           │         └─> cancelled                    to be sent, with the commit (#1080)
//           └─> pending ─┬─> running ─> done | failed  confirmed
//                        ├─> cancelled                 Cancelar
//                        ├─> replaced                  another one took its place
//                        ├─> stale                     the commit moved, or it isn't offered
//                        └─> done                      done with the page's button

export const CHAT_ACTION_EVENT = 'chat-action';

export type ChatActionStatus = 'asking' | 'refused' | 'running' | 'pending' | 'held' | 'done' | 'failed' | 'cancelled' | 'replaced' | 'stale';

// What a card shows, in the words of the item's integration.
export interface ChatActionCard {
  title: string;
  // The page's own label.
  button: string;
  // A second button, and what it changes in what's asked (#1467): spec instead of direct.
  other?: { label: string; input: Record<string, unknown> };
  // What it publishes on the person's behalf, whole.
  text?: { label: string; value: string };
  notes: string[];
  // Shown also once it's done, unlike the notes: a mention that reaches nobody (#1198).
  warnings?: string[];
  // The item it's done on, when it isn't the conversation's: its title, linking to its page.
  item?: { id: string; title: string };
  // What it asks the person for, by name (#1162): what they write there goes to the preview, never here.
  fields?: string[];
}

export interface ChatAction {
  id: string;
  createdAt: string;
  updatedAt: string;
  conversationId: string;
  messageN: number | null;
  repo: string;
  item: string;
  name: string;
  action: string;
  input: Record<string, unknown>;
  askedBy: string;
  headSha: string | null;
  card: ChatActionCard | null;
  status: ChatActionStatus;
  decidedBy: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  // Asked from a spec's conversation (#1086): its session, and ronin's answer that asked.
  spec: ChatActionSpec | null;
}

export interface ChatActionSpec {
  session: string;
  n: number;
}

export interface NewChatAction {
  conversationId: string;
  messageN: number | null;
  repo: string;
  item: string;
  name: string;
  action: string;
  input: Record<string, unknown>;
  askedBy: string;
  spec?: ChatActionSpec | null;
}

export interface ChatActionPatch {
  // What it's asked with: a held answer goes with the commit sent.
  input?: Record<string, unknown>;
  // The item it acts on, and its repo: an issue the workspace's chat delegates.
  item?: string;
  repo?: string;
  card?: ChatActionCard;
  headSha?: string | null;
  decidedBy?: string;
  result?: Record<string, unknown>;
  error?: string | null;
}

type Row = {
  id: string;
  created_at: Date;
  updated_at: Date;
  conversation_id: string;
  message_n: number | null;
  repo: string;
  item: string;
  name: string;
  action: string;
  input: unknown;
  asked_by: string;
  head_sha: string | null;
  card: unknown;
  status: string;
  decided_by: string | null;
  result: unknown;
  error: string | null;
  spec_session_id: string | null;
  spec_message_n: number | null;
};

const toAction = (row: Row): ChatAction => ({
  id: row.id,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  conversationId: row.conversation_id,
  messageN: row.message_n,
  repo: row.repo,
  item: row.item,
  name: row.name,
  action: row.action,
  input: (row.input ?? {}) as Record<string, unknown>,
  askedBy: row.asked_by,
  headSha: row.head_sha,
  card: row.card as ChatActionCard | null,
  status: row.status as ChatActionStatus,
  decidedBy: row.decided_by,
  result: row.result as Record<string, unknown> | null,
  error: row.error,
  spec: row.spec_session_id !== null && row.spec_message_n !== null ? { session: row.spec_session_id, n: row.spec_message_n } : null,
});

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Who hears it changed: who sees the repo, or the owner of a conversation of their own.
async function announce(db: Db, action: ChatAction): Promise<void> {
  const [owner, items] = await Promise.all([
    db.selectFrom('conversations').select('owner').where('id', '=', action.conversationId).executeTakeFirst(),
    db.selectFrom('conversation_items').select('item').where('conversation_id', '=', action.conversationId).execute(),
  ]);
  const number = Number(/#(\d+)$/.exec(action.item)?.[1]);
  publishQuietly(db, {
    type: CHAT_ACTION_EVENT,
    ...(owner?.owner ? { to: owner.owner } : { repo: action.repo }),
    ...(Number.isInteger(number) ? { number } : {}),
    conversation: action.conversationId,
    // Its items too: a page that read the conversation before it was opened
    // (a spec's first card, #1086) knows it by its item, not by its id.
    items: items.map((i) => i.item),
    id: action.id,
    status: action.status,
  });
}

function announced(db: Db, action: ChatAction): ChatAction {
  void announce(db, action).catch((error) => log.error(`chat: no se pudo avisar la acción ${action.id}`, error));

  return action;
}

// What the session leaves: `asking`, for the API to take.
export async function askChatAction(db: Db, asked: NewChatAction): Promise<ChatAction> {
  const row = await db
    .insertInto('chat_actions')
    .values({
      conversation_id: asked.conversationId,
      message_n: asked.messageN,
      repo: asked.repo,
      item: asked.item,
      name: asked.name,
      action: asked.action,
      input: JSON.stringify(asked.input),
      asked_by: asked.askedBy,
      spec_session_id: asked.spec?.session ?? null,
      spec_message_n: asked.spec?.n ?? null,
      status: 'asking',
    })
    .returningAll()
    .executeTakeFirstOrThrow();

  return announced(db, toAction(row));
}

export async function getChatAction(db: Db, id: string): Promise<ChatAction | null> {
  if (!UUID.test(id)) return null;
  const row = await db.selectFrom('chat_actions').selectAll().where('id', '=', id).executeTakeFirst();

  return row ? toAction(row) : null;
}

const setOf = (to: ChatActionStatus, patch: ChatActionPatch) => ({
  status: to,
  updated_at: sql<string>`now()`,
  ...(patch.input !== undefined ? { input: JSON.stringify(patch.input) } : {}),
  ...(patch.item !== undefined ? { item: patch.item } : {}),
  ...(patch.repo !== undefined ? { repo: patch.repo } : {}),
  ...(patch.card !== undefined ? { card: JSON.stringify(patch.card) } : {}),
  ...(patch.headSha !== undefined ? { head_sha: patch.headSha } : {}),
  ...(patch.decidedBy !== undefined ? { decided_by: patch.decidedBy } : {}),
  ...(patch.result !== undefined ? { result: JSON.stringify(patch.result) } : {}),
  ...(patch.error !== undefined ? { error: patch.error } : {}),
});

// One step, only from where it's expected to be: null when it isn't there any more.
export async function moveChatAction(
  db: Db,
  id: string,
  from: ChatActionStatus[],
  to: ChatActionStatus,
  patch: ChatActionPatch = {},
): Promise<ChatAction | null> {
  const row = await db.updateTable('chat_actions').set(setOf(to, patch)).where('id', '=', id).where('status', 'in', from).returningAll().executeTakeFirst();

  return row ? announced(db, toAction(row)) : null;
}

// Left as a card: the one of the same action on the same page that waited
// goes `replaced`. Two at once: the unique index stops the second, which
// tries again and replaces the first.
export async function leaveCard(db: Db, id: string, card: ChatActionCard, headSha: string | null): Promise<ChatAction | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { left, replaced } = await db.transaction().execute(async (tx) => {
        const asked = await tx.selectFrom('chat_actions').selectAll().where('id', '=', id).where('status', '=', 'asking').forUpdate().executeTakeFirst();
        if (!asked) return { left: null, replaced: [] };
        const before = await tx
          .updateTable('chat_actions')
          .set(setOf('replaced', {}))
          .where('conversation_id', '=', asked.conversation_id)
          .where('action', '=', asked.action)
          .where('item', '=', asked.item)
          .where('status', '=', 'pending')
          .returningAll()
          .execute();
        const row = await tx.updateTable('chat_actions').set(setOf('pending', { card, headSha })).where('id', '=', id).returningAll().executeTakeFirstOrThrow();

        return { left: row, replaced: before };
      });
      for (const row of replaced) announced(db, toAction(row));

      return left ? announced(db, toAction(left)) : null;
    } catch (error) {
      if ((error as { code?: string }).code !== '23505' || attempt >= 3) throw error;
    }
  }
}

// Done with the page's button (#1081, 3.6): its cards waiting on those
// items are done too, by whoever did it.
export async function settleCards(db: Db, repo: string, items: string[], action: string, by: string): Promise<ChatAction[]> {
  if (!items.length) return [];
  const rows = await db
    .updateTable('chat_actions')
    .set(setOf('done', { decidedBy: by, result: { from: 'page' } }))
    .where('repo', '=', repo)
    .where('item', 'in', items)
    .where('action', '=', action)
    .where('status', '=', 'pending')
    .returningAll()
    .execute();

  return rows.map((row) => announced(db, toAction(row)));
}

// The cards of a conversation, in the order they were asked: what the page
// draws among the messages. What's at once has no card.
export async function listCards(db: Db, conversationId: string): Promise<ChatAction[]> {
  const rows = await db
    .selectFrom('chat_actions')
    .selectAll()
    .where('conversation_id', '=', conversationId)
    .where('card', 'is not', null)
    .where('status', '!=', 'asking')
    .orderBy('created_at')
    .execute();

  return rows.map(toAction);
}

// The answers waiting for changes to be sent (#1080): of a repo, or all.
export async function heldActions(db: Db, repo?: string): Promise<ChatAction[]> {
  let query = db.selectFrom('chat_actions').selectAll().where('status', '=', 'held');
  if (repo) query = query.where('repo', '=', repo);

  return (await query.orderBy('created_at').execute()).map(toAction);
}

// What the API takes when it starts, or after it missed a notice: what
// waits for it from the last `withinMs`.
export async function askingSince(db: Db, withinMs: number): Promise<ChatAction[]> {
  const rows = await db
    .selectFrom('chat_actions')
    .selectAll()
    .where('status', '=', 'asking')
    .where('created_at', '>', sql<Date>`now() - make_interval(secs => ${withinMs / 1000})`)
    .orderBy('created_at')
    .execute();

  return rows.map(toAction);
}

// What an API that stopped left running: nobody knows if it got done, and
// it isn't tried again, since it could repeat a comment.
export async function failOrphans(db: Db, why: string): Promise<ChatAction[]> {
  const rows = await db
    .updateTable('chat_actions')
    .set(setOf('failed', { error: why }))
    .where('status', '=', 'running')
    .returningAll()
    .execute();

  return rows.map((row) => announced(db, toAction(row)));
}

// What the cards of a conversation came to since `since`: the session
// hears it on its next turn. A spec's (#1086), only the ones it asked for.
export async function decidedSince(db: Db, conversationId: string, since: string, opts: { spec?: string } = {}): Promise<ChatAction[]> {
  const rows = await db
    .selectFrom('chat_actions')
    .selectAll()
    .where('conversation_id', '=', conversationId)
    .$if(opts.spec !== undefined, (q) => q.where('spec_session_id', '=', opts.spec!))
    .where('card', 'is not', null)
    .where('status', 'in', ['done', 'failed', 'cancelled', 'stale', 'replaced'])
    .where('updated_at', '>', new Date(since))
    .orderBy('updated_at')
    .execute();

  return rows.map(toAction);
}
