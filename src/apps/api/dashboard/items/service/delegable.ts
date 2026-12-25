import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { doneOf } from '@platform/integrations/contract/projects.js';
import { closedWorkView } from '@domains/model/resume.js';
import { issueByNumber } from '@platform/integrations/registry/numbered-issues.js';
import { resolveIntegration } from '@platform/integrations/registry/registry.js';
import { expireDetails, expireWorkDetails } from '../detail.js';
import { assigneeOf, changesOf, type SeenIssue } from '../tracker-changes.js';
import type { ItemRef } from '../types.js';

// Whether an issue is still as its page showed it, before it's delegated
// from there (#1146): read now in its tracker, never from what was kept.
// Without an answer from the tracker, it isn't delegated.

export interface IssueCheck {
  // Why it can't be delegated any more; null when it can.
  stop: string | null;
  // What changed since it was seen: the person says whether it goes on.
  changed: string[];
  // How it is now: what a confirmation sends as seen.
  now: { state: string; assignee: string | null };
}

export async function checkIssue(repo: string, ref: ItemRef, seen?: SeenIssue): Promise<IssueCheck> {
  if (ref.kind === 'pr') throw new DomainError('Un pull request no se delega.');

  const work = await readNow(repo, ref);
  const now = { state: work.stateName, assignee: assigneeOf(work) };
  const stop = doneOf(work) ? 'Se completó' : work.status === 'closed' ? 'Se cerró' : await takenBy(work);
  const changed = seen ? changesOf(seen, now) : [];
  // Its page shows it as it is from here on.
  if (stop || changed.length) {
    if (ref.kind === 'work') expireWorkDetails(ref.id);
    else expireDetails(repo, ref.number, { wait: true });
  }

  return { stop, changed: stop ? [] : changed, now };
}

// Once more as it's confirmed: something else changed meanwhile.
export async function mustBeAsSeen(repo: string, ref: ItemRef, seen: SeenIssue): Promise<void> {
  const { stop, changed } = await checkIssue(repo, ref, seen);
  if (stop) throw new DomainError(`${stop}.`, { status: 409 });
  if (changed.length) throw new DomainError(`Cambió en el tracker. ${changed.join('. ')}.`, { status: 409 });
}

async function readNow(repo: string, ref: Exclude<ItemRef, { kind: 'pr' }>): Promise<ExternalWork> {
  try {
    if (ref.kind === 'work') return await (await resolveIntegration(ref.tracker.connectionId, 'issues')).get(ref.tracker);

    const numbered = await issueByNumber(repo);
    return await numbered.issues.get(numbered.ref(ref.number));
  } catch (error) {
    log.error(`tablero: no se pudo comprobar en su tracker ${ref.kind === 'work' ? ref.key : `${repo}#${ref.number}`} antes de delegarlo`, error);
    throw new DomainError('No se pudo comprobar en el tracker que siga igual. Se puede volver a intentar.', { status: 502 });
  }
}

// ronin's already: one only imported isn't (#1292), nor one that ended and
// is open again (#1423); a part's issue is its spec's.
async function takenBy(work: ExternalWork): Promise<string | null> {
  const row = await getDb()
    .selectFrom('external_refs')
    .leftJoin('works', (join) => join.onRef('works.id', '=', 'external_refs.entity_id').on('external_refs.entity_type', '=', 'work'))
    .select(['external_refs.entity_type', 'external_refs.entity_id', 'works.state'])
    .where('external_refs.entity_type', 'in', ['work', 'task'])
    .where('external_refs.kind', '=', 'work')
    .where('external_refs.connection_id', '=', work.ref.connectionId)
    .where('external_refs.external_id', '=', work.ref.id)
    .executeTakeFirst();

  if (!row || row.state === 'new') return null;

  const ended = row.entity_type === 'work' ? await closedWorkView(getDb(), row.entity_id) : null;

  return ended ? (ended.stop ?? null) : 'Alguien ya lo delegó';
}
