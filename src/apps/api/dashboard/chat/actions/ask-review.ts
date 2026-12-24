import { codeOf, personIdentity } from '@platform/integrations/registry/code-of.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { can } from '@domains/access/team.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { prOfItem } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';

// A review asked of someone by name (#1146), as the person who wrote it, with
// their own account: no button of the page offers it.

export const ASK_REVIEW = 'ask-review';

export const isAskReview = (row: Pick<ChatAction, 'action'>) => row.action === ASK_REVIEW;

const CANNOT = 'La integración de código de este repositorio no permite pedir la review desde aquí.';

// The integration's own words go to the log of the run, not to the person.
const NOT_TAKEN = 'No se pidió a nadie: cada quien necesita acceso al repositorio, con ese usuario, y no puede ser quien abrió el cambio.';

export async function runAskReview(row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const ctx = await prOfItem(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const people = (row.input.people as string[] | undefined) ?? [];
  const repo = await codeOf(row.repo);
  if (!repo.code.requestReview) return { why: CANNOT };

  try {
    const waiting = await repo.code.requestReview(repo.change(ctx.prNumber), people, await personIdentity(row.askedBy, repo));

    return { result: { asked: people, waiting } };
  } catch (error) {
    if (isIntegrationError(error, 'invalid')) return { why: NOT_TAKEN };
    if (isIntegrationError(error, 'conflict')) return { why: 'El cambio ya no está abierto.' };
    throw error;
  }
}
