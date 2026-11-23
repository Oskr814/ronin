import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { seal, unseal } from '@platform/crypto/sealed.js';
import { botLogin, mintInstallationToken, type AppFetch, type AppSecrets } from '@platform/integrations/github/app.js';
import { applyGithubApp, applyGithubToken } from '@platform/integrations/registry/boot.js';
import { codeCredential, connectionRow, githubConnection, setGithubApp, workspaceBySlug, type Querier } from '@platform/integrations/registry/credentials.js';
import { loadIdentities } from '@platform/integrations/registry/identities.js';
import { ownCodeConnection } from '@domains/model/connections.js';
import { CONNECTION_CREDENTIAL_PURPOSE } from '@platform/integrations/registry/purpose.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';
import { forgetReadiness } from '../items/service.js';
import { record, SettingsError } from './settings.js';
import { install } from '@platform/config/reach.js';

// ronin's GitHub App made from the dashboard (#610, 610b), admins only, in
// three steps with GitHub in between:
//   POST /api/settings/integrations/code/app/manifest   { owner?, name, hooks }
//       → the form the browser posts to GitHub: the App's manifest (its
//         permissions, its events, where its webhooks go and where GitHub
//         comes back) and a signed state.
//   GET  /api/settings/integrations/code/app/created?code&state
//       ← GitHub, once the App was made: ronin exchanges the code for the
//         App's id, slug and secrets, keeps them sealed and pending in the
//         code connection, and sends the person to install it.
//   GET  /api/settings/integrations/code/app/installed?installation_id&state
//       ← GitHub, once it's installed: the code connection becomes the App
//         (setGithubApp), if a token of the installation can be had, and
//         ronin works as its bot from then. Installing it again (other
//         repos) comes back here too.
// The state ties each step to the admin who started it and to the
// workspace, for an hour.

export const GITHUB_WEB = 'https://github.com';
export const GITHUB_API = 'https://api.github.com';

const STATE_TTL_MS = 60 * 60_000;
const PURPOSE = 'github-app-manifest';

export interface AppState {
  workspace: string | null;
  by: string;
  exp: number;
}

const hmac = (payload: string) => createHmac('sha256', `${PURPOSE}:${config.dashboard.sessionSecret}`).update(payload).digest('base64url');

export function signState(state: Omit<AppState, 'exp'>, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ ...state, exp: now + STATE_TTL_MS, n: randomBytes(8).toString('hex') })).toString('base64url');
  return `${payload}.${hmac(payload)}`;
}

// The state GitHub hands back, if it's ronin's, of this admin, and not old.
export function readState(raw: unknown, by: string, now = Date.now()): AppState {
  const [payload, mac] = typeof raw === 'string' ? raw.split('.') : [];
  const expected = payload ? Buffer.from(hmac(payload)) : null;
  if (!payload || !mac || !expected || expected.length !== Buffer.from(mac).length || !timingSafeEqual(expected, Buffer.from(mac)))
    throw new SettingsError('la vuelta de GitHub no trae el estado que ronin le dio: vuelve a empezar desde Ajustes', { status: 400 });
  const state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as AppState;
  if (state.exp < now) throw new SettingsError('pasó más de una hora desde que empezaste: vuelve a empezar desde Ajustes', { status: 400 });
  if (state.by !== by) throw new SettingsError('lo empezó otra persona: vuelve a empezar desde Ajustes', { status: 403 });
  return state;
}

// What ronin needs of its App: to read and write the code, the issues and
// the pull requests, to say a check's state, to read checks and CI; and the
// events the webhooks bring.
export const APP_PERMISSIONS = {
  contents: 'write',
  issues: 'write',
  pull_requests: 'write',
  statuses: 'write',
  checks: 'read',
  actions: 'read',
  metadata: 'read',
  workflows: 'write',
} as const;

export const APP_EVENTS = [
  'issues',
  'issue_comment',
  'pull_request',
  'pull_request_review',
  'pull_request_review_comment',
  'check_suite',
  'check_run',
  'status',
  'push',
] as const;

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME_MAX = 34;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const needDb = (): Querier => {
  const db = getDb();
  if (!db) throw new SettingsError('las integraciones viven en la base de datos: falta DATABASE_URL', { status: 409 });
  return db;
};

// Back to its workspace's page; without one named, the list of them.
const settingsPath = (workspace: string | null, outcome: string) =>
  workspace ? `/ajustes/workspaces/${workspace}/github?app=${outcome}` : `/ajustes/workspaces?app=${outcome}`;

