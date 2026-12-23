import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { adoptTrackerWork } from '@domains/model/tracker-work.js';
import { linkPr, LinkError, replacePr, unlinkPr } from '@domains/model/linked-changes.js';
import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { dispatchOutbox } from '@domains/model/outbox/outbox.js';
import type { ActionView, RepoGithub, WorkItemRef } from '../types.js';
import { trackerIssue } from '../tracker.js';
import { ActionError } from './view.js';

// Vincular, Reemplazar and Desvincular un pull request (#945, #956): what
// the issue's page asks, done in the model right away. An issue the model
// doesn't have yet enters it first, without delegating it. Replacing one,
// the person closes it on GitHub first, with a comment that points to the
// new one. The link goes out to the tracker now, not on the outbox's next pass.
export async function runLinkAction(
  entry: RepoEntry,
  ref: WorkItemRef,
  gh: RepoGithub | undefined,
  // What the item offers, from actionsOf.
  actions: ActionView[],
  session: { login: string; token: string },
  id: 'link-pr' | 'replace-pr' | 'unlink-pr',
  picked: { pr?: number; old?: number },
): Promise<Record<string, never>> {
  const db = getDb();
  const { login } = session;
  const repo = entry.productRepo;
  const action = actions.find((a) => a.id === id);
  if (!action) throw new ActionError('Esa acción no está disponible para este ítem ahora.');

  // Which of its own: the one picked, or the only one there is.
  const old =
    id === 'link-pr' ? undefined : (action.linked?.find((p) => p.number === picked.old) ?? (action.linked?.length === 1 ? action.linked[0] : undefined));
  if (id !== 'link-pr' && !old) throw new ActionError('Elige cuál.');

  try {
    if (id === 'unlink-pr') {
      await unlinkPr(db, repo, ref.tracker, old!.number, login);
      log.info(`tablero: ${login} desvinculó #${old!.number} de ${ref.key}`);
    } else {
      const pr = picked.pr !== undefined && action.prs?.some((p) => p.number === picked.pr) ? gh?.prs.find((p) => p.number === picked.pr) : undefined;
      if (!pr) throw new ActionError('Elige uno de los pull requests abiertos que no son de otro issue.');

      const linked = {
        number: pr.number,
        url: pr.url,
        title: pr.title,
        branch: pr.headRefName,
        draft: pr.isDraft,
        headSha: pr.headRefOid ?? null,
        author: pr.author,
      };
      if (id === 'replace-pr') {
        await closeReplaced(session, repo, old!.number, pr.number);
        await replacePr(db, repo, ref.tracker, old!.number, linked, login);
        log.info(`tablero: ${login} reemplazó #${old!.number} por #${pr.number} en ${ref.key}`);
      } else {
        if (ref.pending) await adoptTrackerWork(db, repo, await trackerIssue(entry, ref.pending.workspace, ref.tracker.id), login);
        await linkPr(db, repo, ref.tracker, linked, login);
        log.info(`tablero: ${login} vinculó #${pr.number} a ${ref.key}`);
      }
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

// The one replaced, closed as the person by the code contract (#970), with
// a comment that points to the one that replaces it.
async function closeReplaced(session: { login: string }, repo: string, old: number, by: number): Promise<void> {
  try {
    const code = await codeOf(repo);
    const ref = code.change(old);
    const as = await personIdentity(session.login, code);
    await code.code.commentAs(ref, as, `Se cierra: lo reemplaza #${by}.`);
    await code.code.closeChange(ref, as);
  } catch (error) {
    throw new ActionError(`No se pudo cerrar #${old} en GitHub: ${(error as Error).message.split('\n')[0]}`);
  }
}
