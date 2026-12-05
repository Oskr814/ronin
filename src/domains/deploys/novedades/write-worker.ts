// Writes one release's entry in Novedades (#838), in its own process: the
// write-update run takes minutes. Started when the release is published
// (launch.ts); claimWriting keeps it from being written twice.
// Inside the repo's context, as the tick's.
import { log } from '@platform/logger.js';
import { quotaWait } from '@platform/quotas/gate.js';
import { runWorker, withProductRepo, workerRequest } from '@platform/workers/run.js';
import { getDeploy } from '../store.js';
import { writeUpdate } from './write.js';

const request = workerRequest<{ repo: string; tag: string }>();

runWorker('novedades', async () => {
  await withProductRepo(request.repo, async () => {
    const record = await getDeploy(request.repo, request.tag);
    if (!record) return log.info(`novedades: ${request.tag} de ${request.repo} no está entre los despliegues`);
    // Without quota it isn't claimed, so it doesn't spend a try (#508): the tick writes it once it's back.
    if (await quotaWait()) return log.info(`novedades: ${request.tag} espera la cuota; la escribe el tick`);

    await writeUpdate(record);
  });
});
