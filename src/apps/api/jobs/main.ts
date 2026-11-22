// The runner as a process of its own (#325): the scheduler and the job
// queue's runner, without listeners. The API (apps/api/main.ts, started as
// `api`) only queues, so either one is redeployed without the other.
//
// Stopping it (SIGTERM, what `docker compose up -d` sends) is a drain: no new
// job is taken, and it goes once every process it started has ended — the
// queue keeps what arrives meanwhile for the runner that comes next.
import { getDb } from '@platform/db/db.js';
import { migrateToLatest } from '@platform/db/migrate.js';
import { bootCredentials, watchGithubToken } from '@platform/integrations/registry/boot.js';
import { log } from '@platform/logger.js';
import { drainOnSignals } from './stop.js';
import { startRunner } from './runner.js';
import { startScheduler } from './scheduler.js';
import { watchCiTurns } from '@domains/ci/turns.js';

const db = getDb();
if (!db) throw new Error('DATABASE_URL no está seteado: el runner toma los trabajos de la cola en Postgres.');

// The same migrations the API runs: whichever starts first applies them, under
// Kysely's lock.
try {
  const ran = await migrateToLatest(db);
  log.info(ran.length ? `base de datos: migraciones aplicadas: ${ran.join(', ')}` : 'base de datos: al día');
} catch (error) {
  log.error('base de datos: no se pudo migrar', error);
}
// The integrations' credentials (#501): what every job it starts inherits.
await bootCredentials(db).catch((error) => log.error('integraciones: no se pudieron leer las credenciales', error));

const stopScheduler = startScheduler(db);
const stopToken = watchGithubToken(db);
const stopRunner = startRunner(db);
// The turns of the CI jobs ronin runs (#474).
const stopCiTurns = watchCiTurns();
// Keeps the process up: the timers above don't.
const alive = setInterval(() => {}, 1 << 30);

drainOnSignals('runner', async () => {
  stopScheduler();
  stopToken();
  stopCiTurns();
  await stopRunner();
  clearInterval(alive);
});
