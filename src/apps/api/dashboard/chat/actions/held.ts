import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { heldActions, moveChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { fateOfChanges } from '@domains/review/companion/chat-changes.js';
import type { Wake } from '@apps/api/dashboard/items/types.js';
import { takeChatAction } from './take.js';

// The answers to comments that wait for the changes of their conversation
// (#1080, `after: 'send'`): in Cambiar the commit isn't sent, and an answer
// that says «lo cambié» can't go out before it. When the changes go, by
// whatever way (the chat, Archivos, the preview), the answer is asked again
// with the commit sent and taken as when it was asked: into the person's
// pending review, or published at once with its card (#1334). When they're discarded, it's
// cancelled. The API looks on each notice of a PR's changes, and on starting.

export const DROPPED = 'Los cambios no se enviaron: la respuesta no salió.';

async function settle(db: Db, row: ChatAction, wake?: Wake): Promise<void> {
  const pr = Number(row.result?.pr);
  const changes = Array.isArray(row.result?.changes) ? (row.result.changes as string[]) : [];
  const fate = await fateOfChanges(db, changes, row.repo, pr, row.createdAt);
  if (fate.state === 'waiting') return;

  if (fate.state === 'dropped') {
    await moveChatAction(db, row.id, ['held'], 'cancelled', { error: DROPPED });
    return;
  }

  const asked = await moveChatAction(db, row.id, ['held'], 'asking', { input: { ...row.input, commit: fate.sha } });
  if (asked) await takeChatAction(row.id, { wake });
}

// The held ones of a repo (or all): each one whose changes went, out or away.
export async function releaseHeld(repo?: string, { wake }: { wake?: Wake } = {}): Promise<void> {
  const db = getDb();
  for (const row of await heldActions(db, repo)) {
    await settle(db, row, wake).catch((error) => log.error(`chat: no se pudo soltar la respuesta en espera ${row.id}`, error));
  }
}
