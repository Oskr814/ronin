import { normalize } from 'node:path';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { config } from '@platform/config/config.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { APP_MANIFEST_FILE, parseAppManifest, stepsToRerun } from '@domains/runtime/manifest.js';
import { appRerun, stepLabel, stepsToResume, stepTimingsOf } from '@domains/runtime/app.js';
import type { AppDefinition, AppSession, AppStep } from '@domains/runtime/types.js';
import { previewCheckout } from './checkout.js';
import { completeData } from './data.js';
import { changedFiles, previewManifest } from './manifest.js';
import { servePort } from './publish.js';
import { makeRoom } from './room.js';
import { pausePreview, startPreview } from './start.js';
import { patchPreview, previewManifestPath, readPreviewOf, recordTimings } from './state.js';
import { readPreviewVars } from '@domains/runtime/preview-vars.js';
import type { DataTimings, PreviewData, PreviewResult, PreviewState, PreviewTimings, PreviewUpdate } from '../types.js';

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
  pr: Pick<PreviewChange, 'base' | 'headSha' | 'branch'>,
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
  const manifest = sha === state.sha ? used : await previewManifest({ ...pr, headSha: sha });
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
// preparation is on. Its timings go with the preview's, `began` being when
// the update or resume started; the log tells them all once it's done.
async function dataSince(prNumber: number, pr: PreviewChange, session: AppSession, state: PreviewState, from: string, began: number) {
  if (!config.previewPrepareData) {
    await recordTimings(prNumber, {}, true);
    return null;
  }

  const timings: DataTimings = {};
  const completed = await withRunGroup(previewRunGroup(prNumber), () =>
    completeData({ prNumber, pr, session, from, timings, ...(state.instruction ? { instruction: state.instruction } : {}) }),
  );
  await recordTimings(prNumber, { ...timings, ...(completed ? { dataMs: Date.now() - began } : {}) }, true);

  return completed;
}

// The timings of an update or resume that began at `began`, with the steps
// appRerun ran: until now, when the app answers again; how far they got,
// when one failed (`up` false).
const rerunTimings = (kind: PreviewTimings['kind'], began: number, steps: PreviewTimings['steps'] = [], up = true): PreviewTimings => ({
  kind,
  at: new Date(began).toISOString(),
  steps,
  ...(up ? { urlMs: Date.now() - began } : {}),
});

// A new commit on a PR whose preview is up (pull_request.synchronize, or
// the sweep noticing it). The preview runs from the PR's workshop, so the
// dev servers already show what's in it: following the PR is only running
// again the steps the commits touch (migrations, dependencies) and
// completing the data. It's never brought up from scratch on its own
// (#919): that would take its data and the session of whoever is trying
// it. When it can't follow in place (its manifest or compose changed, a
// step failed), it stays as it is and says why (`held`), until someone
// brings it up again from scratch or a later commit can be followed. Null
// when the PR has no preview up.
export async function updatePreview(prNumber: number, pr: PreviewChange): Promise<PreviewUpdate | null> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return null;

  const from = state.sha;
  if (from === pr.headSha) return { kind: 'current' };

  const began = Date.now();
  // `timings`: how far its steps got, when one failed.
  const hold = async (reason: string, timings?: PreviewTimings): Promise<PreviewUpdate> => {
    log.info(`preview pull request #${prNumber}: no sigue a ${pr.headSha.slice(0, 7)} en el lugar (${reason}), queda como está`);
    await patchPreview(prNumber, { held: { sha: pr.headSha, reason }, ...(timings ? { timings } : {}) });

    return { kind: 'held', from, sha: pr.headSha, reason };
  };
  let plan: Plan;
  try {
    plan = await planInPlaceUpdate(prNumber, state, pr);
  } catch (error) {
    return hold(firstLine(error));
  }
  if ('reason' in plan) return hold(plan.reason);

  // A run is working in the workshop, or the companion holds changes in it
  // that the dev servers already show: once they're pushed, the next update
  // moves it.
  if (plan.sha === from) {
    log.info(`preview pull request #${prNumber}: el taller está ocupado o tiene cambios sin subir, sigue después`);
    return { kind: 'current' };
  }

  let session: AppSession;
  try {
    session = await appRerun(state.dir, plan.app, plan.steps, (await readPreviewVars(prNumber)).vars);
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudieron volver a correr sus pasos`, error);
    const steps = stepTimingsOf(error);
    return hold(firstLine(error), steps ? rerunTimings('update', began, steps, false) : undefined);
  }
  await patchPreview(prNumber, { sha: plan.sha, updatedAt: new Date().toISOString(), timings: rerunTimings('update', began, session.steps) }, [
    'held',
    'crashed',
  ]);
  log.info(`preview pull request #${prNumber}: sigue en el lugar a ${plan.sha.slice(0, 7)}`);

  const update: PreviewUpdate = { kind: 'in-place', from, sha: plan.sha, url: state.url, rerun: plan.steps.map(stepLabel) };
  const completed = await dataSince(prNumber, pr, session, state, from, began);
  if (!completed) return update;

  return 'data' in completed ? { ...update, data: completed.data } : { ...update, dataKept: completed.kept };
}

