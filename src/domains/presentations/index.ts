import { launchWorker } from '@platform/workers/worker-launch.js';
import { log } from '@platform/logger.js';
import type { PresentRequest, AnswerRequest } from './types.js';

export { codeRuns } from './transcript.js';
export { latestPresentation, requestPresentation } from './store.js';
export type { PresentationRow } from './types.js';
export type { PresentRequest } from './types.js';
export { askQuestion, listQuestions, listReviewed, MAX_QUESTION, setReviewed } from './questions.js';
export type { AskedQuestion } from './types.js';
export { getPresentation } from './store.js';

export function launchPresentWorker(request: PresentRequest): void {
  const pid = launchWorker('domains/presentations/worker', request);
  log.info(`presentación: worker lanzado para el pull request #${request.pr} (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}

export function launchAnswerWorker(request: AnswerRequest): void {
  const pid = launchWorker('domains/presentations/answer-worker', request);
  log.info(`presentación: worker lanzado para la pregunta ${request.questionId} (${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}
