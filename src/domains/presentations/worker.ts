// One PR presented by ronin (#479), in its own process: started by the
// server when someone asks for it in Archivos (launchPresentWorker). It
// waits for a slot of the runner's shared quota like any other agent run,
// and holds the PR's presentation lock throughout, so two workers never
// present the same PR at once.
import { concurrencyFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { tryLockResource, unlockResource, withSlots } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { presentPr } from './present.js';
import type { PresentRequest } from './types.js';

const request = workerRequest<PresentRequest>();

async function main(): Promise<void> {
  const db = getDb();
  if (!db) throw new Error('presentar un pull request necesita la base de datos');
  await withProductRepo(request.repo, async () => {
    const resource = `present-pr-${request.pr}`;
    if (!(await tryLockResource(resource))) {
      log.info(`presentación pull request #${request.pr}: ya hay otra en curso`);
      return;
    }
    try {
      await withSlots('present-pr', concurrencyFor(), {}, () => presentPr(db, request), `presentación pull request #${request.pr}`);
    } finally {
      await unlockResource(resource);
    }
  });
}

runWorker(`present-worker pull request #${request.pr}`, main);
