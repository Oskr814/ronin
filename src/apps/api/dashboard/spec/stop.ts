import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { withProductRepo } from '@platform/workers/run.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { settleCards } from '@domains/chat/actions/store.js';
import { branchIdOf } from '@domains/model/stack.js';
import { stop } from '@domains/spec/lifecycle.js';
import { announce } from '@domains/spec/milestones.js';
import { openSessionOf, type SpecSession } from '@domains/spec/store.js';
import { issueOfItem } from '@apps/api/dashboard/items/service.js';

// Stopping an issue's spec (#772): from Detener at the head of its issue
// (POST /api/spec/<id>/stop) and from a card of the chat (#1086), as the
// person. Its draft is deleted; its conversation stays in the issue's chat.

export interface Stopper {
  login: string;
  access: Access;
}

export async function stopSpecSession(db: Db, who: Stopper, session: SpecSession): Promise<void> {
  if (!can(who.access, session.repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });
  if (session.status === 'closed') return;

  await stop(db, session, who.login);
  void withProductRepo(session.repo, () => announce(db, session, { kind: 'stopped', by: who.login })).catch(() => {});
  // Stopped from the page, the chat's cards that asked for the same are done.
  const pages = [...new Set([session.item, `${session.repo}#${session.issue}`])];
  await settleCards(db, session.repo, pages, 'spec-stop', who.login).catch((error: unknown) =>
    log.error(`chat: no se pudieron cerrar las tarjetas de Detener el spec en ${session.repo}`, error),
  );
  log.info(`tablero: ${who.login} detuvo el spec de ${session.issueKey}`);
}

// The item's spec going on, to stop it: its issue's.
export async function stopSpecOf(db: Db, who: Stopper, item: string): Promise<void> {
  const found = await issueOfItem(who.access, item);
  if (!found) throw new DomainError('el spec se detiene desde su issue', { status: 404 });

  const ref = found.ref;
  const issue = ref.kind === 'issue' ? String(ref.number) : branchIdOf(ref.kind === 'work' ? ref.key : '');
  const session = await openSessionOf(db, found.entry.productRepo, issue);
  if (!session) throw new DomainError('El issue no tiene un spec en curso.', { status: 409 });

  await stopSpecSession(db, who, session);
}
