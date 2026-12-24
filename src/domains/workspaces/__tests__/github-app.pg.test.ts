import { generateKeyPairSync } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { installationTokens, type AppFetch } from '@platform/integrations/github/app.js';
import { setConnectionCredential } from '@platform/integrations/registry/credentials.js';

// The slug of the workspace these tests make (#662: none is special).
const WORKSPACE_SLUG = 'default';

const at = vi.hoisted(() => ({ db: null as unknown, log: [] as Array<{ what: string; from: string; to: string }> }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
vi.mock('@platform/integrations/github/rest.js', () => ({
  githubFetch: async () =>
    new Response('{"total_count":1,"repositories":[]}', {
      status: 200,
      headers: { 'x-ratelimit-remaining': '4999', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': '4102444800' },
    }),
}));

const { appCreated, appInstalled, appManifest, readState, signState, APP_EVENTS, APP_PERMISSIONS } = await import('../github-app.js');
const { integrationsView } = await import('../integrations.js');

const KEY = 'clave-de-las-conexiones';
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const mutable = config as unknown as { connectionsKey: string; mode: string; githubToken: string; githubLogin: string; dashboard: { url: string } };

// ronin's GitHub App made and installed from Ajustes (#610), against a real
// Postgres and GitHub played by a fetch.
describe.skipIf(!TEST_DATABASE_URL)('the GitHub App from Ajustes', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let github: string;
  const saved = {
    key: mutable.connectionsKey,
    mode: mutable.mode,
    token: mutable.githubToken,
    login: mutable.githubLogin,
    dashboard: mutable.dashboard.url,
    env: { ...process.env },
  };
  const asked: string[] = [];
  const github$: AppFetch = async (url, init) => {
    asked.push(`${init.method} ${url}`);
    if (url.endsWith('/app-manifests/abc123/conversions'))
      return {
        status: 201,
        text: async () => JSON.stringify({ id: 42, slug: 'ronin-tienda', pem: privateKey, webhook_secret: 'whs', client_id: 'Iv1.x', client_secret: 'cs' }),
      };
    if (url.endsWith('/app/installations/777/access_tokens'))
      return { status: 201, text: async () => '{"token":"ghs_prueba","expires_at":"2099-01-01T00:00:00Z"}' };
    if (url.endsWith('/users/ronin-tienda%5Bbot%5D')) return { status: 200, text: async () => '{"id":9001}' };
    return { status: 404, text: async () => '{}' };
  };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
    at.log.length = 0;
    asked.length = 0;
    Object.assign(mutable, { connectionsKey: KEY, mode: 'team' });
    mutable.dashboard.url = 'https://tablero.example.com';
    github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', credential_kind: 'token', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('workspaces').values({ slug: WORKSPACE_SLUG, name: 'ronin', code_connection_id: github, issues_scope: '{}' }).execute();
    await setConnectionCredential(db, github, 'ghp_viejo', KEY, 'test');
    vi.spyOn(installationTokens, 'token').mockResolvedValue('ghs_prueba');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(mutable, { connectionsKey: saved.key, mode: saved.mode, githubToken: saved.token, githubLogin: saved.login });
    mutable.dashboard.url = saved.dashboard;
    Object.assign(config.githubApp, { login: '', webhookSecret: '' });
    for (const k of Object.keys(process.env)) if (!(k in saved.env)) delete process.env[k];
    Object.assign(process.env, saved.env);
  });

  it("gives the form for GitHub: the manifest with ronin's permissions, events and ways back, and a signed state", async () => {
    const { action, manifest } = await appManifest('ana', { owner: 'northwind', name: 'ronin tienda', hooks: 'https://ronin.example.com/' }, null);

    expect(action).toMatch(/^https:\/\/github\.com\/organizations\/northwind\/settings\/apps\/new\?state=/);
    expect(readState(decodeURIComponent(action.split('state=')[1]!), 'ana')).toMatchObject({ workspace: null, by: 'ana' });
    expect(JSON.parse(manifest)).toEqual({
      name: 'ronin tienda',
      url: 'https://tablero.example.com',
      hook_attributes: { url: 'https://ronin.example.com/api/webhooks/github', active: true },
      redirect_url: 'https://tablero.example.com/api/settings/integrations/code/app/created',
      setup_url: 'https://tablero.example.com/api/settings/integrations/code/app/installed',
      setup_on_update: true,
      public: false,
      default_permissions: APP_PERMISSIONS,
      default_events: APP_EVENTS,
    });
    await expect(appManifest('ana', { name: 'x', hooks: 'http://sin-tls' }, null)).rejects.toThrow('empieza con https://');
    await expect(appManifest('ana', { owner: 'no es/una org', name: 'x', hooks: 'https://a.example.com' }, null)).rejects.toThrow('la organización');
  });

  // #1393: nothing reaches a personal installation, so the App has no webhooks.
  it('without webhooks, asks for no public address and leaves them out of the manifest', async () => {
    mutable.mode = 'personal';

    const { manifest } = await appManifest('ana', { name: 'ronin de ana' }, null);

    expect(JSON.parse(manifest)).toMatchObject({ name: 'ronin de ana', default_permissions: APP_PERMISSIONS });
    expect(Object.keys(JSON.parse(manifest))).not.toEqual(expect.arrayContaining(['hook_attributes']));
    expect(JSON.parse(manifest).default_events).toBeUndefined();
  });

  it('takes the state back only from whoever started it, untouched and within the hour', () => {
    const state = signState({ workspace: null, by: 'ana' }, Date.now());

    expect(() => readState(state, 'beto')).toThrow('lo empezó otra persona');
    expect(() => readState(`${state.split('.')[0]}.otra-firma`, 'ana')).toThrow('no trae el estado');
    expect(() => readState(signState({ workspace: null, by: 'ana' }, Date.now() - 2 * 60 * 60_000), 'ana')).toThrow('más de una hora');
  });

  it('keeps the App made pending, and once installed, ronin works as its bot', async () => {
    const install = await appCreated('ana', { code: 'abc123', state: signState({ workspace: null, by: 'ana' }) }, { fetch: github$ });
    const pending = await db.selectFrom('connections').select(['credential_kind', 'config']).where('id', '=', github).executeTakeFirstOrThrow();

    expect(install).toMatch(/^https:\/\/github\.com\/apps\/ronin-tienda\/installations\/new\?state=/);
    expect(pending.credential_kind).toBe('token');
    expect(pending.config.pendingApp).toMatchObject({ appId: '42', slug: 'ronin-tienda' });
    expect(JSON.stringify(pending.config)).not.toContain('PRIVATE KEY');
    expect((await integrationsView()) as object).toMatchObject({ code: { pendingApp: { slug: 'ronin-tienda' }, app: null } });

    const back = await appInstalled(
      'ana',
      { installation_id: '777', setup_action: 'install', state: decodeURIComponent(install.split('state=')[1]!) },
      { fetch: github$ },
    );

    expect(back).toBe('/ajustes/workspaces/default/github?app=instalada');
    const row = await db.selectFrom('connections').select(['credential_kind', 'actor_profile', 'config']).where('id', '=', github).executeTakeFirstOrThrow();
    expect(row).toEqual({
      credential_kind: 'app',
      actor_profile: 'app',
      config: { app: { appId: '42', slug: 'ronin-tienda', installationId: '777', botId: '9001' }, login: 'ronin-tienda[bot]', userId: '9001' },
    });
    expect(config.githubLogin).toBe('ronin-tienda[bot]');
    expect(config.githubApp.webhookSecret).toBe('whs');
    expect(process.env.GH_TOKEN).toBe('ghs_prueba');
    expect(asked).toEqual([
      'POST https://api.github.com/app-manifests/abc123/conversions',
      'POST https://api.github.com/app/installations/777/access_tokens',
      'GET https://api.github.com/users/ronin-tienda%5Bbot%5D',
    ]);
    expect(at.log.map((l) => l.to)).toEqual(['creada: ronin-tienda, falta instalarla', 'App ronin-tienda, instalación 777']);
    expect((await integrationsView()) as object).toMatchObject({
      code: { app: { slug: 'ronin-tienda', installationId: '777' }, pendingApp: null, github: { ok: true, login: 'ronin-tienda[bot]' } },
    });
  });

  it('without an App waiting, or when the installation gives no token, says so and changes nothing', async () => {
    const state = () => signState({ workspace: null, by: 'ana' });
    await expect(appInstalled('ana', { installation_id: '777', state: state() }, { fetch: github$ })).rejects.toThrow('no hay una App creada desde aquí');

    await appCreated('ana', { code: 'abc123', state: state() }, { fetch: github$ });
    await expect(appInstalled('ana', { installation_id: '888', state: state() }, { fetch: github$ })).rejects.toThrow(
      'GitHub no le da un token a la instalación',
    );

    expect((await db.selectFrom('connections').select('credential_kind').where('id', '=', github).executeTakeFirstOrThrow()).credential_kind).toBe('token');
  });
});
