// The ronin server: a long-running companion to the cron-driven tick()
// (src/apps/api/tick/main.ts), installed as a systemd --user service
// (scripts/setup-server-service.sh) because it has to stay up, while tick()
// is a one-shot cron runs every N minutes.
//
// Its API lives under /api (api/), GitHub's webhooks included. Two
// listeners: the public one, the one the domain's proxy reaches, serves only
// the webhooks and, once configured, the request portal (public.ts,
// portal.ts); the tailnet one serves the dashboard — the web app and the
// whole API, behind a GitHub login (tailnet.ts). The second one only starts
// once the dashboard is configured.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { config, defaultGithubLogin, defaultGithubToken } from '@platform/config/config.js';
import { isOwner } from '@platform/config/reach.js';
import { log } from '@platform/logger.js';
import { missingAuthConfig } from './http/auth.js';
import { issueLoginLink } from './http/local-login.js';
import { createPortalHandler } from './http/portal.js';
import { missingPortalConfig } from '@domains/portal/http.js';
import { createPublicHandler } from './http/public.js';
import { createTailnetHandler } from './http/tailnet.js';
import { alignWithAccounts, linkByEmail } from '@domains/access/dashboard-accounts.js';
import { inviteFirstAdmin } from '@domains/access/first-admin.js';
import { loadTeam } from '@domains/access/team.js';
import { warmDashboard } from '@apps/api/dashboard/items/service.js';
import { startChatActionListener } from '@apps/api/dashboard/chat/actions/listener.js';
import { wake } from '@apps/api/routes.js';
import { startOrderListener } from '@apps/api/dashboard/projects/listener.js';
import { startCallCounter } from '@platform/integrations/calls.js';
import { applyLiveEvent } from '@apps/api/dashboard/items/freshness.js';
import { eventHub } from '@platform/events/bus.js';
import { timedRequests } from './http/timing.js';
import { getDb } from '@platform/db/db.js';
import { migrateToLatest } from '@platform/db/migrate.js';
import { prepareInstallation } from '@domains/model/installation.js';
import { bootCredentials, watchGithubToken } from '@platform/integrations/registry/boot.js';
import { enqueue } from './jobs/store.js';
import { startPrograms } from './programs.js';
import { watchReleases } from '@platform/version/watch.js';
import { startRunner, type WorkerJob } from './jobs/runner.js';
import { startScheduler } from './jobs/scheduler.js';
import { drainOnSignals } from './jobs/stop.js';
import { handWorkersTo } from '@platform/workers/worker-launch.js';
import { startLocalPublisher } from '@domains/previews/local-publisher.js';

// What the installation reaches (#617): without webhooks (the personal
// preset) there's no public listener, so no portal either; one person enters
// by a link; previews on this machine go through this process.
const { install } = config;

// The database (#235, stage 2) is brought up to date before anything is
// served: without DATABASE_URL, ronin doesn't start. A migration that fails
// is logged and the server comes up anyway: what reads the database falls
// back as when it doesn't answer (settings-store.ts), and the dashboard
// stays reachable.
const db = getDb();
try {
  const ran = await migrateToLatest(db);
  log.info(ran.length ? `base de datos: migraciones aplicadas: ${ran.join(', ')}` : 'base de datos: al día');
} catch (error) {
  log.error('base de datos: no se pudo migrar', error);
}
// The installation's GitHub and Claude connections (#662), before the first
// workspace: whoever creates it finds them there.
await prepareInstallation(db).catch((error) => log.error('integraciones: no se pudieron preparar las conexiones de la instalación', error));
// The integrations' credentials (#501): moved into the base once, and the
// GitHub token ronin works with, before anything uses it.
await bootCredentials(db).catch((error) => log.error('integraciones: no se pudieron leer las credenciales', error));
watchGithubToken(db);

// The repos' webhooks are signed with WEBHOOK_SECRET; with ronin's GitHub
// App (#610), with its own secret, which the connection brings.
if (install.webhooks && !config.webhookSecret && !config.githubApp.webhookSecret) {
  throw new Error('WEBHOOK_SECRET no está seteado — ver .env.example. El servidor no puede arrancar sin validar las firmas de GitHub.');
}
if (!install.ownAccount && !config.githubToken)
  log.error('integraciones: ronin no tiene con qué trabajar en GitHub: ni RONIN_GITHUB_TOKEN ni una GitHub App en su conexión de código');
