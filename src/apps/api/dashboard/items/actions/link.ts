import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { adoptTrackerWork } from '@domains/model/tracker-work.js';
import { linkPr, LinkError, unlinkPr } from '@domains/model/linked-changes.js';
import { dispatchOutbox } from '@domains/model/outbox/outbox.js';
import type { ItemDetail, RepoGithub, WorkItemRef } from '../types.js';
import { trackerIssue } from '../tracker.js';
import { listActions } from './list.js';
import { ActionError } from './view.js';

// Vincular and Desvincular un pull request (#945): what the issue's page
// asks, done in the model right away. An issue the model doesn't have yet
// enters it first, without delegating it. The link goes out to the tracker
// now, not on the outbox's next pass.
export async function runLinkAction(
  entry: RepoEntry,
  ref: WorkItemRef,
  gh: RepoGithub | undefined,
  detail: ItemDetail | undefined,
  login: string,
  id: 'link-pr' | 'unlink-pr',
  prNumber: number | undefined,
): Promise<Record<string, never>> {
  const db = getDb();
  const action = listActions(ref, gh, detail, login).find((a) => a.id === id);
  if (!action) throw new ActionError('Esa acción no está disponible para este ítem ahora.');

  try {
    if (id === 'unlink-pr') {
      await unlinkPr(db, entry.productRepo, ref.tracker, ref.pr!, login);
      log.info(`tablero: ${login} desvinculó #${ref.pr} de ${ref.key}`);
    } else {
      const pr = prNumber !== undefined && action.prs?.some((p) => p.number === prNumber) ? gh?.prs.find((p) => p.number === prNumber) : undefined;
      if (!pr) throw new ActionError('Elige uno de los pull requests abiertos que no son de otro issue.');

      if (ref.pending) await adoptTrackerWork(db, entry.productRepo, await trackerIssue(entry, ref.pending.workspace, ref.tracker.id), login);
      await linkPr(
        db,
        entry.productRepo,
        ref.tracker,
        { number: pr.number, url: pr.url, title: pr.title, branch: pr.headRefName, draft: pr.isDraft, headSha: pr.headRefOid ?? null },
        login,
      );
      log.info(`tablero: ${login} vinculó #${pr.number} a ${ref.key}`);
    }
  } catch (error) {
    if (error instanceof LinkError) throw new ActionError(error.message);
    throw error;
  }

  const work = await db
    .selectFrom('external_refs')
    .select('entity_id')
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('connection_id', '=', ref.tracker.connectionId)
    .where('external_id', '=', ref.tracker.id)
    .executeTakeFirst();
  if (work)
    await dispatchOutbox(db, { registry: connectionRegistry(), concerns: { type: 'work', id: work.entity_id } }).catch((error) =>
      log.error(`tablero: el enlace de ${ref.key} en su tracker sale en la próxima pasada del outbox`, error),
    );

  return {};
}
