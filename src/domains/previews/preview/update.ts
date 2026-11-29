import { normalize } from 'node:path';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { config } from '@platform/config/config.js';
import { fetchPrHead } from '@platform/git/worktree.js';
import type { PrHead } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import {
  APP_MANIFEST_FILE,
  appRerun,
  checkoutAgent,
  parseAppManifest,
  stepLabel,
  stepsToRerun,
  type AppDefinition,
  type AppSession,
  type AppStep,
} from '@domains/product-app/index.js';
import { resetCheckout } from './checkout.js';
import { completeData } from './data.js';
import { previewDirFor } from './dirs.js';
import { changedFiles, previewManifest } from './manifest.js';
import { startPreview } from './start.js';
import { previewManifestPath, readPreviewState, writePreviewState, type PreviewData, type PreviewResult, type PreviewState } from './state.js';

export type PreviewUpdate =
  // Already on the PR's head: nothing to do.
  | { kind: 'current' }
  // Same app, same stack, ports and data; `rerun` names the manifest steps
  // that ran again (none when the dev servers took the change on their own).
  // `data`: what was added for the new commits; `dataKept`: why what was
  // there still covers them (see completeData).
  | { kind: 'in-place'; from: string; sha: string; url: string; rerun: string[]; data?: PreviewData; dataKept?: string }
  // Brought up from scratch, like /preview, because of `reason`.
  | { kind: 'rebuilt'; from: string; reason: string; result: PreviewResult };

// Moves the checkout to the PR's head and works out which steps have to
// run again on the app that's up, or why it can't be done in place: the
// manifest the preview would use now isn't the one it came up with (the
// PR's or its base's, §12), a compose file of the app changed (appUp
// rendered it once, at boot), or no step of the app declares `rerunOn`
// (see domains/product-app/manifest.ts's stepsToRerun).
export async function planInPlaceUpdate(
  prNumber: number,
  state: Pick<PreviewState, 'sha' | 'appName'>,
  pr: Pick<PrHead, 'baseRefName' | 'headRefOid'>,
): Promise<{ app: AppDefinition; steps: AppStep[] } | { reason: string }> {
  const dir = previewDirFor(prNumber);
  await fetchPrHead(prNumber, pr.headRefOid);
  let changed: string[];
  try {
    changed = await changedFiles(state.sha, pr.headRefOid);
  } catch {
    return { reason: `no pude comparar \`${state.sha.slice(0, 7)}\` con \`${pr.headRefOid.slice(0, 7)}\`` };
  }
  await resetCheckout(dir, pr.headRefOid, await checkoutAgent(dir));
  const manifest = await previewManifest(pr);
  const used = await host()
    .fs.readFile(await previewManifestPath(dir), 'utf8')
    .catch(() => null);
  if (used === null) return { reason: `no sé con qué ${APP_MANIFEST_FILE} se levantó` };
  if (manifest !== used) return { reason: `cambió el ${APP_MANIFEST_FILE}` };
  const app = parseAppManifest(manifest).apps[state.appName];
  if (!app) return { reason: `el ${APP_MANIFEST_FILE} ya no define la aplicación "${state.appName}"` };
  if (app.compose?.files.some((file) => changed.includes(normalize(file)))) return { reason: 'cambió el compose de la aplicación' };
  const steps = stepsToRerun(app, changed);
  if (!steps) return { reason: `ningún paso del ${APP_MANIFEST_FILE} dice cuándo volver a correr (\`rerunOn\`)` };
  return { app, steps };
}

// A new commit on a PR whose preview is up (pull_request.synchronize, or
// the sweep noticing it): the preview moves to it in place when it can —
// the dev servers recompile on their own, and only the steps the change
// touches run again — and is brought up from scratch otherwise, or when a
// step fails. Null when the PR has no preview up.
export async function updatePreview(prNumber: number, pr: PrHead): Promise<PreviewUpdate | null> {
  const dir = previewDirFor(prNumber);
  const state = await readPreviewState(dir);
  if (!state) return null;
  const from = state.sha;
  if (from === pr.headRefOid) return { kind: 'current' };
  await writePreviewState(dir, { ...state, updating: true });
  const rebuild = async (reason: string): Promise<PreviewUpdate> => {
    log.info(`preview pull request #${prNumber}: reconstruyéndola de cero en ${pr.headRefOid.slice(0, 7)} (${reason})`);
    const result = await startPreview(prNumber, pr, state.args, {
      ...(state.startedAt ? { startedAt: state.startedAt } : {}),
      ...(state.origin ? { origin: state.origin } : {}),
    });
    return { kind: 'rebuilt', from, reason, result };
  };
  let plan: Awaited<ReturnType<typeof planInPlaceUpdate>>;
  try {
    plan = await planInPlaceUpdate(prNumber, state, pr);
  } catch (error) {
    return rebuild((error as Error).message.split('\n')[0].slice(0, 200));
  }
  if ('reason' in plan) return rebuild(plan.reason);
  let session: AppSession;
  try {
    session = await appRerun(dir, plan.app, plan.steps);
  } catch (error) {
    log.error(`preview pull request #${prNumber}: la actualización en el lugar falló`, error);
    return rebuild((error as Error).message.split('\n')[0].slice(0, 200));
  }
  const { updating: _, ...rest } = (await readPreviewState(dir)) ?? state;
  await writePreviewState(dir, { ...rest, sha: pr.headRefOid, updatedAt: new Date().toISOString() });
  log.info(`preview pull request #${prNumber}: actualizada en el lugar a ${pr.headRefOid.slice(0, 7)}`);
  const update: PreviewUpdate = { kind: 'in-place', from, sha: pr.headRefOid, url: state.url, rerun: plan.steps.map(stepLabel) };
  if (!config.previewPrepareData) return update;
  const completed = await withRunGroup(previewRunGroup(prNumber), () =>
    completeData({ prNumber, pr, session, from, ...(state.instruction ? { instruction: state.instruction } : {}) }),
  );
  if (!completed) return update;
  return 'data' in completed ? { ...update, data: completed.data } : { ...update, dataKept: completed.kept };
}
