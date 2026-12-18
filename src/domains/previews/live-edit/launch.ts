import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { createSession, closeStaleSessions, lastClosedOf, LIVE_WORKER, openSessionOf, SessionTaken, updateSession } from './store.js';
import type { LiveSession } from './types.js';

// Every preview up has its chat (#898, part 6c): the preview's worker starts
// it once the app is up, and the sweep starts it again when it's missing (a
// runner that restarted, a process that died). A chat that couldn't start
// (a PR from a fork, say) isn't tried again for a while.

// A chat whose process hasn't said it's alive for this long is gone.
export const CHAT_STALE_MS = 3 * 60_000;
const FAILED_RETRY_MS = 30 * 60_000;

// The owner of a chat whose preview doesn't say who brought it up (one up
// before #1084 kept it).
const NOBODY = 'ronin';

// Who brought the chat's preview up: only they change it from there (#1084).
// Null when the preview doesn't say.
export const previewOwner = (session: LiveSession): string | null => (!session.owner || session.owner === NOBODY ? null : session.owner);

// Starts the preview's chat if it has none. True when it started one. `by`,
// who brought the preview up: the chat is theirs, also an open one that
// was someone else's.
export async function ensurePreviewChat(db: Db, repo: string, prNumber: number, by?: string, now = Date.now()): Promise<boolean> {
  const open = await openSessionOf(db, repo, prNumber);
  if (open) {
    if (by && open.owner !== by) await updateSession(db, open.id, { owner: by });

    return false;
  }

  const last = await lastClosedOf(db, repo, prNumber);
  if (last?.outcome === 'failed' && last.endedAt && now - Date.parse(last.endedAt) < FAILED_RETRY_MS) return false;

  try {
    const session = await createSession(db, { repo, prNumber, owner: by ?? NOBODY });
    launchWorker(LIVE_WORKER, { repo, prNumber, session: session.id });
    log.info(`preview pull request #${prNumber}: arranca su chat (${session.id})`);

    return true;
  } catch (error) {
    if (error instanceof SessionTaken) return false;
    throw error;
  }
}

// The chats of the previews up, each tick: the ones whose process went are
// closed, and every preview up without one gets it, with who brought it up.
export async function sweepPreviewChats(db: Db, repo: string, up: Array<{ pr: number; by?: string }>): Promise<void> {
  await closeStaleSessions(db, repo, CHAT_STALE_MS);
  for (const { pr, by } of up)
    await ensurePreviewChat(db, repo, pr, by).catch((error) => log.error(`preview pull request #${pr}: no se pudo arrancar su chat`, error));
}
