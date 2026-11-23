// The periodic review of a repo (#739, domains/autonomy/improve.ts), as a job
// of its own: queued once a week per repo by the scheduler.
import { getDb } from '@platform/db/db.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { runImprove } from '@domains/autonomy/improve.js';
import { runAsJob } from './child.js';

runWorker('improve', async () => {
  const { repo } = workerRequest<{ repo: string }>();

  await runAsJob(async () => {
    const db = getDb();
    if (!db) throw new Error('DATABASE_URL no está seteado: las propuestas viven en Postgres');

    await withProductRepo(repo, () => runImprove(db));
  });
});
