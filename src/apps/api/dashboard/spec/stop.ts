import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { log } from '@platform/logger.js';
import { stopToClose } from '@domains/spec/lifecycle.js';
import { openSessionOf } from '@domains/spec/store.js';
import { specIssueOf } from '@apps/api/dashboard/items/actions/list.js';
import { ActionError } from '@apps/api/dashboard/items/actions/view.js';
import type { ItemRef } from '@apps/api/dashboard/items/types.js';

// Closing an issue from the dashboard (Descartar, Marcar como hecho, Cerrar
// el issue) stops its spec, if one is going on: no other action does. It
// goes before the reason is commented and before the issue closes: if it
// can't be stopped, the issue stays as it was, and the person tries again.
export async function stopSpecOf(entry: RepoEntry, ref: ItemRef, login: string): Promise<void> {
  const issue = specIssueOf(ref);
  if (issue === null) return;

  const db = getDb();
  const session = await openSessionOf(db, entry.productRepo, issue);
  if (!session) return;

  try {
    await withActiveRepo(entry, () => stopToClose(db, session, login));
  } catch (error) {
    if (error instanceof DomainError) throw error;

    log.error(`tablero: no se pudo detener el spec de ${session.issueKey}`, error);
    const why = error instanceof IntegrationError ? `: ${error.message}` : '';
    throw new ActionError(`No se pudo detener el spec${why}. El issue no se cerró. Vuelve a intentarlo.`);
  }
  log.info(`tablero: ${login} detuvo el spec de ${session.issueKey} al cerrar su issue`);
}
