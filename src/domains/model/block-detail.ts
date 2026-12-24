import type { Db } from '@platform/db/db.js';
import type { BlockCheck, BlockRecord } from '@platform/state/local-state-types.js';

// The block's sentence in the model, which the chat reads (#1085): the
// reason and, of a run that stopped (#1189), its slice, what it reported
// and its questions.
export function blockDetail(record: BlockRecord): string {
  if (record.checks?.length) return checksDetail(record, record.checks);
  if (!record.slice && !record.waitingFor) return record.reason;

  const reason = record.reason.replace(/\.$/, '');
  const slice = record.slice ? `, en la parte ${record.slice.index + 1} (${record.slice.title})` : '';
  const questions = (record.questions ?? []).map((q, i) => `${i + 1}. ${q.text}${q.options.length ? ` (${q.options.join(' · ')})` : ''}`);
  const said = record.waitingFor && record.excerpt ? ` ${record.excerpt}` : '';

  return [`${reason}${slice}.${said}`, ...(questions.length ? ['Preguntas:', ...questions] : [])].join('\n');
}

// Blocked on its checks: which ones fail, with their link, and what was tried.
function checksDetail(record: BlockRecord, checks: BlockCheck[]): string {
  const failing = checks.map((c) => (c.url ? `${c.name} (${c.url})` : c.name)).join(', ');

  return [`${record.reason.replace(/\.$/, '')}.`, `Fallan: ${failing}.`, ...(record.excerpt ? [record.excerpt] : [])].join('\n');
}

// What people answered when they unblocked a work (#1189), oldest first:
// kept in the model, for a work whose issue isn't on GitHub.
export async function blockAnswers(db: Db, workId: string): Promise<Array<{ at: Date; answer: string }>> {
  const rows = await db
    .selectFrom('events')
    .select(['at', 'payload'])
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', workId)
    .where('kind', '=', 'block.resolved')
    .orderBy('at')
    .execute();

  return rows.flatMap((r) => {
    const answer = (r.payload as { answer?: unknown }).answer;
    return typeof answer === 'string' && answer ? [{ at: r.at, answer }] : [];
  });
}
