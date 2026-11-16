import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { openCredential, setConnectionCredential, WORKSPACE_SLUG } from '@platform/integrations/registry/credentials.js';

const at = vi.hoisted(() => ({
  db: null as unknown,
  log: [] as Array<{ what: string; from: string; to: string }>,
  // What Linear answers for each key.
  keys: {} as Record<string, { org: { name: string; urlKey: string }; teams: Array<{ id: string; key: string; name: string }> }>,
}));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('./settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
vi.mock('@platform/linear/linear-api.js', async (original) => ({
  ...(await original<object>()),
  checkLinearKey: async (key: string) => (at.keys[key] ? { ok: true, user: 'Ana', ...at.keys[key] } : { ok: false, error: 'Linear no reconoce la key' }),
}));

const { linearView, setLinearKey, setLinearTeam } = await import('./linear.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };
const ENG = { id: 't-eng', key: 'ENG', name: 'Ingeniería' };
const OPS = { id: 't-ops', key: 'OPS', name: 'Operaciones' };

// Linear in a workspace (#501, PR 1 of the plan of 16 Nov), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('Linear in Ajustes → Workspaces', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const saved = { key: mutable.connectionsKey, env: process.env.LINEAR_API_KEY_NORTHWIND };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'works', 'requests', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    at.log.length = 0;
    at.keys = {
      lin_northwind: { org: { name: 'Northwind', urlKey: 'northwind' }, teams: [ENG, OPS] },
      lin_contoso: { org: { name: 'Contoso', urlKey: 'contoso' }, teams: [{ id: 't-web', key: 'WEB', name: 'Web' }] },
    };
    mutable.connectionsKey = KEY;
    const workspace = (
      await db.insertInto('workspaces').values({ slug: WORKSPACE_SLUG, name: 'ronin', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace, repo: 'northwind/tienda', config: JSON.stringify({ linear: { apiKeyEnv: 'LINEAR_API_KEY_NORTHWIND' } }) })
      .execute();
  });

  afterEach(() => {
    mutable.connectionsKey = saved.key;
    process.env.LINEAR_API_KEY_NORTHWIND = saved.env;
  });

  const linearOfRepos = async () =>
    (
      await db
        .insertInto('connections')
        .values({
          integration: 'linear',
          name: 'Linear · LINEAR_API_KEY_NORTHWIND',
          roles: ['issues'],
          credential_kind: 'api_key',
          config: JSON.stringify({ importKey: 'linear:LINEAR_API_KEY_NORTHWIND', apiKeyEnv: 'LINEAR_API_KEY_NORTHWIND' }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

  it('keeps a key only if Linear answers it, in a new connection of its organization, and takes a lone team', async () => {
    await expect(setLinearKey('ana-dev', { key: 'lin_malo' })).rejects.toThrow('Linear no reconoce la key');

    await setLinearKey('ana-dev', { key: ' lin_contoso ' });

    const [row] = await db.selectFrom('connections').selectAll().execute();
    const view = await linearView(db);
    expect(row).toMatchObject({ integration: 'linear', name: 'Linear · Contoso', config: { org: 'contoso' } });
    expect(openCredential(row.credential_sealed, KEY)).toBe('lin_contoso');
    expect(view.scope).toEqual({ connectionId: row.id, teamId: 't-web', teamKey: 'WEB', teamName: 'Web' });
    expect(at.log).toEqual([
      { what: 'Integraciones · Linear · key', from: 'sin key', to: 'de Contoso' },
      { what: 'Integraciones · Linear · equipo', from: 'sin elegir', to: 'Web (WEB)' },
    ]);
    expect(JSON.stringify(at.log)).not.toContain('lin_');
  });

  it("seals a key of repos.json's organization into its connection, where the code of today reads it, and suggests it", async () => {
    const id = await linearOfRepos();
    await setConnectionCredential(db, id, 'lin_northwind', KEY, 'test');

    await setLinearKey('ana-dev', { key: 'lin_northwind' });

    const view = await linearView(db);
    expect(await db.selectFrom('connections').select('id').execute()).toEqual([{ id }]);
    expect(process.env.LINEAR_API_KEY_NORTHWIND).toBe('lin_northwind');
    expect(view.suggested).toBe(id);
    expect(view.scope).toBeNull();
    expect(view.connections).toEqual([
      expect.objectContaining({ id, credential: true, apiKeyEnv: 'LINEAR_API_KEY_NORTHWIND', check: expect.objectContaining({ ok: true }) }),
    ]);
  });

  it("chooses the workspace's team among the ones the key sees", async () => {
    const id = await linearOfRepos();
    await setConnectionCredential(db, id, 'lin_northwind', KEY, 'test');

    await expect(setLinearTeam('ana-dev', { connection: id, team: 't-otro' })).rejects.toThrow('ese equipo no está');
    await setLinearTeam('ana-dev', { connection: id, team: 't-ops' });

    const events = await db.selectFrom('events').select(['kind', 'payload']).where('kind', '=', 'workspace.linear_team').execute();
    expect((await linearView(db)).scope).toEqual({ connectionId: id, teamId: 't-ops', teamKey: 'OPS', teamName: 'Operaciones' });
    expect(events).toEqual([{ kind: 'workspace.linear_team', payload: { by: 'ana-dev', team: 'OPS' } }]);
  });
});
