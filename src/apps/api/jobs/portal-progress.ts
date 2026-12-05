// A pass over the portal's requests by their works and the releases their
// changes went out in, as the model has them (#838, portal/progress.ts and
// portal/releases.ts), as a job of its own: queued by the scheduler
// whenever the model moved a work, a change or a release, one at a time. Each repo
// with a request still followed, in its context: what it writes on GitHub
// (ronin:auto-merge, an approval) goes with its workspace's account.
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo } from '@platform/workers/run.js';
import { followedRepos, syncRequestProgress } from '@domains/portal/progress.js';
import { releaseRepos, syncRequestReleases } from '@domains/portal/releases.js';
import { runAsJob } from './child.js';

runWorker('portal-progress', async () => {
  await runAsJob(async () => {
    for (const repo of new Set([...(await followedRepos()), ...(await releaseRepos())])) {
      // The work first: a request that just closed as done may already be out.
      const moved = await withProductRepo(repo, async () => (await syncRequestProgress()) + (await syncRequestReleases())).catch((error) => {
        log.error(`portal: no se pudieron seguir los pedidos de ${repo}`, error);
        return 0;
      });
      if (moved) log.info(`portal: ${moved} pedido(s) de ${repo} avanzaron`);
    }
  });
});
