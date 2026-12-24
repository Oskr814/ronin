import { sql, type SqlBool } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { Attachment } from '@platform/agents/conversation/attachments.js';
import type { Step } from '@platform/agents/conversation/step-log.js';
import { CHAT_COMMANDS } from './constants.js';
import { changed } from './store-conversations.js';
import type { ChatCard, ChatMessage, ChatMode, ChatOffer, ChatRef, ChatStatus, Conversation, MessagePatch, NewMessage } from './types.js';

// A conversation's messages (store.ts): people's, queued for their own
// session of ronin, its answers, and the conversation's own lines.

export type MessageRow = {
  n: number;
  kind: string;
  author: string | null;
  session_login: string | null;
  reply_to: number | null;
  text: string;
  status: string;
  mode: string | null;
  skill: string | null;
  steps: unknown;
  attachments: unknown;
  refs: unknown;
  page_url: string | null;
  card: unknown;
  event: unknown;
  visible_to: string | null;
  created_at: Date;
  ended_at: Date | null;
  offered?: unknown;
  held_until: Date | null;
};

export const toMessage = (row: MessageRow): ChatMessage => ({
  n: row.n,
  kind: row.kind as ChatMessage['kind'],
  author: row.author,
  sessionLogin: row.session_login,
  replyTo: row.reply_to,
  text: row.text,
  status: row.status as ChatStatus,
  mode: row.mode as ChatMode | null,
  skill: row.skill,
  steps: row.steps as Step[],
  attachments: row.attachments as Attachment[],
  refs: row.refs as ChatRef[],
  pageUrl: row.page_url,
  card: row.card as ChatCard | null,
  event: row.event as ChatMessage['event'],
  visibleTo: row.visible_to,
  createdAt: row.created_at.toISOString(),
  endedAt: row.ended_at?.toISOString() ?? null,
  offered: (row.offered ?? null) as ChatOffer[] | null,
  held: row.status === 'queued' && row.held_until !== null && row.held_until.getTime() > Date.now(),
});

const ENDED: ChatStatus[] = ['done', 'failed', 'notice'];
// A person's that ronin hasn't answered yet.
const UNANSWERED: ChatStatus[] = ['queued', 'taken', 'told'];
// What whoever wrote it can no longer take back (store-held.ts).
const READABLE = sql<SqlBool>`(held_until is null or held_until <= now())`;

// A message at the end of the conversation, and its number. One the page
// already sent (its `clientId`) isn't written again: it's the same number.
export async function addMessage(db: Db, conversation: Conversation, m: NewMessage): Promise<{ n: number; repeated: boolean }> {
  const insert = () =>
    db
      .insertInto('conversation_messages')
      .values({
        conversation_id: conversation.id,
        n: sql<number>`(select coalesce(max(n), 0) + 1 from conversation_messages where conversation_id = ${conversation.id})`,
        client_id: m.clientId ?? null,
        kind: m.kind,
        author: m.author ?? null,
        // A person's message is for their own session.
        session_login: m.sessionLogin ?? m.author ?? null,
        reply_to: m.replyTo ?? null,
        text: m.text,
        status: m.status,
        mode: m.mode ?? null,
        skill: m.skill ?? null,
        attachments: JSON.stringify(m.attachments ?? []),
        refs: JSON.stringify(m.refs ?? []),
        page_url: m.pageUrl ?? null,
        card: m.card ? JSON.stringify(m.card) : null,
        event: m.event ? JSON.stringify(m.event) : null,
        visible_to: m.visibleTo ?? null,
        offered: m.offered ? JSON.stringify(m.offered) : null,
        ended_at: ENDED.includes(m.status) ? new Date().toISOString() : null,
        ...(m.holdMs ? { held_until: sql<string>`now() + ${m.holdMs}::integer * interval '1 millisecond'` } : {}),
      })
      .returning('n')
      .executeTakeFirstOrThrow();

  // Several people and their sessions may take the same number at once: the ones after the first go again.
  let n: number | undefined;
  for (let attempt = 0; n === undefined; attempt++) {
    try {
      n = (await insert()).n;
    } catch (error) {
      // In a transaction nothing else runs after an error: whoever opened it tries all of it again.
      if ((error as { code?: string }).code !== '23505' || db.isTransaction) throw error;
      const sent = m.clientId ? await sentAs(db, conversation.id, m.clientId) : null;
      if (sent !== null) return { n: sent, repeated: true };
      if (attempt >= 9) throw error;
    }
  }

  await db
    .updateTable('conversations')
    .set({ active_at: sql`now()` })
    .where('id', '=', conversation.id)
    .execute();
  changed(db, conversation);

  return { n, repeated: false };
}

