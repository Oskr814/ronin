// Starts the process of a person's session in a conversation (daemon.ts), as
// the runner's job for it (#1079), and ends: the process is an app's
// (APP_PROCESS_ENV), which the runner's drain doesn't wait for, so it can
// stay up waiting for the next message. A deploy takes it down: what it was
// answering goes back to the queue, and the tick wakes it again. Nothing
// imports this file: lifecycle.ts names it by CHAT_WORKER.
import { log } from '@platform/logger.js';
import { launchScript } from '@platform/workers/worker-launch.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { runWorker, workerRequest } from '@platform/workers/run.js';
import { CHAT_DAEMON } from './constants.js';
import type { ChatDaemonRequest } from './types.js';

const request = workerRequest<ChatDaemonRequest>();

runWorker(`chat ${request.conversation}`, async () => {
  const pid = launchScript(CHAT_DAEMON, [JSON.stringify(request)], { [APP_PROCESS_ENV]: '1' });
  if (!pid) throw new Error('el proceso del chat no arrancó');
  log.info(`chat ${request.conversation}: su proceso arrancó, pid ${pid}`);
});
