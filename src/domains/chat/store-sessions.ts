import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { changed } from './store-conversations.js';
import { hasUnread } from './unread.js';
import type { ChatMode, ChatSession, Conversation, SessionPatch } from './types.js';

// Each person's session of ronin in a conversation (store.ts): its process,
// what they chose, its context, and up to where they read.

type SessionRow = {
  conversation_id: string;
  login: string;
  status: string;
  pid: number | null;
  agent: string | null;
  agent_session: string | null;
  checkout: string | null;
  mode: string;
  model: string | null;
  effort: string | null;
  context_used: number | null;
  context_window: number | null;
  context_from: number;
  told_n: number;
  read_n: number;
  waiting: unknown;
  cost_usd: number;
  agent_ms: number;
  error: string | null;
  active_at: Date;
};

const toSession = (row: SessionRow): ChatSession => ({
  conversationId: row.conversation_id,
  login: row.login,
  status: row.status as ChatSession['status'],
  pid: row.pid,
  agent: row.agent,
  agentSession: row.agent_session,
  checkout: row.checkout,
  mode: row.mode as ChatMode,
  model: row.model,
  effort: row.effort,
  contextUsed: row.context_used,
  contextWindow: row.context_window,
  contextFrom: row.context_from,
  toldN: row.told_n,
  readN: row.read_n,
  waiting: row.waiting as ChatSession['waiting'],
  costUsd: Number(row.cost_usd),
  agentMs: row.agent_ms,
  error: row.error,
  activeAt: row.active_at.toISOString(),
});

// Null while the person never wrote nor read in it.
export async function getSession(db: Db, conversationId: string, login: string): Promise<ChatSession | null> {
  const row = await db
    .selectFrom('conversation_sessions')
    .selectAll()
    .where('conversation_id', '=', conversationId)
    .where('login', '=', login)
    .executeTakeFirst();

  return row ? toSession(row) : null;
}

// The person's session, made the first time.
export async function ensureSession(db: Db, conversationId: string, login: string): Promise<ChatSession> {
  await db
    .insertInto('conversation_sessions')
    .values({ conversation_id: conversationId, login })
    .onConflict((oc) => oc.columns(['conversation_id', 'login']).doNothing())
    .execute();

  return (await getSession(db, conversationId, login))!;
}

const COLUMN: Record<Exclude<keyof SessionPatch, 'active' | 'waiting'>, string> = {
  status: 'status',
  pid: 'pid',
  agent: 'agent',
  agentSession: 'agent_session',
  checkout: 'checkout',
  mode: 'mode',
  model: 'model',
  effort: 'effort',
  contextUsed: 'context_used',
  contextWindow: 'context_window',
  contextFrom: 'context_from',
  toldN: 'told_n',
  costUsd: 'cost_usd',
  agentMs: 'agent_ms',
  error: 'error',
};

export async function updateSession(db: Db, conversation: Conversation, login: string, patch: SessionPatch): Promise<void> {
  const set: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(COLUMN)) {
    const value = patch[key as keyof typeof COLUMN];
    if (value !== undefined) set[column] = value;
  }
  if (patch.waiting !== undefined) set.waiting = patch.waiting ? JSON.stringify(patch.waiting) : null;
  if (patch.active) set.active_at = sql`now()`;
  if (!Object.keys(set).length) return;

  await db.updateTable('conversation_sessions').set(set).where('conversation_id', '=', conversation.id).where('login', '=', login).execute();
  changed(db, conversation);
}

// Who starts its process: only one caller gets it, from `from` (an idle
// session, or an open one whose process is gone, by its pid).
export async function claimStart(
  db: Db,
  conversation: Conversation,
  login: string,
  from: { status: 'idle' } | { status: 'open'; pid: number | null },
): Promise<boolean> {
  const row = await db
    .updateTable('conversation_sessions')
    .set({ status: 'starting', pid: null, active_at: sql`now()` })
    .where('conversation_id', '=', conversation.id)
    .where('login', '=', login)
    .where('status', '=', from.status)
    .$if(from.status === 'open', (q) => q.where('pid', 'is not distinct from', (from as { pid: number | null }).pid))
    .returning('login')
    .executeTakeFirst();
  if (!row) return false;
  changed(db, conversation);

  return true;
}

// The person read up to `n`. An answer still being written isn't read yet,
// even seen: it's new when it ends. Never goes back.
export async function markRead(db: Db, conversation: Conversation, login: string, n: number): Promise<void> {
  const { last } = await db
    .selectFrom('conversation_messages')
    .select((eb) => [
      sql<number>`least(${n}::integer, coalesce(${eb.fn.max('n')}, 0), coalesce(min(n) filter (where kind = 'ronin' and status = 'working') - 1, ${n}::integer))`.as(
        'last',
      ),
    ])
    .where('conversation_id', '=', conversation.id)
    .executeTakeFirstOrThrow();

  const row = await db
    .insertInto('conversation_sessions')
    .values({ conversation_id: conversation.id, login, read_n: last })
    .onConflict((oc) => oc.columns(['conversation_id', 'login']).doUpdateSet({ read_n: last }).where('conversation_sessions.read_n', '<', last))
    .returning('login')
    .executeTakeFirst();
  if (row) changed(db, conversation);
}

// Whether there's something in it the person hasn't read.
export async function unreadFor(db: Db, conversationId: string, login: string): Promise<boolean> {
  const row = await db
    .selectFrom('conversations as c')
    .leftJoin('conversation_sessions as s', (join) => join.onRef('s.conversation_id', '=', 'c.id').on('s.login', '=', login))
    .select(hasUnread(login).as('unread'))
    .where('c.id', '=', conversationId)
    .executeTakeFirst();

  return row?.unread ?? false;
}
