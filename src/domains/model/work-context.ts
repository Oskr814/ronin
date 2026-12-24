import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { enqueueWrite } from '@domains/model/outbox/outbox.js';
import type { Querier } from '@domains/model/work/types.js';
import type { WorkRef } from './types.js';

// What was agreed when a work of another tracker was delegated: the context
// the person confirmed, written by them or by the chat they talked it over
// with. Kept in the work's options (`context`), so every run of the work
// reads it whatever the tracker answers, and commented on its issue, for the
// team. On GitHub Issues it's the person's own comment, which the agent
// reads there.
export interface WorkContext {
  text: string;
  by: string | null;
}

const TITLE = 'Contexto con el que se delegó';
// The title of the comments written before #1347.
// tone: keep, it's only read.
const OLD_TITLE = 'Contexto con el que se le delegó a ronin';

export function workContextOf(options: unknown): WorkContext | null {
  const context = (options as { context?: unknown } | null)?.context;
  if (!context || typeof context !== 'object') return null;

  const { text, by } = context as { text?: unknown; by?: unknown };
  if (typeof text !== 'string' || !text) return null;

  return { text, by: typeof by === 'string' ? by : null };
}

export async function workContext(db: Db, workId: string): Promise<WorkContext | null> {
  const row = await db.selectFrom('works').select('options').where('id', '=', workId).executeTakeFirst();

  return workContextOf(row?.options);
}

// Its comment on the issue, among the ones read from the tracker, which may
// write its marks another way: the agent already has the text apart.
export function isContextComment(body: string): boolean {
  const text = body.replace(/^[\s*_#]+/, '');

  return text.startsWith(TITLE) || text.startsWith(OLD_TITLE);
}

// In the work and in the queue of its tracker, in the delegation's own
// transaction. The same text is commented once.
export async function keepContext(trx: Querier, work: WorkRef, context: WorkContext): Promise<void> {
  await trx
    .updateTable('works')
    .set({ options: sql<string>`options || ${JSON.stringify({ context })}::jsonb` })
    .where('id', '=', work.id)
    .execute();

  const asked = context.by ? `\n\n_A pedido de @${context.by}._` : '';
  await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.comment',
    payload: { ref: { connectionId: work.connectionId, kind: 'work', id: work.externalId }, body: `**${TITLE}**\n\n${context.text}${asked}` },
    key: `context:${work.id}:${createHash('sha256').update(context.text).digest('hex').slice(0, 16)}`,
    // Its text already says who asked: signed on their behalf, a personal connection's would say it twice.
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });
}
