// A pass of the outbox's dispatcher (#501, docs/INTEGRATIONS.md §7), as a
// job of its own: queued by the scheduler whenever a write is due, one at a
// time. Each write goes out through its connection's integration, which
// the registry of connections builds from the database.
import { getDb } from '@platform/db/db.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { runWorker } from '@platform/workers/run.js';
import { dispatchOutbox } from '@domains/outbox/outbox.js';
import { runAsJob } from './child.js';

runWorker('outbox', async () => {
  await runAsJob(async () => {
    const db = getDb();
    if (!db) throw new Error('DATABASE_URL no está seteado: el outbox vive en Postgres');

    const s = await dispatchOutbox(db, { registry: connectionRegistry() });
    log.info(
      `outbox: ${s.sent} enviada(s), ${s.retried} para reintentar, ${s.failed} fallida(s), ${s.expired} vencida(s)${s.lost ? `, ${s.lost} perdida(s)` : ''}`,
    );
  });
});
