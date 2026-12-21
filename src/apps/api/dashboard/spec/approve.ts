import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { notifyChange } from '@platform/events/changes.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import { settleCards } from '@domains/chat/actions/store.js';
import { branchIdOf } from '@domains/model/stack.js';
import { ApproveRefused, approveLocalSpec } from '@domains/spec/approve.js';
import { openSessionOf, type SpecSession } from '@domains/spec/store.js';
import { itemContext } from '@apps/api/dashboard/items/service.js';
import { enqueue } from '@apps/api/jobs/store.js';

// Aprobar el spec of the specs git (#1141), from its page's head or from a
// card of the chat: the same, as the person.

export async function approveSpec(db: Db, who: { login: string; access: Access }, session: SpecSession): Promise<void> {
  if (!can(who.access, session.repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });
  try {
    await approveLocalSpec(db, session, who.login);
  } catch (error) {
    if (error instanceof ApproveRefused) throw new DomainError(`No se pudo aprobar: ${error.message}.`, { status: 409 });
    throw error;
  }

  // Its work starts on the repo's next tick: now, since nothing changed on GitHub for a probe to see.
  await enqueue(db, 'tick', { repo: session.repo, dedupeKey: `tick:${session.repo}` }).catch((error) =>
    log.error(`spec ${session.issueKey}: no se pudo poner el tick en cola, arranca en el próximo`, error),
  );
  // Its issue's page and the sidebar: the spec ended, its work starts.
  notifyChange({ type: 'github', repo: session.repo });
  // The chat's cards that asked for it are done.
  await settleCards(db, session.repo, [...new Set([session.item, `${session.repo}#${session.issue}`])], 'approve-spec', who.login).catch((error) =>
    log.error(`spec ${session.issueKey}: no se pudieron cerrar las tarjetas de aprobarlo`, error),
  );
  log.info(`tablero: ${who.login} aprobó el spec de ${session.issueKey}`);
}

// The item's spec of the specs git going on, for a card of its chat; null
// when it has none: on a pull request's page, its spec, if any, is
// approved on the pull request.
export async function localSpecOfItem(db: Db, access: Access, item: string): Promise<SpecSession | null> {
  const found = await itemContext(access, item);
  if (!found || found.detail.pr) return null;
  const ref = found.ref;
  const issue = ref.kind === 'issue' ? String(ref.number) : ref.kind === 'work' ? branchIdOf(ref.key) : null;
  if (issue === null) return null;
  const open = await openSessionOf(db, found.entry.productRepo, issue);

  return open?.specRepo ? open : null;
}
