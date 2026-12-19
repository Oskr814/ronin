import type { Db } from '@platform/db/db.js';
import { publishQuietly } from '@platform/events/bus.js';
import { RONIN, SPEC_EVENT, type SpecSession } from './store.js';
import type { LiveAsks } from './types.js';

// What someone asks of a spec's prototype in «Ajustar en vivo» (#931): the
// dashboard queues it, the spec's process makes them in order
// (prototyper.ts), and each one that comes out is a version.

export type AskStatus = 'queued' | 'working' | 'done' | 'failed';

export interface AskPick {
  label: string;
  selector?: string;
}

export interface PrototypeAsk {
  id: string;
  n: number;
  author: string;
  text: string;
  pick: AskPick | null;
  status: AskStatus;
  reply: string | null;
  version: number | null;
  createdAt: string;
  endedAt: string | null;
}

type Row = {
  id: string;
  n: number;
  author: string;
  text: string;
  pick: unknown;
  status: string;
  reply: string | null;
  version: number | null;
  created_at: Date;
  ended_at: Date | null;
};

const toAsk = (r: Row): PrototypeAsk => ({
  id: String(r.id),
  n: r.n,
  author: r.author,
  text: r.text,
  pick: (r.pick as AskPick | null) ?? null,
  status: r.status as AskStatus,
  reply: r.reply,
  version: r.version,
  createdAt: r.created_at.toISOString(),
  endedAt: r.ended_at?.toISOString() ?? null,
});

const changed = (db: Db, session: Pick<SpecSession, 'id' | 'repo' | 'issue'>, n: number) =>
  publishQuietly(db, { type: SPEC_EVENT, repo: session.repo, issue: session.issue, session: session.id, prototype: n });

// Queued, for the spec's process: the bus tells it.
export async function addAsk(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  ask: { n: number; author: string; text: string; pick: AskPick | null },
): Promise<PrototypeAsk> {
  const row = await db
    .insertInto('spec_prototype_asks')
    .values({ session_id: session.id, n: ask.n, author: ask.author, text: ask.text, pick: ask.pick ? JSON.stringify(ask.pick) : null })
    .returningAll()
    .executeTakeFirstOrThrow();
  changed(db, session, ask.n);

  return toAsk(row as Row);
}

// Every prototype's, in the order they were asked: the conversation is one.
export async function listAsks(db: Db, sessionId: string): Promise<PrototypeAsk[]> {
  const rows = await db.selectFrom('spec_prototype_asks').selectAll().where('session_id', '=', sessionId).orderBy('id').execute();

  return rows.map((r) => toAsk(r as Row));
}

// The notice the spec's conversation kept for them before it showed each one
// with its answer: it says the same again, so nobody sees it.
const MARK = /^\S+ ajustó en vivo el prototipo \d+ \(v\d+\): /;
export const isAskMark = (m: { author: string; status: string; text: string }): boolean => m.author === RONIN && m.status === 'notice' && MARK.test(m.text);

// The oldest one queued, now working; or the one a process before this left working.
export async function takeAsk(db: Db, sessionId: string): Promise<PrototypeAsk | null> {
  const row = await db
    .updateTable('spec_prototype_asks')
    .set({ status: 'working' })
    .where(
      'id',
      '=',
      db.selectFrom('spec_prototype_asks').select('id').where('session_id', '=', sessionId).where('status', 'in', ['queued', 'working']).orderBy('id').limit(1),
    )
    .returningAll()
    .executeTakeFirst();

  return row ? toAsk(row as Row) : null;
}

export async function finishAsk(
  db: Db,
  session: Pick<SpecSession, 'id' | 'repo' | 'issue'>,
  ask: Pick<PrototypeAsk, 'id' | 'n'>,
  end: { status: 'done' | 'failed'; reply: string | null; version: number | null },
): Promise<void> {
  await db
    .updateTable('spec_prototype_asks')
    .set({ status: end.status, reply: end.reply, version: end.version, ended_at: new Date().toISOString() })
    .where('id', '=', ask.id)
    .execute();
  changed(db, session, ask.n);
}

// The ones done that the spec's agent hasn't heard of, by prototype, marked heard.
export async function takeUntoldAsks(db: Db, sessionId: string): Promise<LiveAsks[]> {
  const rows = await db
    .updateTable('spec_prototype_asks')
    .set({ told: true })
    .where('session_id', '=', sessionId)
    .where('told', '=', false)
    .where('status', '=', 'done')
    .returning(['n', 'author', 'text', 'reply', 'id'])
    .execute();
  const by = new Map<number, LiveAsks['asks']>();
  for (const { n, author, text, reply } of rows.sort((a, b) => Number(a.id) - Number(b.id))) by.set(n, [...(by.get(n) ?? []), { author, text, reply }]);

  return [...by].sort(([a], [b]) => a - b).map(([n, asks]) => ({ n, asks }));
}
