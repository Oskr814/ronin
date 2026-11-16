import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { applyLinearKeys, bootCredentials, refreshGithubToken } from './boot.js';
import { codeCredential, setConnectionCredential, WORKSPACE_SLUG } from './credentials.js';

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

  it('picks up a token changed in Integraciones while it runs, and nothing when it is the same', async () => {
    await setConnectionCredential(db, github, 'ghp_uno', KEY, 'test');
    await bootCredentials(db);
    const same = await refreshGithubToken(db);
    await setConnectionCredential(db, github, 'ghp_dos', KEY, 'ana-dev');

    const changed = await refreshGithubToken(db);

    expect([same, changed]).toEqual([false, true]);
    expect([mutable.githubToken, process.env.GH_TOKEN]).toEqual(['ghp_dos', 'ghp_dos']);
  });
});
