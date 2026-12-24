import type { Db } from '@platform/db/db.js';
import { can } from '@domains/access/team.js';
import type { ChatAction } from '@domains/chat/actions/store.js';
import { askChangeAction, ChangeRefused, pendingChanges } from '@domains/review/companion/changes-store.js';
import { ensureCompanion } from '@domains/review/companion/launch.js';
import { prOfItem } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import { GONE, NO_PERMISSION } from './check.js';

// Deshacer el último from the chat (#1146): the same as Archivos's, for who
// owns the changes not sent yet. The companion does it once the workshop is
// free, so after the answer that asked in Cambiar: with the change it was
// asked for, one made meanwhile is never the one undone.

export const UNDO = 'undo-change';

export const isUndo = (row: Pick<ChatAction, 'action'>) => row.action === UNDO;

// tone: keep, an answer to the agent.
const ASKED =
  'Se deshace apenas termine tu respuesta. No está hecho todavía: di en una línea cuál se va a deshacer, y que el resultado se ve en Archivos. No edites archivos en este turno.';

export async function runUndo(db: Db, row: ChatAction, person: Person): Promise<{ result: Record<string, unknown> } | { why: string }> {
  if (!can(person.access, row.repo, 'acciones')) return { why: NO_PERMISSION };
  const ctx = await prOfItem(person.access, row.item);
  if (!ctx || ctx.entry.productRepo !== row.repo) return { why: GONE };

  const last = (await pendingChanges(db, row.repo, ctx.prNumber)).at(-1);
  try {
    await askChangeAction(db, row.repo, ctx.prNumber, 'undo', row.askedBy, last ? { change: last.id } : {});
  } catch (error) {
    if (error instanceof ChangeRefused) return { why: error.message };
    throw error;
  }
  await ensureCompanion(db, { repo: row.repo, pr: ctx.prNumber });

  return { result: { message: ASKED, change: last?.subject ?? last?.request ?? '' } };
}
