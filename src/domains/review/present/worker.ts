// One PR presented by ronin (#479), in its own process: started by the
// server when someone asks for it in Archivos (launchPresentWorker). It
// waits for a slot of the runner's shared quota like any other agent run,
// and holds the PR's presentation lock throughout, so two workers never
// present the same PR at once: a second one waits, and then has nothing to
// do. The questions about it hold it too (#841), while they go on from its
// session in its checkout.
import { concurrencyFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { withResourceLock, withSlots } from '@platform/locks/locks.js';
import { getPresentation } from './store.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { presentPr } from './present.js';
import type { PresentRequest } from './types.js';

const request = workerRequest<PresentRequest>();

async function main(): Promise<void> {
  const db = getDb();
  await withProductRepo(request.repo, async () => {
    await withResourceLock(`present-pr-${request.pr}`, 'wait', async () => {
      const asked = await getPresentation(db, request);
      if (asked?.status !== 'pending') {
        log.info(`presentación pull request #${request.pr}: ya la armó otro worker`);
        return;
      }

      await withSlots('present-pr', concurrencyFor(), {}, () => presentPr(db, request), `presentación pull request #${request.pr}`);
    });
  });
}

runWorker(`present-worker pull request #${request.pr}`, main);