async function codeConnectionOf(db: Querier, workspace: string | null) {
  const ws = await workspaceBySlug(db, workspace);
  const code = await connectionRow(db, ws?.code_connection_id ?? null);
  if (!code || code.integration !== 'github') throw new SettingsError('el workspace todavía no tiene su conexión de GitHub', { status: 409 });
  return code;
}

// The form to post to GitHub: where (an organization's, or the person's own
// account), and the manifest. `hooks`: ronin's public address, where
// GitHub's webhooks reach it (the portal's, by default).
export async function appManifest(by: string, body: Record<string, unknown>, workspace: string | null): Promise<{ action: string; manifest: string }> {
  if (install().ownAccount) throw new SettingsError('en modo personal ronin trabaja con tu token de gh, no con una App', { status: 409 });
  if (!config.connectionsKey) throw new SettingsError('falta RONIN_CONNECTIONS_KEY en .env: sin ella no se puede guardar', { status: 409 });
  await codeConnectionOf(needDb(), workspace);
  const owner = str(body.owner);
  if (owner && !OWNER_RE.test(owner)) throw new SettingsError('la organización es su nombre en GitHub, como aparece en su dirección');
  const name = str(body.name);
  if (!name || name.length > NAME_MAX) throw new SettingsError(`ponle un nombre a la App, de hasta ${NAME_MAX} caracteres: así aparece lo que escribe ronin`);
  const hooks = str(body.hooks).replace(/\/+$/, '');
  if (!/^https:\/\/[^\s/]+/.test(hooks)) throw new SettingsError('la dirección pública de ronin empieza con https://: es donde GitHub manda los webhooks');
  const dashboard = config.dashboard.url;
  if (!dashboard) throw new SettingsError('falta DASHBOARD_URL en .env: es adonde GitHub vuelve después de crear la App', { status: 409 });

  const state = signState({ workspace, by });
  const back = `${dashboard}/api/settings/integrations/code/app`;
  const manifest = {
    name,
    url: dashboard,
    hook_attributes: { url: `${hooks}/api/webhooks/github`, active: true },
    redirect_url: `${back}/created`,
    setup_url: `${back}/installed`,
    setup_on_update: true,
    public: false,
    default_permissions: APP_PERMISSIONS,
    default_events: APP_EVENTS,
  };
  const at = owner ? `${GITHUB_WEB}/organizations/${encodeURIComponent(owner)}/settings/apps/new` : `${GITHUB_WEB}/settings/apps/new`;
  return { action: `${at}?state=${encodeURIComponent(state)}`, manifest: JSON.stringify(manifest) };
}

interface Conversion {
  id: number;
  slug: string;
  pem: string;
  webhook_secret: string | null;
  client_id: string;
  client_secret: string;
}

async function json<T>(res: Awaited<ReturnType<AppFetch>>, what: string): Promise<T> {
  const text = await res.text();
  if (res.status >= 300) throw new SettingsError(`${what}: GitHub respondió ${res.status}`, { status: 502 });
  return JSON.parse(text) as T;
}

export interface GithubAppDeps {
  fetch?: AppFetch;
  api?: string;
}

// The App was made: its secrets, sealed, wait in the code connection
// (config.pendingApp) until it's installed. Returns where to send the
// person: GitHub's page to install it.
export async function appCreated(by: string, query: Record<string, unknown>, deps: GithubAppDeps = {}): Promise<string> {
  const state = readState(query.state, by);
  const code = str(query.code);
  if (!/^[\w-]+$/.test(code)) throw new SettingsError('la vuelta de GitHub no trae el código de la App', { status: 400 });
  const db = needDb();
  // Its own connection (#688): one it shared with another workspace is split off here.
  await ownCodeConnection(db, by, state.workspace).catch((error: unknown) => {
    throw new SettingsError((error as Error).message, { status: 409 });
  });
  const connection = await codeConnectionOf(db, state.workspace);
  const fetchFn = deps.fetch ?? (fetch as unknown as AppFetch);
  const made = await json<Conversion>(
    await fetchFn(`${deps.api ?? GITHUB_API}/app-manifests/${code}/conversions`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    }),
    'no se pudo terminar de crear la App',
  );
  const secrets: AppSecrets = {
    privateKey: made.pem,
    ...(made.webhook_secret ? { webhookSecret: made.webhook_secret } : {}),
    clientId: made.client_id,
    clientSecret: made.client_secret,
  };
  const pendingApp = { appId: String(made.id), slug: made.slug, sealed: seal(JSON.stringify(secrets), config.connectionsKey, CONNECTION_CREDENTIAL_PURPOSE) };
  await db
    .updateTable('connections')
    .set({ config: JSON.stringify({ ...connection.config, pendingApp }) })
    .where('id', '=', connection.id)
    .execute();
  await record({ login: by, what: 'Integraciones · código · GitHub App', from: '—', to: `creada: ${made.slug}, falta instalarla` });
  log.info(`integraciones: ${by} creó la GitHub App ${made.slug}; falta instalarla`);
  return `${GITHUB_WEB}/apps/${encodeURIComponent(made.slug)}/installations/new?state=${encodeURIComponent(signState({ workspace: state.workspace, by }))}`;
}

