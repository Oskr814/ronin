// One /preview (or /preview stop, or an update to a new commit) in its own
// process — started by the tick or an event handler (see preview.ts's
// launchPreviewWorker), never inside them: bringing an app up takes minutes.
// Takes the request as a JSON argument, holds the PR's preview lock while it
// runs, and answers the comment that asked for it — or the PR, for an
// update nobody asked for. Asked from the tablero (#446), it answers in its
// command instead, and so do the updates of a preview asked from there.
import { commentOnSpecPr, getPrHead } from '@platform/github/github.js';
import { withCommands } from '@platform/commands/run-link.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import {
  acquirePreviewLock,
  releasePreviewLock,
  renderPreviewData,
  renderPreviewFailed,
  renderPreviewReady,
  renderPreviewStarting,
  renderPreviewUpdated,
  renderPreviewUpdateFailed,
  previewOrigin,
  readPreviewOf,
  resumePreview,
  startPreview,
  stopPreview,
  updatePreview,
  type PreviewResult,
  type PreviewWorkerRequest,
} from './preview.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { getDb } from '@platform/db/db.js';
import { createCommand, finishCommand, noteCommand, startCommand } from '@platform/commands/store.js';
import { install } from '@platform/config/reach.js';
import { getCommand } from '@platform/commands/store.js';
import { openSessionOf } from './live-edit/store.js';
import { toSession } from './live-edit/control.js';

const request = workerRequest<PreviewWorkerRequest>();

// The command it answers in: the one asked from the tablero, or, for an
// update of a preview asked from there, one of ronin's own made on its
// first answer.
let command: string | null = request.action !== 'update' ? (request.command ?? null) : null;
// What went wrong, if something did: how its command ends.
let failure: string | null = null;

async function reply(body: string, failed = false): Promise<void> {
  if (failed) failure = body;
  const db = getDb();
  try {
    // In personal mode (#596) every preview is the dashboard's: its updates
    // never go to the PR, whatever its state says.
    const fromTablero = install().ownAccount || (await previewOrigin(request.prNumber)) === 'tablero';
    if (request.action === 'update' && !command && fromTablero) {
      command = (await createCommand(db, { repo: request.repo, number: request.prNumber, kind: 'preview-update', requestedBy: config.githubLogin })).command.id;
      await startCommand(db, command);
    }
    if (command && db) await noteCommand(db, command, body);
    else if (request.action === 'update') await commentOnSpecPr(request.prNumber, body);
  } catch (error) {
    log.error(`preview pull request #${request.prNumber}: no se pudo responder`, error);
  }
}

// A push that lands while an update runs finds the lock taken: once this one
// is done, the PR's head is read again and one more pass catches up with
// it. Bounded, so a PR pushed to nonstop leaves the rest to the sweep.
const MAX_UPDATE_PASSES = 3;

async function update(): Promise<void> {
  for (let pass = 0; pass < MAX_UPDATE_PASSES; pass++) {
    const pr = await getPrHead(request.prNumber);
    if (pr.state !== 'OPEN' || pr.isCrossRepository) return;
    let outcome;
    try {
      outcome = await updatePreview(request.prNumber, pr);
    } catch (error) {
      log.error(`preview pull request #${request.prNumber}: no se pudo actualizar`, error);
      await reply(renderPreviewUpdateFailed(error as Error), true);
      return;
    }
    if (!outcome || outcome.kind === 'current') return;
    await reply(renderPreviewUpdated(outcome));
  }
}

