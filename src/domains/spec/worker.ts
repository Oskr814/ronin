// Starts a spec's process (daemon.ts), as the runner's job for it (#931),
// and ends: the process is an app's (APP_PROCESS_ENV), which the runner's
// drain doesn't wait for, so it can stay up waiting for the next message.
// A deploy takes it down: what it was answering goes back to the queue,
// and the tick wakes it again. Nothing imports this file: lifecycle.ts
// names it by SPEC_WORKER.
import { log } from '@platform/logger.js';
import { launchScript } from '@platform/workers/worker-launch.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { runWorker, workerRequest } from '@platform/workers/run.js';
import { SPEC_DAEMON } from './constants.js';
import type { SpecDaemonRequest } from './types.js';

const request = workerRequest<SpecDaemonRequest>();

runWorker(`spec ${request.session}`, async () => {
  const pid = launchScript(SPEC_DAEMON, [JSON.stringify(request)], { [APP_PROCESS_ENV]: '1' });
  if (!pid) throw new Error('el proceso del spec no arrancó');
  log.info(`spec ${request.session}: su proceso arrancó, pid ${pid}`);
});