// What another process (the runner, the probe) says changed: the
// dashboard's caches read it again (#641).
eventHub()?.subscribe(applyLiveEvent);
startCallCounter(db);
// Without waiting for it: the dashboard opens and says how it goes.
const programs = startPrograms(db);
watchReleases();
// The job queue (#235, stage 3): the scheduler queues the tick at its
// times, and the local runner starts every job — the tick and the
// webhooks' handlers — in its own process. Cron isn't needed anymore.
// Started as `api` (RONIN_ROLE, #325), the runner is a container of its own
// (apps/api/jobs/main.ts): this one only queues, workers included, so
// redeploying it doesn't cut anything.
if (process.env.RONIN_ROLE === 'api') {
  handWorkersTo((name, request) => {
    const job: WorkerJob = { name, request };
    const repo = (request as { repo?: unknown } | null)?.repo;
    enqueue(db, 'worker', { payload: job, ...(typeof repo === 'string' ? { repo } : {}) }).catch((error) =>
      log.error(`no se pudo encolar el worker ${name}`, error),
    );
  });
  log.info('cola: el runner es un proceso aparte, este solo encola');
} else {
  // Here the queue is this process's (personal mode, #503): stopping it
  // waits for what's running, as the runner's own process does.
  // Previews go on the dev's 127.0.0.1 through this process (#596): the
  // ones the last one left go before the queue starts, so a preview asked
  // right away isn't taken for one of them.
  const stopPublisher = install.previews === 'local' ? await startLocalPublisher() : () => {};
  const stopScheduler = startScheduler(db);
  const stopRunner = startRunner(db);
  drainOnSignals('ronin', async () => {
    stopScheduler();
    programs.stop();
    await stopRunner();
    stopPublisher();
  });
}

// A request that throws answers 500 and is logged: it never takes the
// process down with it.
function serve(handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  return createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error(`servidor: falló ${req.method} ${req.url}`, error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
}

// The request portal (#114) shares the public listener, only once configured.
if (!install.webhooks) {
  log.info(`sin webhooks: ronin trabaja como ${config.githubLogin}, sin portal, y las consultas periódicas le traen los cambios de GitHub`);
} else {
  const missingPortal = missingPortalConfig(config.portal);
  if (missingPortal.length > 0) log.info(`portal de pedidos desactivado: falta ${missingPortal.join(', ')} en .env`);
  const portal = missingPortal.length === 0 ? createPortalHandler(config.portal) : undefined;

  serve(timedRequests('público', createPublicHandler(undefined, portal))).listen(config.serverPort, () => {
    log.info(
      `ronin-server escuchando en :${config.serverPort} (público: los webhooks de GitHub${portal ? ` y el portal de pedidos, ${config.portal.url}` : ''})`,
    );
  });
}

const missing = missingAuthConfig(config.dashboard, { personal: install.people === 'one' });
if (missing.length > 0) {
  log.info(`tablero desactivado: falta ${missing.join(', ')} en .env`);
} else {
  // The team's admins and who gets in (#174) on top of .env's, before the first request.
  await loadTeam();
  // The accounts of the team with a known email join the one ronin has with it (#617).
  if (install.people !== 'one') await linkByEmail().catch((error) => log.error('tablero: no se pudieron unir las cuentas por correo', error));
  // The first administrator's account (#1390), when nobody has one yet.
  if (install.people !== 'one') await inviteFirstAdmin().catch((error) => log.error('tablero: no se pudo crear la cuenta del primer administrador', error));
  // One email and one name per person (#663): their account's.
  await alignWithAccounts().catch((error) => log.error('equipo: no se pudieron alinear los correos con las cuentas', error));
  // With one person (#503, #617), the dev with their token, by a link of one use (local-login.ts).
  const local =
    install.people === 'one'
      ? {
          login: config.ownerLogin || config.githubLogin,
          token: () => (isOwner(defaultGithubLogin()) ? defaultGithubToken() : ''),
          dataDir: resolve(process.env.RONIN_DATA_DIR || '.'),
        }
      : undefined;
  // 127.0.0.1: what reaches it is `tailscale serve`, or the machine's browser, never the LAN.
  const { listenHost, tailnetPort } = config.dashboard;
  serve(timedRequests('tablero', createTailnetHandler(config.dashboard, { personal: local }))).listen(tailnetPort, listenHost, () => {
    if (!local) {
      log.info(
        `tablero escuchando en ${listenHost}:${tailnetPort}, publicado en la tailnet como ${config.dashboard.url} (administradores: ${config.dashboard.admins.join(', ') || 'ninguno'})`,
      );
      return;
    }

    issueLoginLink(config.dashboard, local)
      .then((link) => log.info(`tablero en ${config.dashboard.url}. Para entrar, abre (vale 10 minutos y una sola vez): ${link}`))
      .catch((error) => log.error('tablero: no se pudo hacer el enlace para entrar', error));
  });
  // Read before anyone asks (see warmDashboard).
  warmDashboard().catch((error) => log.error('tablero: no se pudo leer GitHub al arrancar', error));
  // What the sessions of the chat ask for (#1081): taken, checked and run or left as a card.
  startOrderListener(eventHub(), { wake });
  startChatActionListener(eventHub(), { wake }).catch((error) => log.error('chat: no se pudo escuchar lo que piden las sesiones', error));
}
