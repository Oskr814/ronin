import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import { commentOnSpecPr, listOpenPrHeads } from '@platform/github/github.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { launchPreviewWorker, previewDirFor, previewDirs, previewPrFromDirName, previewWorkerBusy } from './dirs.js';
import { renderPreviewExpired } from './replies.js';
import { stopPreview } from './start.js';
import { previewStatePath, readPreviewState } from './state.js';

// At boot in personal mode (#596): the active repo's previews that a state
// still names went down with the container that ran their apps. They go
// like a /preview stop, so their slot, ports and services free up.
export async function stopLeftoverPreviews(): Promise<void> {
  for (const pr of await previewDirs()) {
    if (!(await readPreviewState(previewDirFor(pr)))) continue;
    log.info(`preview pull request #${pr}: su aplicación no sigue arriba tras reiniciar ronin, bajándola`);
    await stopPreview(pr);
  }
}

// A preview lives as long as its PR: once it's merged or closed, its app,
// its tailnet ports and its worktree go. Runs every tick, and a merge starts
// an event handler that runs it (pull_request closed — see
// apps/api/webhooks/events.ts), so it goes right after.
// Costs nothing when there are no previews: the PR list is only read if
// there's a preview worktree on disk. A preview whose worker is still running
// waits for the next tick.
//
// A preview follows its PR: a new commit (ronin applying a requested
// change, or anyone's push) launches its update — see updatePreview. The
// pull_request.synchronize event does it right away
// (launchPreviewUpdates); the sweep catches whatever that missed.
//
// Nor does it hold a stack forever on an open PR: PREVIEW_TTL_MINUTES after
// it came up it goes, and the PR is told `/preview` brings it back.
export async function sweepPreviews(now: Date = new Date()): Promise<void> {
  let entries: string[];
  try {
    entries = await host().fs.readdir(activeRepo().worktreeBasePath);
  } catch {
    return;
  }
  const previews = entries.flatMap((name) => {
    const pr = previewPrFromDirName(name);
    return pr === null ? [] : [pr];
  });
  if (previews.length === 0) return;
  const heads = new Map((await listOpenPrHeads()).map((p) => [p.number, p.headRefOid]));
  for (const pr of previews) {
    if (await previewWorkerBusy(pr)) continue;
    const head = heads.get(pr);
    if (head === undefined) {
      log.info(`preview pull request #${pr}: el pull request ya no está abierto, bajando su preview`);
      await stopPreview(pr);
    } else if (!(await expireIfDue(pr, now))) {
      const state = await readPreviewState(previewDirFor(pr));
      if (state && state.sha !== head) {
        log.info(`preview pull request #${pr}: quedó atrás de ${head.slice(0, 7)}, actualizándola`);
        launchUpdate(pr);
      }
    }
  }
}

// True when it took the preview down.
async function expireIfDue(prNumber: number, now: Date): Promise<boolean> {
  const ttlMinutes = config.previewTtlMinutes;
  if (!(ttlMinutes > 0)) return false;
  const dir = previewDirFor(prNumber);
  const state = await readPreviewState(dir);
  if (!state) return false;
  const startedAt = state.startedAt ? Date.parse(state.startedAt) : NaN;
  if (Number.isNaN(startedAt)) {
    await host().fs.writeFile(await previewStatePath(dir), JSON.stringify({ ...state, startedAt: now.toISOString() }, null, 2));
    return false;
  }
  if (now.getTime() - startedAt < ttlMinutes * 60_000) return false;
  log.info(`preview pull request #${prNumber}: pasaron ${ttlMinutes} min desde que se levantó, bajándola`);
  await stopPreview(prNumber);
  // With the dev's own account (#596, #617) the PR is the dev's, and so is
  // the account: the preview's tab in the dashboard is where they see it went.
  if (install().ownAccount) return true;
  await commentOnSpecPr(prNumber, renderPreviewExpired(ttlMinutes, config.githubLogin)).catch((error) =>
    log.error(`preview pull request #${prNumber}: no se pudo avisar que venció`, error),
  );
  return true;
}

function launchUpdate(prNumber: number): void {
  try {
    launchPreviewWorker({ repo: activeRepo().productRepo, prNumber, action: 'update' });
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo lanzar la actualización`, error);
  }
}

// New commits on `prs` (pull_request.synchronize — see
// apps/api/webhooks/handler.ts): each one with a preview up gets its
// update. The worker compares the SHA itself, so this reads nothing from
// GitHub. One whose worker is busy is skipped: an update reads the PR's
// head again before it ends, and a /preview still coming up is left to the
// sweep.
export async function launchPreviewUpdates(prs: number[]): Promise<void> {
  for (const pr of prs) {
    if (!(await readPreviewState(previewDirFor(pr))) || (await previewWorkerBusy(pr))) continue;
    log.info(`preview pull request #${pr}: commit nuevo, actualizándola`);
    launchUpdate(pr);
  }
}
