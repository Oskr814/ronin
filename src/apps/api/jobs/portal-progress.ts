// A pass over the portal's requests by their works in the model (#838,
// portal/progress.ts), as a job of its own: queued by the scheduler
// whenever the model moved a work or a change, one at a time. Each repo
// with a request still followed, in its context: what it writes on GitHub
// (ronin:auto-merge, an approval) goes with its workspace's account.
import { log } from '@platform/logger.js';
import { runWorker, withProductRepo } from '@platform/workers/run.js';
import { followedRepos, syncRequestProgress } from '@domains/portal/progress.js';
import { runAsJob } from './child.js';

runWorker('portal-progress', async () => {
  await runAsJob(async () => {
    for (const repo of await followedRepos()) {
      const moved = await withProductRepo(repo, () => syncRequestProgress()).catch((error) => {
        log.error(`portal: no se pudieron seguir los pedidos de ${repo}`, error);
        return 0;
      });
      if (moved) log.info(`portal: ${moved} pedido(s) de ${repo} avanzaron`);
    }
  });
});
