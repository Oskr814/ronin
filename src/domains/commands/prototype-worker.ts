// One issue prototype in its own process — started by the tick (see
// tick.ts's launchPrototypeCandidate), never inside it: bringing an app up
// and drawing the after takes many minutes. Takes the request as a JSON
// argument, waits for the per-repo prototype lock (shared with the portal's)
// and answers on the issue: the comment that asked, or a comment of its own
// when it was asked from the tablero (#446), whose command gets the same.
import { commentOnIssue, replyToComment } from '@platform/github/github.js';
import { withCommands } from '@platform/commands/run-link.js';
import { finishCommand, getCommand, noteCommand } from '@platform/commands/store.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { releasePrototypeLock, waitForPrototypeLock } from '../portal/app-run.js';
import { renderPrototypeComment, renderPrototypeFailed, runIssuePrototype } from './prototype.js';
import type { PrototypeWorkerRequest } from './types.js';

const request = workerRequest<PrototypeWorkerRequest>();
const commands = (request.trigger.commands ?? []).map(String);
const tag = `prototipo issue #${request.issueNumber}`;

// On the issue: under the comment that asked, or on its own. A failure asked
// only from the tablero is said there, not on the issue.
async function answerIssue(body: string, failed: boolean): Promise<void> {
  const comment = request.trigger.commentIds[0];
  if (comment !== undefined) await replyToComment(request.issueNumber, { id: comment, kind: 'issue' }, body);
  else if (!failed) await commentOnIssue(request.issueNumber, body);
}

async function answerCommands(body: string, error?: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  for (const id of commands) {
    await noteCommand(db, id, body).catch((e) => log.error(`${tag}: no se pudo responder el pedido ${id}`, e));
    await finishCommand(db, id, error ? { error } : {}).catch((e) => log.error(`${tag}: no se pudo cerrar el pedido ${id}`, e));
  }
}

// Who asked from the tablero, for the comment ronin writes in their place.
async function asker(): Promise<string | undefined> {
  const db = getDb();
  if (!db || !commands.length || request.trigger.commentIds.length) return undefined;
  return (await getCommand(db, commands[0]))?.requestedBy;
}

async function main(): Promise<void> {
  await withCommands(commands, () =>
    withProductRepo(request.repo, async () => {
      if (!(await waitForPrototypeLock())) {
        const body = renderPrototypeFailed(
          request.appName,
          'llevo horas esperando que termine otro prototipo en este repositorio. Vuelve a pedirlo más tarde.',
        );
        await answerIssue(body, true).catch((e) => log.error(`${tag}: no se pudo responder`, e));
        await answerCommands(body, 'esperó demasiado su turno');
        return;
      }
      let body: string;
      let error: string | undefined;
      try {
        body = renderPrototypeComment(await runIssuePrototype(request), config.githubLogin, await asker());
        log.info(`${tag}: listo`);
      } catch (e) {
        log.error(`${tag} falló`, e);
        error = (e as Error).message.split('\n')[0].slice(0, 200);
        body = renderPrototypeFailed(request.appName, (e as Error).message);
      } finally {
        await releasePrototypeLock();
      }
      await answerIssue(body, Boolean(error)).catch((e) => log.error(`${tag}: no se pudo responder en el issue`, e));
      await answerCommands(body, error);
    }),
  );
}

runWorker('prototype-worker', main);
