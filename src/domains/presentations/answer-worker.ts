// One question about a PR's presentation answered by ronin (#479), in its
// own process: started by the server when someone asks it in Archivos. It
// waits for a slot like any other agent run.
import { concurrencyFor } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { withSlots } from '@platform/locks/locks.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { answerQuestion } from './answer.js';
import type { AnswerRequest } from './types.js';

const request = workerRequest<AnswerRequest>();

async function main(): Promise<void> {
  const db = getDb();
  if (!db) throw new Error('responder una pregunta necesita la base de datos');
  await withProductRepo(request.repo, () =>
    withSlots('present-answer', concurrencyFor(), {}, () => answerQuestion(db, request), `pregunta ${request.questionId}`),
  );
}

runWorker(`answer-worker ${request.questionId}`, main);
