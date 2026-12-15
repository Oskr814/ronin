// One /resolve-conflicts in its own process — started by the tick (see
// conflicts.ts's launchConflictsWorker), never inside it: an agent resolving
// conflicts and running tests takes minutes. Takes the request as a JSON
// argument, holds the PR's lock while it runs, and answers its command,
// asked from the tablero (#446).
import { commentOnPr, prsStackedOn, readPrHead } from '@domains/model/repo-code.js';
import { withCommands } from '@platform/commands/run-link.js';
import { log } from '@platform/logger.js';
import {
  acquireConflictsLock,
  releaseConflictsLock,
  renderConflictsFailed,
  renderConflictsOutcome,
  renderConflictsStacked,
  renderConflictsStarting,
  resolveConflicts,
} from './conflicts.js';
import type { ConflictsWorkerRequest } from './types.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { answerer } from '@platform/commands/answer.js';

const request = workerRequest<ConflictsWorkerRequest>();

// Without a command (the base a work was delegated on landed, #1040), on the pull request.
const answer = answerer(
  request.command,
  (body) => (request.landed ? commentOnPr(request.prNumber, body, 'conflicts') : Promise.resolve()),
  `conflictos pull request #${request.prNumber}`,
);
const reply = (body: string, failed = false) => answer.say(body, failed);

async function run(): Promise<void> {
  const pr = await readPrHead(request.prNumber);
  if (pr.state !== 'OPEN') {
    await reply('Este pull request ya no está abierto, no resuelvo sus conflictos.', true);
    return;
  }
  // A fork's branch isn't ronin's to push to, and its code never runs here.
  if (pr.isCrossRepository) {
    await reply('No resuelvo conflictos de pull requests que vienen de un fork: no puedo subir a su rama.', true);
    return;
  }
  const stacked = await prsStackedOn(pr.headRefName);
  if (stacked.length > 0) {
    await reply(renderConflictsStacked(stacked), true);
    return;
  }
  await reply(renderConflictsStarting(pr.baseRefName, request.landed?.branch));
  const outcome = await resolveConflicts(request.prNumber, pr, request.landed?.fork ? { upstream: request.landed.fork } : {});
  log.info(`conflictos pull request #${request.prNumber}: ${outcome.kind}`);
  await reply(renderConflictsOutcome(outcome), outcome.kind === 'branch-moved' || outcome.kind === 'unresolved');
}

async function main(): Promise<void> {
  await answer.start();
  try {
    await withCommands(request.command ? [request.command] : [], () =>
      withProductRepo(request.repo, async () => {
        if (!(await acquireConflictsLock(request.prNumber))) {
          await reply('Ya estoy resolviendo los conflictos de este pull request. Espera a que termine.', true);
          return;
        }
        try {
          await run();
        } catch (error) {
          log.error(`conflictos pull request #${request.prNumber} falló`, error);
          await reply(renderConflictsFailed(error as Error), true);
        } finally {
          await releaseConflictsLock(request.prNumber);
        }
      }),
    );
  } finally {
    await answer.done();
  }
}

runWorker('conflicts-worker', main);
