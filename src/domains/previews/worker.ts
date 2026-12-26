// One /preview (or /preview stop, or an update to a new commit) in its own
// process — started by the tick or an event handler (see preview.ts's
// launchPreviewWorker), never inside them: bringing an app up takes minutes.
// Takes the request as a JSON argument, holds the PR's preview lock while it
// runs, and answers the comment that asked for it — or the PR, for an
// update nobody asked for. Asked from the tablero (#446), it answers in its
// command instead, and so do the updates of a preview asked from there.
import { withCommands } from '@platform/commands/run-link.js';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import {
  acquirePreviewLock,
  adjustPreviewData,
  alreadyUp,
  releasePreviewLock,
  renderDataAdjusted,
  renderPreviewAlreadyUp,
  renderPreviewData,
  renderPreviewFailed,
  renderPreviewReady,
  renderPreviewStarting,
  renderPreviewUpdated,
  renderPreviewUpdateFailed,
  renderPreviewVarsFailed,
  previewOrigin,
  readPreviewOf,
  reloadPreviewVars,
  resumePreview,
  startPreview,
  stopPreview,
  updatePreview,
  waitPreviewLock,
  type PreviewResult,
  type PreviewWorkerRequest,
} from './preview.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { getDb } from '@platform/db/db.js';
import { createCommand, endStage, finishCommand, noteCommand, startCommand, startStage } from '@platform/commands/store.js';
import { install } from '@platform/config/reach.js';
import { ensurePreviewChat } from './live-edit/launch.js';
import { commentOnPreviewChange, readPreviewChange } from './preview/change.js';
import { patchPreview } from './preview/state.js';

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
    else if (request.action === 'update') await commentOnPreviewChange(request.prNumber, body);
  } catch (error) {
    log.error(`preview pull request #${request.prNumber}: no se pudo responder`, error);
  }
}

// Each try at bringing the app up, on its command: what its run's transcript
// shows between its agents. Like an answer, one that can't be kept never
// fails the preview.
const stages = {
  start: async (text: string) => {
    if (command) await startStage(getDb(), command, { kind: 'app-up', text }).catch(notKept);
  },
  end: async (error?: string) => {
    if (command) await endStage(getDb(), command, error).catch(notKept);
  },
};
const notKept = (error: unknown) => log.error(`preview pull request #${request.prNumber}: no se pudo guardar cómo va`, error);

// A push that lands while an update runs finds the lock taken: once this one
// is done, the PR's head is read again and one more pass catches up with
// it. Bounded, so a PR pushed to nonstop leaves the rest to the sweep.
const MAX_UPDATE_PASSES = 3;

async function update(): Promise<void> {
  for (let pass = 0; pass < MAX_UPDATE_PASSES; pass++) {
    const pr = await readPreviewChange(request.prNumber);
    if (pr.state !== 'open' || pr.fromFork) return;
    let outcome;
    try {
      outcome = await updatePreview(request.prNumber, pr);
    } catch (error) {
      log.error(`preview pull request #${request.prNumber}: no se pudo actualizar`, error);
      await reply(renderPreviewUpdateFailed(error as Error), true);
      return;
    }
    if (!outcome || outcome.kind === 'current') return;
    const said = renderPreviewUpdated(outcome);
    if (said) await reply(said);
    // Held, it stays where it is: another pass would only say it again.
    if (outcome.kind === 'held') return;
  }
}

// The app again with its variables (#1162). One that fails stays where it
// is: giving them again, or bringing it up from scratch, is the person's.
async function vars(): Promise<void> {
  try {
    const done = await reloadPreviewVars(request.prNumber);
    await reply(
      done === null
        ? 'Las variables quedaron guardadas: se usan la próxima vez que se levante la preview.'
        : done
          ? '🔄 La preview se reinició con sus variables nuevas, en la misma URL y con los mismos datos.'
          : 'La preview ya tenía esas variables.',
    );
  } catch (error) {
    log.error(`preview pull request #${request.prNumber}: no se pudo reiniciar con sus variables`, error);
    await reply(renderPreviewVarsFailed(error as Error), true);
  }
}

// What someone asks of its data (#1073), on the app as it is.
async function adjustData(text: string): Promise<void> {
  const adjusted = await adjustPreviewData(request.prNumber, await readPreviewChange(request.prNumber), text);
  if (!adjusted) {
    await reply('La preview ya no está arriba: sus datos se ajustan cuando vuelva a estarlo.', true);
    return;
  }

  await reply(renderDataAdjusted(adjusted), 'error' in adjusted);
}

async function run(): Promise<void> {
  if (request.action === 'data') {
    await adjustData(request.text);
    return;
  }
  if (request.action === 'vars') {
    await vars();
    return;
  }
  if (request.action === 'update') {
    await update();
    return;
  }
  if (request.action === 'stop') {
    await reply((await stopPreview(request.prNumber)) ? '🛑 Bajé la preview de este pull request.' : 'Este pull request no tiene una preview levantada.');
    return;
  }
  const pr = await readPreviewChange(request.prNumber);
  if (pr.state !== 'open') {
    await reply('Este pull request ya no está abierto, no levanto una preview.', true);
    return;
  }
  // Same rule as everywhere else in ronin: a fork's code never runs here.
  if (pr.fromFork) {
    await reply('No levanto previews de pull requests que vienen de un fork: su código no corre en el runner.', true);
    return;
  }
  const current = await readPreviewOf(request.prNumber);
  const args = request.args?.trim() || undefined;
  // Up already, and nobody asked for a new base: its data stays (#1073).
  if (!request.fresh && alreadyUp(current, pr.headSha, args)) {
    await reply(renderPreviewAlreadyUp(current!));
    return;
  }

  // A paused one comes back with its data (#898, part 4), unless what's
  // asked of it is different.
  if (!request.fresh && current?.status === 'paused' && (!args || args === current.args)) {
    await reply(`⏳ Reanudando la preview con sus datos, en \`${pr.headSha.slice(0, 7)}\`. Te aviso aquí cuando esté.`);
    const resumed = await resumePreview(request.prNumber, pr);
    if (resumed) {
      await handOver(resumed);
      return;
    }
  }
  await reply(renderPreviewStarting(pr.headSha));
  await handOver(await startPreview(request.prNumber, pr, request.args, { stages, ...(command ? { origin: 'tablero' as const } : {}) }));
}

// The URL first, as soon as the app is up (#898, part 5), and the data
// after, in a second answer: what was prepared, or, for a resumed preview,
// what was added for the new commits.
async function handOver(result: PreviewResult): Promise<void> {
  await reply(renderPreviewReady(result, config.githubLogin, config.previewTtlMinutes));
  // Theirs from now on, whoever's it was (#1084).
  const by = request.action === 'up' ? request.by : undefined;
  if (by)
    await patchPreview(request.prNumber, { by }).catch((error) => log.error(`preview pull request #${request.prNumber}: no se guardó quién la levantó`, error));
  // With its chat (#898, part 6c); if it can't start now, the sweep tries.
  const db = getDb();
  if (db)
    await ensurePreviewChat(db, request.repo, request.prNumber, by).catch((error) =>
      log.error(`preview pull request #${request.prNumber}: no arrancó su chat`, error),
    );
  if (!result.pendingData) return;

  const data = await result.pendingData();
  if (data) await reply(renderPreviewData(data, Boolean(result.data)));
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
        // New variables wait for whoever has it: it may have read the ones
        // before. So does what's asked of the data, which isn't lost.
        const locked =
          request.action === 'vars' || request.action === 'data' ? await waitPreviewLock(request.prNumber) : await acquirePreviewLock(request.prNumber);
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
