import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { config } from '@platform/config/config.js';
import type { PrHead } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appDown, appUp, checkoutAgent, removeAppCheckout } from '@domains/product-app/runtime.js';
import { appsTouched, parseAppManifest, publicUrl } from '@domains/product-app/manifest.js';
import type { AppSession } from '@domains/product-app/types.js';
import { parsePortRange } from '../reservations.js';
import { ensurePreviewWorktree } from './checkout.js';
import { prepareData } from './data.js';
import { previewDirFor } from './dirs.js';
import { prFiles, previewManifest, previewPorts, resolvePreviewArgs, undeclaredAppFolders } from './manifest.js';
import { previewHost, servePort, unservePort } from './publish.js';
import { untouchedAppNote } from './replies.js';
import { markPrepared, previewManifestPath, previewStatePath, readPreviewState, reservations, slotKey, writePreviewState } from './state.js';
import type { PreviewResult, PreviewState } from '../types.js';

// Unpublishes and stops whatever preview `dir` has up, keeping the worktree.
// Never throws, like appDown.
async function takeDownPreviewApp(dir: string): Promise<void> {
  const state = await readPreviewState(dir);
  const published = state?.published?.map((p) => p.public) ?? state?.ports ?? [];
  for (const port of published) await unservePort(port);
  await appDown(dir);
  await reservations().releasePorts(dir);
  await host().fs.rm(await previewStatePath(dir), { force: true });
  await host().fs.rm(await previewManifestPath(dir), { force: true });
}

// `startedAt`: when the preview first came up, for a rebuild that an update
// fell back to — the TTL keeps counting from there.
export async function startPreview(prNumber: number, pr: PrHead, args?: string, opts: { startedAt?: string; origin?: 'tablero' } = {}): Promise<PreviewResult> {
  const { publicHost, publicScheme } = await previewHost();
  const sha = pr.headRefOid;
  const existing = previewDirFor(prNumber);
  if (await host().fs.exists(existing)) await takeDownPreviewApp(existing);
  const dir = await ensurePreviewWorktree(prNumber, sha);
  const manifest = await previewManifest(pr);
  const { apps } = parseAppManifest(manifest);
  const files = await prFiles(pr);
  const touched = appsTouched(apps, files);
  const { appName, instruction, implicit } = resolvePreviewArgs(args, Object.keys(apps), touched, await undeclaredAppFolders(dir, apps));
  // Only when there's a diff to go by: a PR whose files can't be compared
  // says nothing about which app it is.
  const note = implicit && files.length > 0 ? untouchedAppNote(appName, apps[appName].path) : undefined;
  // Checked before anything starts: a preview is a whole stack, and this
  // host runs a handful at most. A second /preview on the same PR keeps its
  // slot.
  const owner = { dir, prNumber };
  const slot = await reservations().acquireSlot(slotKey(), config.previewMaxPerRepo, owner);
  if (!slot.ok) {
    // Nothing of this PR is running: don't leave its checkout behind until
    // the PR closes.
    await removeAppCheckout(dir, 'startPreview');
    const holders = slot.holders.map((n) => `#${n}`).join(', ');
    const max = config.previewMaxPerRepo;
    throw new Error(
      `ya hay ${max} ${max === 1 ? 'preview activa' : 'previews activas'} en este repositorio (${holders}). Se puede bajar una con \`/preview stop\` en su pull request, o esperar a que se mergee o se cierre`,
    );
  }
  const range = parsePortRange(config.previewPortRange);
  const publicPort = () => reservations().allocatePort(range, owner);
  let session: AppSession;
  try {
    // appUp tears down what it started if it fails.
    const as = await checkoutAgent(dir);
    session = await appUp(dir, appName, { instance: `pr-${prNumber}`, publicHost, publicScheme, publicPort, manifest, ...(as ? { as } : {}) });
  } catch (error) {
    await reservations().releasePorts(dir);
    await reservations().releaseSlots(dir);
    throw error;
  }
  let result: PreviewResult;
  try {
    const locals = previewPorts(session);
    const publicPorts = (session.ctx.publicPorts ??= {});
    for (const local of locals) publicPorts[String(local)] ??= await publicPort();
    const published = locals.map((local) => ({ public: publicPorts[String(local)], local }));
    const url = publicUrl(locals[0], session.ctx);
    // Written before publishing, so a failure halfway still knows which
    // ports to unpublish.
    const state: PreviewState = {
      prNumber,
      appName,
      sha,
      url,
      published,
      startedAt: opts.startedAt ?? new Date().toISOString(),
      ...(args?.trim() ? { args: args.trim() } : {}),
      ...(instruction ? { instruction } : {}),
      ...(config.previewPrepareData ? { preparing: true } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      users: session.app.users.map(({ role, username, password }) => ({ role, username, password })),
    };
    await writePreviewState(dir, state);
    await host().fs.writeFile(await previewManifestPath(dir), manifest);
    for (const p of published) await servePort(p.public, p.local);
    log.info(`preview pull request #${prNumber}: ${appName} arriba en ${url}`);
    result = { appName, sha, url, users: session.app.users, ...(note ? { note } : {}) };
  } catch (error) {
    await takeDownPreviewApp(dir);
    await reservations().releaseSlots(dir);
    throw error;
  }
  if (!config.previewPrepareData) return result;
  // Its agents are one run on the dashboard: the preview (run-group.ts).
  const data = await withRunGroup(previewRunGroup(prNumber), () => prepareData({ prNumber, pr, session, ...(instruction ? { instruction } : {}) }));
  await markPrepared(dir, data);
  return { ...result, data };
}

// Unpublishes, stops and deletes the PR's preview. False when there was none.
export async function stopPreview(prNumber: number): Promise<boolean> {
  const dir = previewDirFor(prNumber);
  if (!(await host().fs.exists(dir))) return false;
  await takeDownPreviewApp(dir);
  await reservations().releaseSlots(dir);
  await removeAppCheckout(dir, 'stopPreview');
  log.info(`preview pull request #${prNumber}: bajada y worktree borrado`);
  return true;
}
