import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { openCredential, setConnectionCredential } from '@platform/integrations/registry/credentials.js';

// The slug of the workspace these tests make (#662: none is special).
const WORKSPACE_SLUG = 'default';

const at = vi.hoisted(() => ({
  db: null as unknown,
  log: [] as Array<{ what: string; from: string; to: string }>,
  // What Linear answers for each key.
  keys: {} as Record<string, { org: { name: string; urlKey: string }; teams: Array<{ id: string; key: string; name: string }> }>,
}));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db, requireDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));
vi.mock('@platform/linear/linear-api.js', async (original) => ({
  ...(await original<object>()),
  checkLinearKey: async (key: string) => (at.keys[key] ? { ok: true, user: 'Ana', ...at.keys[key] } : { ok: false, error: 'Linear no reconoce la key' }),
}));

const { linearView, removeLinear, setLinearKey, setLinearTeam } = await import('../linear.js');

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
      { what: 'Integraciones · Linear · conexión', from: 'sin conectar', to: 'Contoso' },
      { what: 'Integraciones · Linear · equipo', from: 'sin elegir', to: 'Web (WEB)' },
    ]);
    expect(JSON.stringify(at.log)).not.toContain('lin_');
  });

  // #713: a workspace has one Linear organization; another goes in after Quitar.
  it('refuses another key while the workspace has its connection, also the one its repos.json named, and takes it out', async () => {
    const id = await linearOfRepos();
    await setConnectionCredential(db, id, 'lin_northwind', KEY, 'test');
    await db.updateTable('workspaces').set({ issues_connection_id: id }).execute();
    const before = await linearView(db);

    const refused = await setLinearKey('ana-dev', { key: 'lin_contoso' }).catch((error: Error) => error.message);
    await removeLinear('ana-dev');
    const after = await linearView(db);
    const project = await db.selectFrom('projects').select('config').executeTakeFirstOrThrow();
    const row = await db.selectFrom('workspaces').select(['issues_connection_id', 'issues_scope']).executeTakeFirstOrThrow();
    const connection = await db.selectFrom('connections').select(['disabled_at', 'credential_sealed']).where('id', '=', id).executeTakeFirstOrThrow();
    await setLinearKey('ana-dev', { key: 'lin_contoso' });

    expect(before.connections).toEqual([
      expect.objectContaining({ id, credential: true, check: expect.objectContaining({ org: { name: 'Northwind', urlKey: 'northwind' } }) }),
    ]);
    expect(refused).toBe('este workspace ya tiene Linear conectado (Northwind): quítalo antes de conectar otra key');
    expect(after.connections).toEqual([]);
    expect(project.config).toEqual({});
    expect(row).toEqual({ issues_connection_id: null, issues_scope: {} });
    expect(connection).toMatchObject({ credential_sealed: null, disabled_at: expect.any(Date) });
    expect((await linearView(db)).scope).toMatchObject({ teamKey: 'WEB' });
    expect(at.log.map((l) => [l.from, l.to])).toEqual([
      ['Linear · LINEAR_API_KEY_NORTHWIND', 'sin conectar'],
      ['sin conectar', 'Contoso'],
      ['sin elegir', 'Web (WEB)'],
    ]);
  });

  it('joins the connection another workspace has for the same organization, without touching its key', async () => {
    await setLinearKey('ana-dev', { key: 'lin_contoso' });
    await db.insertInto('workspaces').values({ slug: 'contoso', name: 'Contoso', issues_scope: '{}' }).execute();
    at.keys.lin_contoso_otra = at.keys.lin_contoso;

    await setLinearKey('ana-dev', { key: 'lin_contoso_otra' }, 'contoso');
    await removeLinear('ana-dev', 'contoso');

    const rows = await db.selectFrom('connections').select(['id', 'credential_sealed', 'disabled_at']).execute();
    expect(rows).toHaveLength(1);
    expect(openCredential(rows[0].credential_sealed, KEY)).toBe('lin_contoso');
    expect(rows[0].disabled_at).toBeNull();
    expect((await linearView(db, WORKSPACE_SLUG)).connections).toHaveLength(1);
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