async function run(): Promise<void> {
  if (request.action === 'update') {
    await update();
    return;
  }
  if (request.action === 'stop') {
    await reply((await stopPreview(request.prNumber)) ? '🛑 Bajé la preview de este pull request.' : 'Este pull request no tiene una preview levantada.');
    return;
  }
  const pr = await getPrHead(request.prNumber);
  if (pr.state !== 'OPEN') {
    await reply('Este pull request ya no está abierto, no levanto una preview.', true);
    return;
  }
  // Same rule as everywhere else in ronin: a fork's code never runs here.
  if (pr.isCrossRepository) {
    await reply('No levanto previews de pull requests que vienen de un fork: su código no corre en el runner.', true);
    return;
  }
  // A paused one comes back with its data (#898, part 4), unless what's
  // asked of it is different.
  const paused = await readPreviewOf(request.prNumber);
  const args = request.args?.trim() || undefined;
  if (paused?.status === 'paused' && (!args || args === paused.args)) {
    await reply(`⏳ Reanudando la preview con sus datos, en \`${pr.headRefOid.slice(0, 7)}\`. Te aviso aquí cuando esté.`);
    const resumed = await resumePreview(request.prNumber, pr);
    if (resumed) {
      await handOver(resumed);
      return;
    }
  }
  await reply(renderPreviewStarting(pr.headRefOid));
  await handOver(await startPreview(request.prNumber, pr, request.args, command ? { origin: 'tablero' } : {}));
}

// The URL first, as soon as the app is up (#898, part 5), and the data
// after, in a second answer: what was prepared, or, for a resumed preview,
// what was added for the new commits.
async function handOver(result: PreviewResult): Promise<void> {
  await reply(renderPreviewReady(result, config.githubLogin, config.previewTtlMinutes));
  if (!result.pendingData) return;

  const data = await result.pendingData();
  if (data) await reply(renderPreviewData(data, Boolean(result.data)));
}

// A live edit session holds the preview's lock while it's open (#752).
// Taking the preview down closes it first, as an administrator's close
// does: what's pending goes to its branch apart. Then it waits for the
// session to let go of the lock.
const LIVE_CLOSE_WAIT_MS = 3 * 60_000;
const LIVE_CLOSE_POLL_MS = 2_000;

async function closeLiveSession(): Promise<boolean> {
  const db = getDb();
  const session = await openSessionOf(db, request.repo, request.prNumber);
  if (!session) return false;

  const by = (command ? (await getCommand(db, command))?.requestedBy : null) ?? config.githubLogin;
  if (session.status === 'open') {
    const done = await toSession(session, 'close', { by });
    if (!done.ok) {
      log.error(`preview pull request #${request.prNumber}: no se pudo cerrar la sesión en vivo ${session.id}: ${done.error}`);
      return false;
    }
    log.info(`preview pull request #${request.prNumber}: ${by} la baja, se cierra la sesión en vivo ${session.id}`);
  }

  const deadline = Date.now() + LIVE_CLOSE_WAIT_MS;
  while (Date.now() < deadline) {
    if (await acquirePreviewLock(request.prNumber)) {
      await reply('Cerré la sesión en vivo que estaba abierta: lo pendiente quedó guardado en una rama aparte.');
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, LIVE_CLOSE_POLL_MS));
  }

  return false;
}

async function main(): Promise<void> {
  const db = getDb();
  if (command && db)
    await startCommand(db, command).catch((error) =>
      log.error(`preview pull request #${request.prNumber}: no se pudo marcar el comando ${command} como empezado`, error),
    );
  try {
    await withCommands(command ? [command] : [], () =>
      withProductRepo(request.repo, async () => {
        const locked = (await acquirePreviewLock(request.prNumber)) || (request.action === 'stop' && (await closeLiveSession()));
        if (!locked) {
          // The update that holds the lock reads the PR's head again before it
          // lets go (see update), so this commit isn't lost.
          if (request.action !== 'update')
            await reply('Ya estoy trabajando en la preview de este pull request. Espera a que termine y vuelve a pedirla.', true);
          return;
        }
        try {
          await run();
        } catch (error) {
          log.error(`preview pull request #${request.prNumber} falló`, error);
          await reply(renderPreviewFailed(error as Error), true);
        } finally {
          await releasePreviewLock(request.prNumber);
        }
      }),
    );
  } catch (error) {
    failure ??= (error as Error).message;
    throw error;
  } finally {
    if (command && db)
      await finishCommand(db, command, failure ? { error: failure } : {}).catch((error) =>
        log.error(`preview pull request #${request.prNumber}: no se pudo cerrar el comando ${command}`, error),
      );
  }
}

runWorker('preview-worker', main);
