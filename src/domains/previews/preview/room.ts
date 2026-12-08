import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import { loadRepos } from '@platform/config/repos.js';
import { commentOnSpecPr } from '@platform/github/github.js';
import { log } from '@platform/logger.js';
import { acquirePreviewLock, releasePreviewLock } from './dirs.js';
import { inTheWay, previewsUp, workspaceOfRepo } from './limits.js';
import { renderPreviewPaused } from './replies.js';
import { pausePreview } from './start.js';

// Pauses the PR's preview and tells its PR why (with the dev's own account,
// #596, the tablero is where they see it). The caller holds its lock.
export async function pauseAndTell(prNumber: number, why: 'ttl' | 'limit'): Promise<boolean> {
  if (!(await pausePreview(prNumber, why))) return false;
  if (install().ownAccount) return true;

  await commentOnSpecPr(prNumber, renderPreviewPaused(why, config.previewTtlMinutes)).catch((error) =>
    log.error(`preview pull request #${prNumber}: no se pudo avisar que se pausó`, error),
  );

  return true;
}

// Before the active repo's PR `prNumber` comes up: the previews in its way
// (limits.ts), oldest first, are paused, in whichever repo they are. One
// whose worker is busy is left up: the limit gives for a moment.
export async function makeRoom(prNumber: number): Promise<void> {
  const repo = activeRepo().productRepo;
  const pause = inTheWay(await previewsUp(), { repo, pr: prNumber, workspace: await workspaceOfRepo(repo) });
  if (pause.length === 0) return;

  const repos = await loadRepos();
  for (const p of pause) {
    const entry = repos.find((e) => e.productRepo === p.repo);
    if (!entry) continue;

    await withActiveRepo(entry, async () => {
      if (!(await acquirePreviewLock(p.pr))) {
        log.info(`preview pull request #${p.pr} (${p.repo}): ocupada, no se pausa para dar lugar a #${prNumber}`);
        return;
      }
      try {
        log.info(`preview pull request #${p.pr} (${p.repo}): se pausa para dar lugar a #${prNumber} (${repo})`);
        await pauseAndTell(p.pr, 'limit');
      } finally {
        await releasePreviewLock(p.pr);
      }
    }).catch((error) => log.error(`preview pull request #${p.pr} (${p.repo}): no se pudo pausar`, error));
  }
}
