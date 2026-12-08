import { normalize } from 'node:path';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { config } from '@platform/config/config.js';
import type { PrHead } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { APP_MANIFEST_FILE, parseAppManifest, stepsToRerun } from '@domains/runtime/manifest.js';
import { appRerun, stepLabel, stepsToResume } from '@domains/runtime/app.js';
import type { AppDefinition, AppSession, AppStep } from '@domains/runtime/types.js';
import { previewCheckout } from './checkout.js';
import { completeData } from './data.js';
import { changedFiles, previewManifest } from './manifest.js';
import { servePort } from './publish.js';
import { makeRoom } from './room.js';
import { pausePreview, startPreview, withData } from './start.js';
import { patchPreview, previewManifestPath, readPreviewOf } from './state.js';
import type { PreviewData, PreviewResult, PreviewState, PreviewUpdate } from '../types.js';

type Plan = { app: AppDefinition; steps: AppStep[]; sha: string } | { reason: string };

// Brings the PR's workshop to its head and works out which steps have to
// run again on the app, or why it can't be done in place: the manifest the
// preview would use now isn't the one it came up with (the PR's or its
// base's, §12), a compose file of the app changed (appUp rendered it once,
// at boot), or no step of the app declares `rerunOn` (see
// domains/runtime/manifest.ts's stepsToRerun). While a run works in the
// workshop it stays where it is: `sha` is the preview's own.
export async function planInPlaceUpdate(
  prNumber: number,
  state: Pick<PreviewState, 'sha' | 'appName' | 'dir'>,
  pr: Pick<PrHead, 'baseRefName' | 'headRefOid' | 'headRefName'>,
): Promise<Plan> {
  const checkout = await previewCheckout(prNumber, pr);
  const sha = checkout.moved ? checkout.sha : state.sha;
  let changed: string[] = [];
  if (sha !== state.sha)
    try {
      changed = await changedFiles(state.sha, sha);
    } catch {
      return { reason: `no pude comparar \`${state.sha.slice(0, 7)}\` con \`${sha.slice(0, 7)}\`` };
    }

  const used = await host()
    .fs.readFile(await previewManifestPath(state.dir), 'utf8')
    .catch(() => null);
  if (used === null) return { reason: `no sé con qué ${APP_MANIFEST_FILE} se levantó` };

  // Still where it came up (a run works in the workshop, or the companion
  // holds changes not pushed yet): the manifest is the one it used. Its
  // commit may live only in the workshop, so the shared repo can't read it.
  const manifest = sha === state.sha ? used : await previewManifest({ ...pr, headRefOid: sha });
  if (manifest !== used) return { reason: `cambió el ${APP_MANIFEST_FILE}` };

  const app = parseAppManifest(manifest).apps[state.appName];
  if (!app) return { reason: `el ${APP_MANIFEST_FILE} ya no define la aplicación "${state.appName}"` };
  if (app.compose?.files.some((file) => changed.includes(normalize(file)))) return { reason: 'cambió el compose de la aplicación' };

  const steps = changed.length === 0 ? [] : stepsToRerun(app, changed);
  if (!steps) return { reason: `ningún paso del ${APP_MANIFEST_FILE} dice cuándo volver a correr (\`rerunOn\`)` };

  return { app, steps, sha };
}

const firstLine = (error: unknown) => (error as Error).message.split('\n')[0].slice(0, 200);

// What the commits since `from` need of the data (completeData), when a
// preparation is on.
async function dataSince(prNumber: number, pr: PrHead, session: AppSession, state: PreviewState, from: string) {
  if (!config.previewPrepareData) return null;

  return withRunGroup(previewRunGroup(prNumber), () =>
    completeData({ prNumber, pr, session, from, ...(state.instruction ? { instruction: state.instruction } : {}) }),
  );
}

