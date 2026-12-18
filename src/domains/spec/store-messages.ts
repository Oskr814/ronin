import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { changed } from './store-sessions.js';
import { RONIN } from './constants.js';
import type { MessageStatus, SpecAttachment, SpecChange, SpecMessage, SpecOffered, SpecSession, SpecSuggestion } from './types.js';

// A spec session's messages (store.ts): the team's, queued for ronin's next turn, and ronin's answers.

type MessageRow = {
  n: number;
  author: string;
  text: string;
  attachments: unknown;
  status: string;
  steps: unknown;
  suggestions: unknown;
  changed: unknown;
  created_at: Date;
  ended_at: Date | null;
  offered?: unknown;
};

function toMessage(row: MessageRow): SpecMessage {
  const offered = row.offered as SpecOffered | null | undefined;

  return {
    n: row.n,
    author: row.author,
    text: row.text,
    attachments: (row.attachments ?? []) as SpecAttachment[],
    status: row.status as MessageStatus,
    steps: (row.steps ?? []) as string[],
    suggestions: (row.suggestions ?? []) as SpecSuggestion[],
    changed: (row.changed ?? []) as SpecChange[],
    createdAt: row.created_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
    ...(offered ? { offered } : {}),
  };
}

// A message at the end of the conversation: the team's, queued for the
// next turn; ronin's, working on an answer or a notice. Its number.
export async function addMessage(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  m: { author: string; text: string; status: MessageStatus; attachments?: SpecAttachment[]; offered?: SpecOffered | null },
): Promise<number> {
  const at = m.status === 'notice' || m.status === 'done' ? new Date().toISOString() : null;
  const insert = () =>
    db
      .insertInto('spec_messages')
      .values({
        session_id: session.id,
        n: sql<number>`(select coalesce(max(n), 0) + 1 from spec_messages where session_id = ${session.id})`,
        author: m.author,
        text: m.text,
        attachments: JSON.stringify(m.attachments ?? []),
        status: m.status,
        ended_at: at,
        offered: m.offered ? JSON.stringify(m.offered) : null,
      })
      .returning('n')
      .executeTakeFirstOrThrow();
  // The API (the team's) and the process (ronin's) may take the same number at once: the second goes again.
  let row: { n: number } | undefined;
  for (let attempt = 0; !row; attempt++) {
    try {
      row = await insert();
    } catch (error) {
      if (attempt >= 4 || (error as { code?: string }).code !== '23505') throw error;
    }
  }
  await db
    .updateTable('spec_sessions')
    .set({ active_at: sql`now()` })
    .where('id', '=', session.id)
    .execute();
  changed(db, session);

  return row.n;
}

export interface MessagePatch {
  text?: string;
  status?: MessageStatus;
  steps?: string[];
  suggestions?: SpecSuggestion[];
  changed?: SpecChange[];
}

export async function updateMessage(db: Db, session: Pick<SpecSession, 'id' | 'repo' | 'issue'>, n: number, patch: MessagePatch): Promise<void> {
  const set: Record<string, unknown> = {};
  if (patch.text !== undefined) set.text = patch.text;
  if (patch.status) set.status = patch.status;
  if (patch.status && patch.status !== 'working' && patch.status !== 'queued' && patch.status !== 'taken' && patch.status !== 'told') set.ended_at = sql`now()`;
  if (patch.steps) set.steps = JSON.stringify(patch.steps);
  if (patch.suggestions) set.suggestions = JSON.stringify(patch.suggestions);
  if (patch.changed) set.changed = JSON.stringify(patch.changed);
  if (Object.keys(set).length === 0) return;

  await db.updateTable('spec_messages').set(set).where('session_id', '=', session.id).where('n', '=', n).execute();
  changed(db, session);
}

// A notice of ronin that grows (#931): notice `n` with this text if it's still the last message, a new one otherwise. Its number.
export async function noticeAtEnd(db: Db, session: Pick<SpecSession, 'id' | 'repo' | 'issue'>, text: string, n: number | null): Promise<number> {
  if (n !== null) {
    const last = await db
      .selectFrom('spec_messages')
      .select((e) => e.fn.max('n').as('n'))
      .where('session_id', '=', session.id)
      .executeTakeFirst();
    if (Number(last?.n) === n) {
      await updateMessage(db, session, n, { text });
      return n;
    }
  }

  return addMessage(db, session, { author: RONIN, text, status: 'notice' });
}

export async function listMessages(db: Db, sessionId: string): Promise<SpecMessage[]> {
  const rows = await db.selectFrom('spec_messages').selectAll().where('session_id', '=', sessionId).orderBy('n').execute();

  return rows.map((row) => toMessage(row as MessageRow));
}

// The team's messages for the next turn, taken: every one queued, in order.
// What a process that was cut left taken (or told, #931) and unanswered
// goes back first (`retake`, when a process starts).
export async function takeQueued(db: Db, sessionId: string, opts: { retake?: boolean } = {}): Promise<SpecMessage[]> {
  const from = opts.retake ? ['queued', 'taken', 'told'] : ['queued'];
  const rows = await db
    .updateTable('spec_messages')
    .set({ status: 'taken' })
    .where('session_id', '=', sessionId)
    .where('author', '<>', RONIN)
    .where('status', 'in', from)
    .returningAll()
    .execute();

  return rows.map((row) => toMessage(row as MessageRow)).sort((a, b) => a.n - b.n);
}

// Back to the queue: a turn that couldn't run (no quota, the process going).
export async function requeue(db: Db, sessionId: string, numbers: number[]): Promise<void> {
  if (!numbers.length) return;
  await db.updateTable('spec_messages').set({ status: 'queued' }).where('session_id', '=', sessionId).where('n', 'in', numbers).execute();
}

// ronin's answers a process that was cut left half-way: they failed.
export async function failWorking(db: Db, sessionId: string): Promise<void> {
  await db
    .updateTable('spec_messages')
    .set({ status: 'failed', ended_at: sql`now()` })
    .where('session_id', '=', sessionId)
    .where('author', '=', RONIN)
    .where('status', '=', 'working')
    .execute();
}

export async function hasQueued(db: Db, sessionId: string): Promise<boolean> {
  const row = await db
    .selectFrom('spec_messages')
    .select('n')
    .where('session_id', '=', sessionId)
    .where('author', '<>', RONIN)
    .where('status', 'in', ['queued', 'taken', 'told'])
    .executeTakeFirst();

  return row !== undefined;
}
