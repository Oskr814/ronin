import { generateKeyPairSync } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { applyLinearKeys, bootCredentials, refreshGithubToken } from './boot.js';
import { codeCredential, removeConnectionCredential, setConnectionCredential, setGithubApp, setGithubToken } from './credentials.js';
import { installationTokens } from '@platform/integrations/github/app.js';

// The slug of the workspace these tests make (#662: none is special).
const WORKSPACE_SLUG = 'default';

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string; mode: string; githubToken: string };

// What the server and the runner do with the credentials when they start (#501).
describe.skipIf(!TEST_DATABASE_URL)('bootCredentials', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let github: string;
  const saved = { key: mutable.connectionsKey, mode: mutable.mode, token: mutable.githubToken, env: process.env.RONIN_GITHUB_TOKEN, gh: process.env.GH_TOKEN };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
    github = (
      await db
        .insertInto('connections')
        .values({
          integration: 'github',
          name: 'GitHub',
          roles: ['issues', 'code'],
          actor_profile: 'service_account',
          credential_kind: 'token',
          config: '{"tokenEnv":"RONIN_GITHUB_TOKEN"}',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('workspaces').values({ slug: WORKSPACE_SLUG, name: 'ronin', code_connection_id: github, issues_scope: '{}' }).execute();
    mutable.connectionsKey = KEY;
  });

  afterEach(() => {
    Object.assign(mutable, { connectionsKey: saved.key, mode: saved.mode, githubToken: saved.token });
    process.env.RONIN_GITHUB_TOKEN = saved.env;
    process.env.GH_TOKEN = saved.gh;
  });

  it(".env's token goes into the code connection, and then the connection's is the one everything uses", async () => {
    process.env.RONIN_GITHUB_TOKEN = 'ghp_de_env';
    await bootCredentials(db);
    process.env.RONIN_GITHUB_TOKEN = 'ghp_cambiado_en_env';

    await bootCredentials(db);

    expect(await codeCredential(db, KEY)).toBe('ghp_de_env');
    expect([mutable.githubToken, process.env.RONIN_GITHUB_TOKEN, process.env.GH_TOKEN]).toEqual(['ghp_de_env', 'ghp_de_env', 'ghp_de_env']);
  });

  it('in personal mode, seals again the token gh has now', async () => {
    mutable.mode = 'personal';
    await setConnectionCredential(db, github, 'gho_viejo', KEY, 'test');
    process.env.RONIN_GITHUB_TOKEN = 'gho_nuevo';

    await bootCredentials(db);

    expect(await codeCredential(db, KEY)).toBe('gho_nuevo');
    expect(process.env.GH_TOKEN).toBe('gho_nuevo');
  });

  // #610: a GitHub App the dev chose isn't a token to seal over.
  it("in personal mode, leaves a GitHub App alone: gh's token doesn't replace it", async () => {
    mutable.mode = 'personal';
    await db.updateTable('connections').set({ credential_kind: 'app', credential_sealed: 'sellado-de-la-app' }).where('id', '=', github).execute();
    process.env.RONIN_GITHUB_TOKEN = 'gho_nuevo';

    await bootCredentials(db);

    const row = await db.selectFrom('connections').select(['credential_kind', 'credential_sealed']).where('id', '=', github).executeTakeFirstOrThrow();
    expect(row).toEqual({ credential_kind: 'app', credential_sealed: 'sellado-de-la-app' });
  });

  it('stops using a credential taken away while it runs', async () => {
    await setConnectionCredential(db, github, 'ghp_de_ronin', KEY, 'test');
    await bootCredentials(db);
    await removeConnectionCredential(db, github, 'test');

    expect(await refreshGithubToken(db)).toBe(true);

    expect(mutable.githubToken).toBe('');
    expect(process.env.GH_TOKEN).toBeUndefined();
  });

  it('touches nothing without the key', async () => {
    mutable.connectionsKey = '';
    process.env.RONIN_GITHUB_TOKEN = 'ghp_de_env';

    await bootCredentials(db);

    const row = await db.selectFrom('connections').select('credential_sealed').where('id', '=', github).executeTakeFirstOrThrow();
    expect(row.credential_sealed).toBeNull();
    expect(process.env.RONIN_GITHUB_TOKEN).toBe('ghp_de_env');
  });

  it('puts each sealed Linear key where repos.json says, and nothing when it is already there', async () => {
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], credential_kind: 'api_key', config: '{"apiKeyEnv":"LINEAR_API_KEY_PRUEBA"}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await setConnectionCredential(db, linear, 'lin_sellada', KEY, 'test');
    delete process.env.LINEAR_API_KEY_PRUEBA;

    const [first, again] = [await applyLinearKeys(db), await applyLinearKeys(db)];

    expect([first, again, process.env.LINEAR_API_KEY_PRUEBA]).toEqual([1, 0, 'lin_sellada']);
    delete process.env.LINEAR_API_KEY_PRUEBA;
  });

  // #713: a key given in Ajustes, with no variable named, goes to one of its own.
  it("puts a Linear key made in Ajustes in a variable of its connection's own", async () => {
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await setConnectionCredential(db, linear, 'lin_de_ajustes', KEY, 'ana-dev');
    const env = `LINEAR_API_KEY_CONNECTION_${linear}`;

    await applyLinearKeys(db);

    expect(process.env[env]).toBe('lin_de_ajustes');
    delete process.env[env];
  });

  it('picks up a token changed in Integraciones while it runs, and nothing when it is the same', async () => {
    await setConnectionCredential(db, github, 'ghp_uno', KEY, 'test');
    await bootCredentials(db);
    const same = await refreshGithubToken(db);
    await setConnectionCredential(db, github, 'ghp_dos', KEY, 'ana-dev');

    const changed = await refreshGithubToken(db);

    expect([same, changed]).toEqual([false, true]);
    expect([mutable.githubToken, process.env.GH_TOKEN]).toEqual(['ghp_dos', 'ghp_dos']);
  });

  // #610: ronin's GitHub App as the code connection.
  describe('with the GitHub App', () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const app = { appId: '123', slug: 'ronin-tienda', installationId: '456', botId: '789' };
    const env = ['RONIN_GITHUB_LOGIN', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
    const before = { login: config.githubLogin, env: Object.fromEntries(env.map((k) => [k, process.env[k]])) };
    let minted: string[];

    beforeEach(() => {
      minted = [];
      vi.spyOn(installationTokens, 'token').mockImplementation(async () => {
        minted.push(`ghs_${minted.length + 1}`);
        return minted.at(-1)!;
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      (config as { githubLogin: string }).githubLogin = before.login;
      Object.assign(config.githubApp, { login: '', webhookSecret: '' });
      for (const k of env)
        if (before.env[k] === undefined) delete process.env[k];
        else process.env[k] = before.env[k];
    });

    it("works as the App's bot, with its installation's token, and its webhooks' secret", async () => {
      await setGithubApp(db, github, app, { privateKey, webhookSecret: 'whs' }, KEY, 'test');

      await bootCredentials(db);

      expect(config.githubToken).toBe('ghs_1');
      expect(process.env.GH_TOKEN).toBe('ghs_1');
      expect(config.githubLogin).toBe('ronin-tienda[bot]');
      expect(config.githubApp).toMatchObject({ login: 'ronin-tienda[bot]', webhookSecret: 'whs' });
      expect(process.env.GIT_AUTHOR_EMAIL).toBe('789+ronin-tienda[bot]@users.noreply.github.com');
      const row = await db.selectFrom('connections').select(['credential_kind', 'actor_profile', 'config']).where('id', '=', github).executeTakeFirstOrThrow();
      expect(row).toEqual({ credential_kind: 'app', actor_profile: 'app', config: { app, login: 'ronin-tienda[bot]', userId: '789' } });
    });

    it('takes the token minted again, and goes back to a token when one is set', async () => {
      await setGithubApp(db, github, app, { privateKey }, KEY, 'test');
      await bootCredentials(db);

      expect(await refreshGithubToken(db)).toBe(true);
      expect(config.githubToken).toBe('ghs_2');

      await setGithubToken(db, github, 'ghp_de_servicio', KEY, 'test');

      expect(await codeCredential(db, KEY)).toBe('ghp_de_servicio');
      const row = await db.selectFrom('connections').select(['credential_kind', 'actor_profile', 'config']).where('id', '=', github).executeTakeFirstOrThrow();
      expect(row).toEqual({ credential_kind: 'token', actor_profile: 'service_account', config: {} });
    });
  });
});
