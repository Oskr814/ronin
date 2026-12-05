import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { readTeam } from '@domains/access/team.js';
import { seedTeam } from '@domains/access/testing.js';
import { saveProfile } from '@domains/access/profile.js';
import { linearTeams } from '../settings.js';

// Who someone is in Linear, by workspace (#713): the team the workspace
// chose, read with its connection's key. Invented people.
describe.skipIf(!TEST_DATABASE_URL)('who someone is in Linear, by workspace', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let env = '';
  const ENTRIES = [{ productRepo: 'contoso/web', productRepoPath: '/x' }];

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    delete process.env[env];
    vi.unstubAllGlobals();
    await drop();
  });
  beforeEach(async () => {
    setDb(db);
    for (const table of ['team_members', 'users', 'projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
    const { id: connection } = await db
      .insertInto('connections')
      .values({ integration: 'linear', name: 'Linear', roles: ['issues'], credential_kind: 'api_key', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const scope = { linear: { connectionId: connection, teamId: 't1', teamKey: 'SAN', teamName: 'Sandbox' } };
    const { id: workspace } = await db
      .insertInto('workspaces')
      .values({ slug: 'contoso', name: 'Contoso', issues_scope: JSON.stringify(scope) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('projects').values({ workspace_id: workspace, repo: 'contoso/web', config: '{}' }).execute();
    env = `LINEAR_API_KEY_CONNECTION_${connection}`;
    process.env[env] = 'lin_de_contoso';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { variables: { id?: string } };
        const team = {
          key: 'SAN',
          organization: { urlKey: 'contoso-org' },
          members: {
            nodes: [
              { id: 'u1', name: 'Ana', active: true },
              { id: 'u2', name: 'Beto', active: false },
            ],
          },
        };
        return new Response(JSON.stringify({ data: body.variables.id === 't1' ? { team } : {} }), { status: 200 });
      }),
    );
  });

  it("lists the workspace's team, and a choice there replaces the one made repo by repo", async () => {
    await seedTeam({ people: { 'ana-dev': { linear: { 'contoso/web': { id: 'u1', name: 'Ana' } } } } });

    const teams = await linearTeams(ENTRIES, Date.now() + 1);
    await saveProfile('ana-dev', { linear: { key: 'contoso', id: 'u1' } }, teams);

    expect(teams).toEqual([
      { key: 'contoso', name: 'Contoso', repos: ['contoso/web'], team: 'SAN', workspace: 'contoso-org', people: [{ id: 'u1', name: 'Ana' }] },
    ]);
    expect((await readTeam()).people['ana-dev']!.linear).toEqual({ contoso: { id: 'u1', name: 'Ana' } });
  });
});
