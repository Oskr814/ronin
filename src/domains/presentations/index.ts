import { launchWorker } from '@platform/workers/worker-launch.js';
import { log } from '@platform/logger.js';
import type { PresentRequest } from './present.js';

export { codeRuns } from './transcript.js';
export { latestPresentation, requestPresentation, type PresentationRow } from './store.js';
export type { PresentRequest } from './present.js';

export function launchPresentWorker(request: PresentRequest): void {
  const pid = launchWorker('domains/presentations/worker', request);
  log.info(`presentación: worker lanzado para el PR #${request.pr} (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}
