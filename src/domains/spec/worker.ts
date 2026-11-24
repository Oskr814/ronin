// Starts a spec's conversation's process (daemon.ts), as the runner's job
// for it (#772), and ends: the conversation's process is an app's process
// (APP_PROCESS_ENV), which the runner's drain doesn't wait for. For a
// session already closed with no process left, it takes its things down
// instead. Nothing imports this file: it runs as soon as it loads
// (lifecycle.ts names it by SPEC_WORKER, in store.ts).
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { launchScript } from '@platform/workers/worker-launch.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import type { SpecDaemonRequest } from './daemon.js';
import { getSession } from './store.js';
import { cleanUp } from './cleanup.js';

const request = workerRequest<SpecDaemonRequest>();

runWorker(`spec ${request.session}`, async () => {
  const db = getDb();
  const session = db ? await getSession(db, request.session) : null;
  if (!session || session.status === 'closed') {
    await withProductRepo(request.repo, () => cleanUp(request.session));
    return;
  }

  const pid = launchScript('domains/spec/daemon', [JSON.stringify(request)], { [APP_PROCESS_ENV]: '1' });
  if (!pid) throw new Error('el proceso del spec no arrancó');
  log.info(`spec ${session.issueKey}: su proceso arrancó, pid ${pid}`);
});
