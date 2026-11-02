// A pass of the import to ronin's own model for one repo (#501,
// domains/model/), as a job of its own: queued every hour by the scheduler
// for the repos with `"model": { "import": true }`, one at a time.
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { runWorker, workerRequest } from '@platform/workers/run.js';
import { runModelImport } from '@domains/model/run.js';
import { summaryLine } from '@domains/model/summary.js';
import { runAsJob } from './child.js';

runWorker('model-import', async () => {
  const { repo } = workerRequest<{ repo: string }>();

  await runAsJob(async () => {
    const db = getDb();
    if (!db) throw new Error('DATABASE_URL no está seteado: el modelo vive en Postgres');

    log.info(`modelo: ${summaryLine(await runModelImport(db, { repo }))}`);
  });
});
