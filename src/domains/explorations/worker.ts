// One exploration run in its own process — started by the tick (see
// domains/explorations/flow.ts's launchExploreWorker), never inside it. Takes the
// request as a JSON argument, holds the per-repo exploration lock while it
// runs, and answers the /explore comment that asked for it, if any. The
// same process redoes the after images reviewers asked for, which also need
// the app up.
import { replyToAsker } from '@platform/commands/mentions.js';
import { withCommands } from '@platform/commands/run-link.js';
import { log } from '@platform/logger.js';
import { issueRef } from './memory.js';
import {
  acquireExploreLock,
  exploreAndPublish,
  issueFocus,
  triggerAsker,
  reactToTrigger,
  redoAndPublish,
  releaseExploreLock,
  renderRunReply,
  type ExploreWorkerRequest,
} from './flow.js';
import { finishRunRecord, startRunRecord } from './run-log.js';
import type { ExplorationRunRecord, ExplorationTrigger } from './types.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';

const request = workerRequest<ExploreWorkerRequest>();

// Who asked for it, for the dashboard's record of the run (run-log.ts).
function triggerOf(r: ExploreWorkerRequest): ExplorationTrigger {
  if (r.trigger?.work) return { kind: 'work', key: r.trigger.work.key };
  if (r.trigger?.issueNumber) return { kind: 'issue', issueNumber: r.trigger.issueNumber };
  if (r.by) return { kind: 'manual', by: r.by };
  return r.until ? { kind: 'noche' } : { kind: 'manual' };
}

async function main(): Promise<void> {
  await withCommands(request.trigger?.commands ?? [], () =>
    withProductRepo(request.repo, async () => {
      if (!(await acquireExploreLock())) {
        log.info(`exploración ${request.appName}: ya hay otra corrida en este repositorio, no arranco`);
        return;
      }
      if (request.redo) {
        try {
          await redoAndPublish(request.redo);
        } catch (error) {
          log.error(`exploración: rehacer los después del pull request #${request.redo.prNumber} falló`, error);
        } finally {
          await releaseExploreLock();
        }
        return;
      }
      // The record is a convenience for the dashboard: failing to write it never stops the run.
      const record: ExplorationRunRecord | null = await startRunRecord({
        repo: request.repo,
        app: request.appName,
        trigger: triggerOf(request),
        ...(request.maxFunctions ? { maxFunctions: request.maxFunctions } : {}),
        ...(request.until ? { until: request.until } : {}),
      }).catch((error) => {
        log.error(`exploración ${request.appName}: no se pudo registrar la corrida`, error);
        return null;
      });
      // Answering the /explore comment can fail after the run was published: that run still ended well.
      let published = false;
      // Why it failed, for the command asked from the tablero (#446).
      let failed: string | undefined;
      try {
        // An /explore's focus is what its issue asks for (#376), if it asks anything.
        const focus = request.focus ?? (request.trigger ? await issueFocus(request.trigger) : undefined);
        if (focus)
          log.info(
            `exploración ${request.appName}: con foco${focus.issue ? ` en el pedido de ${issueRef(focus.issue)}` : ''}${focus.functions?.length ? ` en ${focus.functions.join(', ')}` : ''}`,
          );
        const run = await exploreAndPublish({
          appName: request.appName,
          ...(request.maxFunctions ? { maxFunctions: request.maxFunctions } : {}),
          ...(focus ? { focus } : {}),
          ...(request.until ? { shouldContinue: () => Date.now() < Date.parse(request.until!) } : {}),
        });
        log.info(`exploración ${request.appName}: corrida ${run.summary.runId} publicada en el pull request #${run.prNumber}`);
        published = true;
        if (record)
          await finishRunRecord(record, { summary: run.summary, prNumber: run.prNumber }).catch((error) =>
            log.error('exploración: no se pudo cerrar el registro de la corrida', error),
          );
        if (request.trigger) {
          await replyToAsker(request.trigger.issueNumber ?? 0, triggerAsker(request.trigger), renderRunReply(request.appName, run));
        }
      } catch (error) {
        log.error(`exploración ${request.appName} falló`, error);
        if (record && !published)
          await finishRunRecord(record, { error: error as Error }).catch((e) => log.error('exploración: no se pudo cerrar el registro de la corrida', e));
        if (request.trigger) {
          failed = (error as Error).message.split('\n')[0].slice(0, 200);
          await replyToAsker(
            request.trigger.issueNumber ?? 0,
            triggerAsker(request.trigger),
            `No pude completar la exploración de \`${request.appName}\`: ${(error as Error).message.split('\n')[0].slice(0, 300)}. El detalle está en el log del runner.`,
          ).catch(() => {});
        }
      } finally {
        // Reacted to on success and failure alike: a failed run is answered,
        // not retried every tick at the cost of another hour of agent time.
        await reactToTrigger(request.trigger, failed);
        await releaseExploreLock();
      }
    }),
  );
}

runWorker('explore-worker', main);