async function sentAs(db: Db, conversationId: string, clientId: string): Promise<number | null> {
  const row = await db
    .selectFrom('conversation_messages')
    .select('n')
    .where('conversation_id', '=', conversationId)
    .where('client_id', '=', clientId)
    .executeTakeFirst();

  return row?.n ?? null;
}

export async function updateMessage(db: Db, conversation: Conversation, n: number, patch: MessagePatch): Promise<void> {
  const set: Record<string, unknown> = {};
  if (patch.text !== undefined) set.text = patch.text;
  if (patch.status) set.status = patch.status;
  if (patch.status && ENDED.includes(patch.status)) set.ended_at = sql`now()`;
  if (patch.steps) set.steps = JSON.stringify(patch.steps);
  if (patch.card !== undefined) set.card = patch.card ? JSON.stringify(patch.card) : null;
  if (patch.event !== undefined) set.event = patch.event ? JSON.stringify(patch.event) : null;
  if (!Object.keys(set).length) return;

  await db.updateTable('conversation_messages').set(set).where('conversation_id', '=', conversation.id).where('n', '=', n).execute();
  changed(db, conversation);
}

// ronin's answer `n` goes to the end of the conversation, after the
// messages it read while it answered, and answers the last of them
// (`replyTo`): its new number. A change made from it (pr_changes) goes with
// it, in the same statement, which is when its key is checked.
export async function moveToEnd(db: Db, conversation: Conversation, n: number, replyTo: number): Promise<number> {
  const id = conversation.id;
  const move = () =>
    sql<{ n: number }>`
      with moved as (
        update conversation_messages
        set n = (select max(n) + 1 from conversation_messages where conversation_id = ${id}), reply_to = ${replyTo}
        where conversation_id = ${id} and n = ${n}
        returning n
      ), linked as (
        update pr_changes set message_n = (select n from moved)
        where conversation_id = ${id} and message_n = ${n} and exists (select 1 from moved)
      )
      select n from moved`.execute(db);

  // Like a new message, it may take the number someone else's takes at once: then it goes again.
  for (let attempt = 0; ; attempt++) {
    try {
      const moved = (await move()).rows[0]?.n ?? n;
      changed(db, conversation);

      return moved;
    } catch (error) {
      if ((error as { code?: string }).code !== '23505' || attempt >= 9) throw error;
    }
  }
}

const PAGE = 50;

// The last messages `login` sees, oldest first; `before` and `after`: the
// ones before that number, and after that one.
export async function listMessages(
  db: Db,
  conversationId: string,
  login: string,
  opts: { before?: number; after?: number; limit?: number } = {},
): Promise<{ messages: ChatMessage[]; more: boolean }> {
  const limit = opts.limit ?? PAGE;
  const { before, after } = opts;
  const rows = await db
    .selectFrom('conversation_messages')
    .selectAll()
    .where('conversation_id', '=', conversationId)
    .where((eb) => eb.or([eb('visible_to', 'is', null), eb('visible_to', '=', login)]))
    .$if(before !== undefined, (q) => q.where('n', '<', before!))
    .$if(after !== undefined, (q) => q.where('n', '>', after!))
    .orderBy('n', 'desc')
    .limit(limit + 1)
    .execute();

  return { messages: rows.slice(0, limit).map(toMessage).reverse(), more: rows.length > limit };
}

// One message, if `login` sees it.
export async function getMessage(db: Db, conversationId: string, login: string, n: number): Promise<ChatMessage | null> {
  return (await listMessages(db, conversationId, login, { after: n - 1, before: n + 1, limit: 1 })).messages[0] ?? null;
}

// The message `owner` already sent with that id in one of their own
// conversations of the workspace: sent again without knowing which, it
// doesn't start another.
export async function sentInWorkspace(db: Db, workspaceId: string, owner: string, clientId: string): Promise<{ conversation: string; n: number } | null> {
  const row = await db
    .selectFrom('conversation_messages as m')
    .innerJoin('conversations as c', 'c.id', 'm.conversation_id')
    .select(['c.id', 'm.n'])
    .where('c.workspace_id', '=', workspaceId)
    .where('c.owner', '=', owner)
    .where('m.client_id', '=', clientId)
    .executeTakeFirst();

  return row ? { conversation: row.id, n: row.n } : null;
}

