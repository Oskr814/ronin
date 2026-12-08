import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { companionAges, somethingWaits, stampCompanion } from './store.js';
import { askChangeAction, idleChanges } from './changes-store.js';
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

// Read while something waits (the tablero polls it): a process that went
// without saying so, killed by a restart, is up for UP_MS still, and what
// was asked meanwhile would wait for nobody. Launched again, if so.
export async function keepCompanion(db: Db, request: CompanionRequest): Promise<void> {
  if (await somethingWaits(db, request.repo, request.pr)) await ensureCompanion(db, request);
}

// The tick's (#898, part 6): pending changes nobody touched for an hour go
// to a branch apart, and the workshop is free for ronin's runs again. The
// companion does it, launched if it isn't up.
export async function keepIdleChanges(db: Db, repo: string): Promise<number[]> {
  const idle = await idleChanges(db, repo);
  for (const pr of idle) {
    await askChangeAction(db, repo, pr, 'keep', 'ronin');
    await ensureCompanion(db, { repo, pr });
  }

  return idle;
}