// A new commit on a PR whose preview is up (pull_request.synchronize, or
// the sweep noticing it): the preview moves to it in place when it can
// (the dev servers recompile on their own, and only the steps the change
// touches run again) and is brought up from scratch otherwise, or when a
// step fails. Null when the PR has no preview up.
export async function updatePreview(prNumber: number, pr: PrHead): Promise<PreviewUpdate | null> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return null;

  const from = state.sha;
  if (from === pr.headRefOid) return { kind: 'current' };

  const rebuild = async (reason: string): Promise<PreviewUpdate> => {
    await patchPreview(prNumber, { updating: true });
    log.info(`preview pull request #${prNumber}: reconstruyéndola de cero en ${pr.headRefOid.slice(0, 7)} (${reason})`);
    const result = await startPreview(prNumber, pr, state.args, {
      ...(state.startedAt ? { startedAt: state.startedAt } : {}),
      ...(state.origin ? { origin: state.origin } : {}),
    });
    return { kind: 'rebuilt', from, reason, result: await withData(result) };
  };
  let plan: Plan;
  try {
    plan = await planInPlaceUpdate(prNumber, state, pr);
  } catch (error) {
    return rebuild(firstLine(error));
  }
  if ('reason' in plan) return rebuild(plan.reason);

  // A run is working in the workshop, or the companion holds changes in it
  // that the dev servers already show: once they're pushed, the next update
  // moves it. Nothing changes meanwhile, nor says it's updating.
  if (plan.sha === from) {
    log.info(`preview pull request #${prNumber}: el taller está ocupado o tiene cambios sin subir, se actualiza después`);
    return { kind: 'current' };
  }

  await patchPreview(prNumber, { updating: true });
  let session: AppSession;
  try {
    session = await appRerun(state.dir, plan.app, plan.steps);
  } catch (error) {
    log.error(`preview pull request #${prNumber}: la actualización en el lugar falló`, error);
    return rebuild(firstLine(error));
  }
  await patchPreview(prNumber, { sha: plan.sha, updatedAt: new Date().toISOString() }, ['updating']);
  log.info(`preview pull request #${prNumber}: actualizada en el lugar a ${plan.sha.slice(0, 7)}`);

  const update: PreviewUpdate = { kind: 'in-place', from, sha: plan.sha, url: state.url, rerun: plan.steps.map(stepLabel) };
  const completed = await dataSince(prNumber, pr, session, state, from);
  if (!completed) return update;

  return 'data' in completed ? { ...update, data: completed.data } : { ...update, dataKept: completed.kept };
}

// A paused preview back up (#898, part 4), at the PR's head: its stack
// starts again with the data it had, the steps the commits since touched
// run again, and the data is completed for them, after the URL is handed
// over (`pendingData`, #898 part 5). When it can't be done in place, it's
// brought up from scratch. Null when it wasn't paused.
export async function resumePreview(prNumber: number, pr: PrHead): Promise<PreviewResult | null> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'paused') return null;

  const rebuild = (reason: string) => {
    log.info(`preview pull request #${prNumber}: no se puede reanudar (${reason}), se levanta de cero`);
    return startPreview(prNumber, pr, state.args, state.origin ? { origin: state.origin } : {});
  };
  let plan: Plan;
  try {
    plan = await planInPlaceUpdate(prNumber, state, pr);
  } catch (error) {
    return rebuild(firstLine(error));
  }
  if ('reason' in plan) return rebuild(plan.reason);

  await makeRoom(prNumber);
  let session: AppSession;
  try {
    session = await appRerun(state.dir, plan.app, stepsToResume(plan.app, plan.steps));
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo reanudar`, error);
    return rebuild(firstLine(error));
  }
  // Up before publishing: in personal mode the publisher opens the ports of
  // the previews up. If they can't be, it's paused again.
  await patchPreview(prNumber, { status: 'up', sha: plan.sha, startedAt: new Date().toISOString() }, ['pausedAt', 'pausedBy']);
  try {
    for (const p of state.published ?? []) await servePort(p.public, p.local);
  } catch (error) {
    await pausePreview(prNumber, state.pausedBy ?? 'ttl');
    throw error;
  }
  log.info(`preview pull request #${prNumber}: reanudada en ${plan.sha.slice(0, 7)}`);

  const result: PreviewResult = { appName: state.appName, sha: plan.sha, url: state.url, users: state.users ?? [] };
  if (plan.sha === state.sha) return { ...result, ...(state.data ? { data: state.data } : {}) };

  const pendingData = async (): Promise<PreviewData | undefined> => {
    const completed = await dataSince(prNumber, pr, session, state, state.sha);

    return completed && 'data' in completed ? completed.data : undefined;
  };

  return { ...result, ...(state.data ? { data: state.data } : {}), ...(config.previewPrepareData ? { pendingData } : {}) };
}
