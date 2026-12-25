// Reads what people asked on the merged pull requests of a repo (read.ts), in
// a process of its own: the tick launches it and goes on. It waits for a slot
// like any run, and one process per repo is enough. Nothing imports this
// file: read.ts names it.
import { concurrencyFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { tryLockResource, unlockResource, withSlots } from '@platform/locks/locks.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { readPending } from './read.js';

const { repo } = workerRequest<{ repo: string }>();

runWorker(`review-asks ${repo}`, () =>
  withProductRepo(repo, async () => {
    const resource = `review-asks-${repo}`;
    if (!(await tryLockResource(resource))) return;

    try {
      await withSlots('review-asks', concurrencyFor(), {}, () => readPending(getDb()), 'pedidos sobre lo mergeado');
    } finally {
      await unlockResource(resource);
    }
  }),
);
