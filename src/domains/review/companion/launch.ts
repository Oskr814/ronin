import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { companionAges, stampCompanion } from './store.js';
import type { CompanionRequest } from './types.js';

// The companion's process says it's up this often (daemon.ts); one that
// hasn't for UP_MS is gone.
export const BEAT_MS = 10_000;
export const UP_MS = 3 * BEAT_MS;
// A process launched this recently may still be starting.
const STARTING_MS = 90_000;

export const COMPANION_WORKER = 'domains/review/companion/worker';

// A question waits for the PR's companion: its process, if none is up.
export async function ensureCompanion(db: Db, request: CompanionRequest): Promise<'up' | 'starting' | 'launched'> {
  const ages = await companionAges(db, request.repo, request.pr);
  if (ages.beat_at !== null && ages.beat_at < UP_MS) return 'up';
  if (ages.launched_at !== null && ages.launched_at < STARTING_MS) return 'starting';

  await stampCompanion(db, request.repo, request.pr, 'launched_at');
  const pid = launchWorker(COMPANION_WORKER, request);
  log.info(`compañero ${request.repo}#${request.pr}: worker lanzado (${pid ? `pid ${pid}` : 'en la cola del runner'})`);

  return 'launched';
}
