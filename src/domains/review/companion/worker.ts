// Starts a PR companion's process (daemon.ts), as the runner's job for it
// (#898), and ends: the process is an app's (APP_PROCESS_ENV), which the
// runner's drain doesn't wait for. It lives while someone looks at the PR.
// Nothing imports this file: launch.ts names it by COMPANION_WORKER.
import { log } from '@platform/logger.js';
import { launchScript } from '@platform/workers/worker-launch.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { runWorker, workerRequest } from '@platform/workers/run.js';
import type { CompanionRequest } from './types.js';

const request = workerRequest<CompanionRequest>();

runWorker(`compañero #${request.pr}`, async () => {
  const pid = launchScript('domains/review/companion/daemon', [JSON.stringify(request)], { [APP_PROCESS_ENV]: '1' });
  if (!pid) throw new Error('el proceso del compañero no arrancó');
  log.info(`compañero ${request.repo}#${request.pr}: su proceso arrancó, pid ${pid}`);
});