// The messages of `login` for their session's next turn, taken, in order.
// `retake` (when a process starts): also what one that was cut left
// unanswered. `commands: false`: not what they ask of the session, which
// isn't for the agent (a turn under way takes the rest).
// `mode`: only the ones written in it, for the turn under way in that mode.
// One just sent stays: it can still be taken back. `held`: that one too, when nobody will read it.
export async function takeQueued(
  db: Db,
  conversationId: string,
  login: string,
  opts: { retake?: boolean; commands?: boolean; mode?: ChatMode; held?: boolean } = {},
): Promise<ChatMessage[]> {
  const rows = await db
    .updateTable('conversation_messages')
    .set({ status: 'taken' })
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'person')
    .where('session_login', '=', login)
    .where('status', 'in', opts.retake ? UNANSWERED : ['queued'])
    .$if(!opts.held, (q) => q.where(READABLE))
    .$if(opts.commands === false, (q) => q.where((eb) => eb.or([eb('skill', 'is', null), eb('skill', 'not in', [...CHAT_COMMANDS])])))
    .$if(opts.mode !== undefined, (q) => q.where(sql<string>`coalesce(mode, 'ask')`, '=', opts.mode!))
    .returningAll()
    .execute();

  return rows.map(toMessage).sort((a, b) => a.n - b.n);
}

// Back to the queue: a turn that couldn't run (the branch busy, no quota, the process going).
export async function requeue(db: Db, conversationId: string, numbers: number[]): Promise<void> {
  if (!numbers.length) return;

  await db
    .updateTable('conversation_messages')
    .set({ status: 'queued', held_until: null })
    .where('conversation_id', '=', conversationId)
    .where('n', 'in', numbers)
    .execute();
}

// The ones of `login` still in the queue, out of it: nobody answers them.
// `retake`: also what a process that was cut left unanswered. Whether there were any.
export async function dropQueued(db: Db, conversationId: string, login: string, opts: { retake?: boolean } = {}): Promise<boolean> {
  const rows = await db
    .updateTable('conversation_messages')
    .set({ status: 'done', ended_at: sql`now()` })
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'person')
    .where('session_login', '=', login)
    .where('status', 'in', opts.retake ? UNANSWERED : ['queued'])
    .returning('n')
    .execute();

  return rows.length > 0;
}

// The files of a conversation's messages are gone: they keep their names, not where they were.
export async function forgetFiles(db: Db, conversationId: string): Promise<void> {
  await db
    .updateTable('conversation_messages')
    .set({ attachments: sql`(select jsonb_agg(a || '{"path": ""}'::jsonb order by i) from jsonb_array_elements(attachments) with ordinality as f(a, i))` })
    .where('conversation_id', '=', conversationId)
    .where(sql<SqlBool>`jsonb_array_length(attachments) > 0`)
    .execute();
}

// The answers to `login` a process that was cut left halfway: they failed.
// What they said so far stays, with `why` after it.
export async function failWorking(db: Db, conversationId: string, login: string, why = ''): Promise<void> {
  await db
    .updateTable('conversation_messages')
    .set({ status: 'failed', ended_at: sql`now()`, text: sql<string>`concat_ws(E'\n\n', nullif(text, ''), nullif(${why}::text, ''))` })
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'ronin')
    .where('session_login', '=', login)
    .where('status', '=', 'working')
    .execute();
}

export async function hasQueued(db: Db, conversationId: string, login: string): Promise<boolean> {
  const row = await db
    .selectFrom('conversation_messages')
    .select('n')
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'person')
    .where('session_login', '=', login)
    .where('status', 'in', UNANSWERED)
    .executeTakeFirst();

  return row !== undefined;
}

// The answer to `login` under way, by its number.
export async function workingOn(db: Db, conversationId: string, login: string): Promise<number | null> {
  const row = await db
    .selectFrom('conversation_messages')
    .select('n')
    .where('conversation_id', '=', conversationId)
    .where('kind', '=', 'ronin')
    .where('session_login', '=', login)
    .where('status', '=', 'working')
    .orderBy('n', 'desc')
    .executeTakeFirst();

  return row?.n ?? null;
}
