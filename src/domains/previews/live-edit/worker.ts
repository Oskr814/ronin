// Starts a preview's chat process (daemon.ts), as the runner's job for it
// (#752, #898), and ends: the chat's process is an app's process
// (APP_PROCESS_ENV), which the runner's drain doesn't wait for — it lives
// as long as the preview, like its dev servers. Nothing imports this file:
// it runs as soon as it loads (launch.ts names it by LIVE_WORKER, in
// store.ts).
import { log } from '@platform/logger.js';
import { launchScript } from '@platform/workers/worker-launch.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { runWorker, workerRequest } from '@platform/workers/run.js';
import type { LiveDaemonRequest } from './types.js';

const request = workerRequest<LiveDaemonRequest>();

runWorker(`live-edit #${request.prNumber}`, async () => {
  const pid = launchScript('domains/previews/live-edit/daemon', [JSON.stringify(request)], { [APP_PROCESS_ENV]: '1' });
  if (!pid) throw new Error('el proceso del chat no arrancó');
  log.info(`chat de la preview #${request.prNumber}: su proceso arrancó, pid ${pid}`);
});
