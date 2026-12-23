import { sql, type SqlBool } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { processMark } from '@platform/workers/process.js';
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
  pid_mark: string | null;
  agent: string | null;
  agent_session: string | null;
  checkout: string | null;
  mode: string | null;
  model: string | null;
  effort: string | null;
  connection_id: string | null;
  context_used: number | null;
  context_window: number | null;
  context_from: number;
  told_n: number;
  read_n: number;
  waiting: unknown;
  agent_ms: number;
  error: string | null;
  active_at: Date;
};

const toSession = (row: SessionRow): ChatSession => ({
  conversationId: row.conversation_id,
  login: row.login,
  status: row.status as ChatSession['status'],
  pid: row.pid,
  pidMark: row.pid_mark,
  agent: row.agent,
  agentSession: row.agent_session,
  checkout: row.checkout,
  mode: row.mode as ChatMode | null,
  model: row.model,
  effort: row.effort,
  connectionId: row.connection_id === null ? null : String(row.connection_id),
  contextUsed: row.context_used,
  contextWindow: row.context_window,
  contextFrom: row.context_from,
  toldN: row.told_n,
  readN: row.read_n,
  waiting: row.waiting as ChatSession['waiting'],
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

// A process, kept with who it is: its pid alone may be another's after a restart (#1159).
export const pidSet = (pid: number | null) => ({ pid, pid_mark: pid === null ? null : processMark(pid) });

const COLUMN: Record<Exclude<keyof SessionPatch, 'active' | 'waiting' | 'pid'>, string> = {
  status: 'status',
  agent: 'agent',
  agentSession: 'agent_session',
  checkout: 'checkout',
  mode: 'mode',
  model: 'model',
  effort: 'effort',
  connectionId: 'connection_id',
  contextUsed: 'context_used',
  contextWindow: 'context_window',
  contextFrom: 'context_from',
  toldN: 'told_n',
  agentMs: 'agent_ms',
  error: 'error',
};

export async function updateSession(db: Db, conversation: Conversation, login: string, patch: SessionPatch): Promise<void> {
  const set: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(COLUMN)) {
    const value = patch[key as keyof typeof COLUMN];
    if (value !== undefined) set[column] = value;
  }
  if (patch.pid !== undefined) Object.assign(set, pidSet(patch.pid));
  if (patch.waiting !== undefined) set.waiting = patch.waiting ? JSON.stringify(patch.waiting) : null;
  if (patch.active) set.active_at = sql`now()`;
  if (!Object.keys(set).length) return;

  await db.updateTable('conversation_sessions').set(set).where('conversation_id', '=', conversation.id).where('login', '=', login).execute();
  changed(db, conversation);
}

// What the person chose for their session (the mode, the model, the
// effort), which is made the first time. A process already up runs its next
// turn with them (conversation.ts).
export async function chooseSession(
  db: Db,
  conversation: Conversation,
  login: string,
  choice: Partial<Pick<ChatSession, 'mode' | 'model' | 'effort' | 'connectionId'>>,
): Promise<void> {
  await ensureSession(db, conversation.id, login);
  await updateSession(db, conversation, login, choice);
}

// Who starts its process: only one caller gets it, from `from` (an idle
// session, or one whose process is gone, by its pid). One starting that
// never got a process counts as gone after START_MINUTES.
const START_MINUTES = 5;

export async function claimStart(
  db: Db,
  conversation: Conversation,
  login: string,
  from: { status: 'idle' } | { status: 'open' | 'starting'; pid: number | null },
): Promise<boolean> {
  const pid = from.status === 'idle' ? undefined : from.pid;
  const row = await db
    .updateTable('conversation_sessions')
    .set({ status: 'starting', ...pidSet(null), active_at: sql`now()` })
    .where('conversation_id', '=', conversation.id)
    .where('login', '=', login)
    .where('status', '=', from.status)
    .$if(typeof pid === 'number', (q) => q.where('pid', '=', pid!))
    .$if(pid === null, (q) => q.where('pid', 'is', null).where(sql<SqlBool>`active_at < now() - make_interval(mins => ${START_MINUTES})`))
    .returning('login')
    .executeTakeFirst();
  if (!row) return false;
  changed(db, conversation);

  return true;
}

// The process that was started for it says it's the one: false when
// another already is.
export async function claimPid(db: Db, conversation: Conversation, login: string, pid: number): Promise<boolean> {
  const row = await db
    .updateTable('conversation_sessions')
    .set(pidSet(pid))
    .where('conversation_id', '=', conversation.id)
    .where('login', '=', login)
    .where('status', '=', 'starting')
    .where('pid', 'is', null)
    .returning('login')
    .executeTakeFirst();

  return row !== undefined;
}

// A person's message the session hasn't answered, for the queries on sessions as `s`.
const unanswered = sql<SqlBool>`exists (
  select 1 from conversation_messages m
  where m.conversation_id = s.conversation_id and m.session_login = s.login
    and m.kind = 'person' and m.status in ('queued', 'taken', 'told')
)`;

// The sessions of a repo's conversations with a process, or waiting for one.
export async function busySessions(db: Db, repo: string): Promise<ChatSession[]> {
  const rows = await db
    .selectFrom('conversation_sessions as s')
    .innerJoin('conversations as c', 'c.id', 's.conversation_id')
    .selectAll('s')
    .where('c.repo', '=', repo)
    .where((eb) => eb.or([eb('s.status', '!=', 'idle'), unanswered]))
    .orderBy('s.active_at')
    .execute();

  return rows.map(toSession);
}

// The installation's open sessions, the quietest first, and whether each has something to answer.
export async function openSessions(
  db: Db,
): Promise<Array<{ conversationId: string; login: string; pid: number | null; pidMark: string | null; answering: boolean }>> {
  const rows = await db
    .selectFrom('conversation_sessions as s')
    .select(['s.conversation_id', 's.login', 's.pid', 's.pid_mark'])
    .select(unanswered.as('answering'))
    .where('s.status', '=', 'open')
    .orderBy('s.active_at')
    .execute();

  return rows.map((r) => ({ conversationId: r.conversation_id, login: r.login, pid: r.pid, pidMark: r.pid_mark, answering: Boolean(r.answering) }));
}

// When a conversation was last used, and whether a session of it has a
// process; null when it's gone.
export async function lastUseOf(db: Db, conversationId: string): Promise<{ at: Date; live: boolean } | null> {
  const row = await db
    .selectFrom('conversations as c')
    .leftJoin('conversation_sessions as s', 's.conversation_id', 'c.id')
    .select([sql<Date>`greatest(c.active_at, max(s.active_at))`.as('at'), sql<boolean>`coalesce(bool_or(s.status <> 'idle'), false)`.as('live')])
    .where('c.id', '=', conversationId)
    .groupBy('c.id')
    .executeTakeFirst();

  return row ?? null;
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
