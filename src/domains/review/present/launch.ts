import { launchWorker } from '@platform/workers/worker-launch.js';
import { log } from '@platform/logger.js';
import type { PresentRequest, AnswerRequest } from './types.js';

// The workers of a presentation: the walk of a pull request, and the answer
// to a question asked on it.
export function launchPresentWorker(request: PresentRequest): void {
  const pid = launchWorker('domains/review/present/worker', request);
  log.info(`presentación: worker lanzado para el pull request #${request.pr} (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}

export function launchAnswerWorker(request: AnswerRequest): void {
  const pid = launchWorker('domains/review/present/answer-worker', request);
  log.info(`presentación: worker lanzado para la pregunta ${request.questionId} (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}