// It's installed: the code connection becomes the App, once a token of the
// installation can be had, and this process works as its bot from now (the
// rest, within a minute). Returns where to send the person: back to the
// integration's page.
export async function appInstalled(by: string, query: Record<string, unknown>, deps: GithubAppDeps = {}): Promise<string> {
  const state = readState(query.state, by);
  const installationId = str(query.installation_id);
  if (!/^\d+$/.test(installationId)) throw new SettingsError('la vuelta de GitHub no trae la instalación', { status: 400 });
  const db = needDb();
  const connection = await codeConnectionOf(db, state.workspace);
  const pending = connection.config.pendingApp as { appId?: string; slug?: string; sealed?: string } | undefined;
  const current = connection.config.app as { appId?: string; slug?: string } | undefined;
  const sealed = pending?.sealed ?? (current ? connection.credential_sealed : null);
  const opened = sealed ? unseal(sealed, config.connectionsKey, CONNECTION_CREDENTIAL_PURPOSE) : null;
  const appId = pending?.appId ?? current?.appId;
  const slug = pending?.slug ?? current?.slug;
  if (!opened || !appId || !slug)
    throw new SettingsError('no hay una App creada desde aquí esperando su instalación: vuelve a empezar desde Ajustes', { status: 409 });
  const secrets = JSON.parse(opened) as AppSecrets;

  const fetchFn = deps.fetch ?? (fetch as unknown as AppFetch);
  const api = deps.api ?? GITHUB_API;
  // It has to work before it's kept.
  await mintInstallationToken({ appId, installationId }, secrets.privateKey, { baseUrl: api, fetch: fetchFn }).catch((error: unknown) => {
    throw new SettingsError(`GitHub no le da un token a la instalación: ${(error as Error).message}`, { status: 502 });
  });
  const bot = await json<{ id: number }>(
    await fetchFn(`${api}/users/${encodeURIComponent(botLogin(slug))}`, { method: 'GET', headers: { Accept: 'application/vnd.github+json' } }),
    'no se encontró la cuenta del bot de la App',
  );

  await setGithubApp(db, connection.id, { appId, slug, installationId, botId: String(bot.id) }, secrets, config.connectionsKey, by);
  const after = await db.selectFrom('connections').select('config').where('id', '=', connection.id).executeTakeFirstOrThrow();
  const { pendingApp: _pending, ...rest } = after.config;
  await db
    .updateTable('connections')
    .set({ config: JSON.stringify(rest) })
    .where('id', '=', connection.id)
    .execute();

  connectionRegistry().forget(connection.id);
  // The installation's default connection is config's; another workspace's goes by its repos (#688).
  if ((await githubConnection(db))?.id === connection.id) {
    await applyGithubApp(db, config.connectionsKey);
    const token = await codeCredential(db, config.connectionsKey);
    if (token) applyGithubToken(token);
  }
  await loadIdentities(db, config.connectionsKey);
  forgetReadiness();
  await record({
    login: by,
    what: 'Integraciones · código · GitHub App',
    from: current?.slug ? `App ${current.slug}` : 'token',
    to: `App ${slug}, instalación ${installationId}`,
  });
  log.info(`integraciones: ${by} instaló la GitHub App ${slug} (instalación ${installationId}); ronin trabaja como ${botLogin(slug)}`);
  // Without one named, the only workspace there is (#662).
  return settingsPath(state.workspace ?? (await workspaceBySlug(db, null))?.slug ?? null, 'instalada');
}

// Where a failed step sends the person: back to the page, saying why.
export const failedPath = (workspace: string | null, error: unknown) =>
  `${settingsPath(workspace, 'error')}&motivo=${encodeURIComponent((error as Error).message ?? String(error))}`;
