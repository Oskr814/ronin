import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { modelWrites } from '../model/writes.js';
import type { WorkTarget } from '@domains/model/types.js';
import type { SpecSession } from './store.js';

// What the tracker shows of a spec's conversation (#772), by the model and
// its outbox: only the milestones, never the conversation itself, which
// stays in ronin. Asked for: In Progress, ronin assigned, and a comment
// with the link to the conversation. Its pull request open: In Review, with
// the decisions. Stopped: back to how it was, unassigned, said so; a
// delegated issue that was becoming a spec stays ronin's, blocked; stopped
// because its issue closes (`closing`), it says only that. The
// merge and the slices go as they always did. In the active repo; a
// failure is logged, never the conversation's.

export type Milestone =
  | { kind: 'started'; by: string }
  | { kind: 'pr'; number: number; url: string; decisions: string }
  | { kind: 'stopped'; by: string; delegated?: boolean; closing?: boolean };

export async function workTargetOf(db: Db, session: Pick<SpecSession, 'workId' | 'issueNumber'>): Promise<WorkTarget | null> {
  if (!session.workId) return null;
  if (session.issueNumber !== null) return session.issueNumber;
  const ref = await db
    .selectFrom('external_refs')
    .select(['connection_id', 'external_id'])
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('entity_id', '=', session.workId)
    .executeTakeFirst();

  return ref ? { connectionId: ref.connection_id, kind: 'work', id: ref.external_id } : null;
}

// Whether its work was delegated before the spec: a spec of an issue
// nobody took leaves it new.
async function delegatedWork(db: Db, session: Pick<SpecSession, 'workId'>): Promise<boolean> {
  if (!session.workId) return false;
  const work = await db.selectFrom('works').select('state').where('id', '=', session.workId).executeTakeFirst();

  return work !== undefined && work.state !== 'new';
}

// The conversation's page in the dashboard: the issue's.
export function conversationUrl(session: Pick<SpecSession, 'item'>): string | null {
  const base = config.dashboard.url?.replace(/\/$/, '');
  if (!base) return null;
  const github = /^(.+)#(\d+)$/.exec(session.item);

  return github ? `${base}/${github[1]}/issues/${github[2]}` : `${base}/${session.item.replace(/\/([^/]+)$/, '/issues/$1')}`;
}

export function milestoneComment(session: Pick<SpecSession, 'item'>, m: Milestone): string {
  const url = conversationUrl(session);
  if (m.kind === 'started')
    return `${m.by} pidió el spec de este issue. ronin lo conversa con el equipo en el tablero mientras lo escribe${url ? `: [ver la conversación](${url})` : ''}.`;
  if (m.kind === 'pr')
    return [
      `El spec está en el pull request [#${m.number}](${m.url}), como draft. Aprobarlo arranca las slices.`,
      ...(m.decisions ? [`Decisiones:\n\n${m.decisions}`] : []),
    ].join('\n\n');

  if (m.closing) return `${m.by} detuvo el spec para cerrar el issue.`;

  return m.delegated
    ? `${m.by} detuvo el spec: el issue sigue delegado a ronin, bloqueado hasta que se responda lo que preguntó.`
    : `${m.by} detuvo el spec: el issue vuelve a quedar sin tomar.`;
}

export async function announce(db: Db, session: SpecSession, m: Milestone): Promise<void> {
  try {
    const target = await workTargetOf(db, session);
    if (target === null) return;
    const writes = modelWrites('spec');
    const stop = m.kind === 'stopped' ? { ...m, delegated: await delegatedWork(db, session) } : m;
    const assign = stop.kind !== 'stopped' || stop.delegated === true;
    await writes.specMilestone(target, m.kind === 'started' ? 'in_progress' : m.kind === 'pr' ? 'in_review' : null, { assign });
    await writes.comment(target, milestoneComment(session, stop));
  } catch (error) {
    log.error(`spec ${session.issueKey}: no se pudo anotar en el tracker (${m.kind})`, error);
  }
}