// A paused preview back up (#898, part 4), at the PR's head: its stack
// starts again with the data it had, the steps the commits since touched
// run again, and the data is completed for them, after the URL is handed
// over (`pendingData`, #898 part 5). When it can't be done in place, it's
// brought up from scratch. Null when it wasn't paused.
export async function resumePreview(prNumber: number, pr: PreviewChange): Promise<PreviewResult | null> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'paused') return null;

  const began = Date.now();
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
  const { vars, version } = await readPreviewVars(prNumber);
  let session: AppSession;
  try {
    session = await appRerun(state.dir, plan.app, stepsToResume(plan.app, plan.steps), vars);
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo reanudar`, error);
    return rebuild(firstLine(error));
  }
  // Up before publishing: in personal mode the publisher opens the ports of
  // the previews up. If they can't be, it's paused again.
  await patchPreview(
    prNumber,
    { status: 'up', sha: plan.sha, varsVersion: version, startedAt: new Date().toISOString(), timings: rerunTimings('resume', began, session.steps) },
    ['pausedAt', 'pausedBy', 'crashed'],
  );
  try {
    for (const p of state.published ?? []) await servePort(p.public, p.local);
  } catch (error) {
    await pausePreview(prNumber, state.pausedBy ?? 'ttl');
    throw error;
  }
  log.info(`preview pull request #${prNumber}: reanudada en ${plan.sha.slice(0, 7)}`);

  const result: PreviewResult = { appName: state.appName, sha: plan.sha, url: state.url, users: state.users ?? [] };
  if (plan.sha === state.sha) {
    await recordTimings(prNumber, {}, true);
    return { ...result, ...(state.data ? { data: state.data } : {}) };
  }

  const pendingData = async (): Promise<PreviewData | undefined> => {
    const completed = await dataSince(prNumber, pr, session, state, state.sha, began);

    return completed && 'data' in completed ? completed.data : undefined;
  };

  if (!config.previewPrepareData) await recordTimings(prNumber, {}, true);

  return { ...result, ...(state.data ? { data: state.data } : {}), ...(config.previewPrepareData ? { pendingData } : {}) };
}

// The variables of a preview up changed (#1162): its compose stack and its
// processes start again with them, on the same ports and data. Nothing that
// runs once (migrations, seeds) runs again. False when the app already has
// them, and null when it isn't up: they go with it the next time.
export async function reloadPreviewVars(prNumber: number): Promise<boolean | null> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return null;

  const { vars, version } = await readPreviewVars(prNumber);
  if ((state.varsVersion ?? '') === version) return false;

  const used = await host().fs.readFile(await previewManifestPath(state.dir), 'utf8');
  const app = parseAppManifest(used).apps[state.appName];
  if (!app) throw new Error(`el ${APP_MANIFEST_FILE} ya no define la aplicación "${state.appName}"`);

  await appRerun(state.dir, app, stepsToResume(app, []), vars);
  await patchPreview(prNumber, { varsVersion: version }, ['crashed']);
  log.info(`preview pull request #${prNumber}: reiniciada con sus variables nuevas`);

  return true;
}
