import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { companionAges, somethingWaits, stampCompanion } from './store.js';
import { setAsideClosed, wantedWorkshops } from '@platform/agents/workshop.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { askChangeAction, closeOrphanChanges, keepAsked, prsWithChanges } from './changes-store.js';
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

// The tick's (#1028): the changes not sent of a PR whose workshop a run of
// ronin waits for go to a branch apart, and the workshop is free for it.
// Only then: nobody needing the workshop, they stay until they're sent or
// discarded. The companion does it, launched if it isn't up. Returns the PRs.
export async function keepWantedChanges(db: Db, repo: string): Promise<number[]> {
  const kept: number[] = [];
  for (const { pr, by } of await wantedWorkshops()) {
    if (await keepAsked(db, repo, pr)) continue;

    try {
      await askChangeAction(db, repo, pr, 'keep', 'ronin', { why: by });
    } catch (error) {
      log.error(`compañero ${repo}#${pr}: no se pudo pedir que aparte los cambios`, error);
      continue;
    }
    await ensureCompanion(db, { repo, pr });
    kept.push(pr);
  }

  return kept;
}

// The tick's: what was left unsent on a PR that closed goes to its branch
// apart and leaves the list; its companion won't work on a closed PR.
// Returns those PRs.
export async function closeChangesOfClosed(db: Db, repo: string): Promise<number[]> {
  const prs = await prsWithChanges(db, repo);
  if (!prs.length) return [];

  const code = await codeOf(repo);
  const closed: number[] = [];
  for (const pr of prs) {
    const state = (await code.code.getChange(code.change(pr))).state;
    if (state === 'open') continue;

    // If they can't go to their branch, they stay as they are, and the next
    // tick tries again: closed without that, the workshop would keep them
    // marked, and a run of ronin would wait on it forever.
    let kept: string | null;
    try {
      kept = await setAsideClosed(pr);
    } catch (error) {
      log.error(
        `compañero ${repo}#${pr}: no se pudieron apartar los cambios sin enviar del pull request cerrado; se vuelve a intentar en el próximo tick`,
        error,
      );
      continue;
    }
    await closeOrphanChanges(db, repo, pr, kept ? `el pull request se cerró: quedaron en la rama ${kept}` : 'el pull request se cerró');
    closed.push(pr);
  }

  return closed;
}
