// A report's proposal (propose.ts), in a process of its own in the runner,
// where the agents run: the page asks for its answer meanwhile. Nothing
// imports this file: store.ts names it by REPORT_WORKER.
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { propose } from './propose.js';
import { keepResult, readKept } from './store.js';

const { repo, id } = workerRequest<{ repo: string; id: string }>();

runWorker(
  `reporte ${id}`,
  async () => {
    const kept = await readKept(id);
    if (!kept) return;

    const proposal = await withProductRepo(repo, () => propose(kept.request));
    await keepResult(id, { state: 'done', proposal });
  },
  () => keepResult(id, { state: 'none' }),
);
