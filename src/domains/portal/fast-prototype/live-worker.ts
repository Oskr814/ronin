// Starts the process that makes what's asked live over a request's
// prototype (live-daemon.ts), as the runner's job for it, and ends: the
// process is an app's (APP_PROCESS_ENV), which the runner's drain doesn't
// wait for, as a spec's (domains/spec/worker.ts). Nothing imports this
// file: live.ts names it by LIVE_WORKER.
import { log } from '@platform/logger.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { runWorker, workerRequest } from '@platform/workers/run.js';
import { launchScript } from '@platform/workers/worker-launch.js';
import { LIVE_DAEMON } from './live.js';

const request = workerRequest<{ number: number }>();

runWorker(`prototipo del pedido P-${request.number}`, async () => {
  const pid = launchScript(LIVE_DAEMON, [JSON.stringify(request)], { [APP_PROCESS_ENV]: '1' });
  if (!pid) throw new Error('el proceso del prototipo no arrancó');
  log.info(`portal: el proceso del prototipo del pedido P-${request.number} arrancó, pid ${pid}`);
});
