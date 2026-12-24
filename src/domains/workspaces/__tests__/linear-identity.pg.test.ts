import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { readTeam } from '@domains/access/team.js';
import { seedTeam } from '@domains/access/testing.js';
import { saveProfile } from '@domains/access/profile.js';
import { jiraProjects, linearTeams } from '../tracker-people.js';

const jira = vi.hoisted(() => ({ connection: '' }));

vi.mock('@platform/integrations/registry/registry.js', async (original) => ({
  ...(await original<object>()),
  connectionRegistry: () => ({
    resolve: async (id: string) =>
      id === jira.connection
        ? { assignable: async () => [{ id: 'a1', name: 'Ana' }] }
        : { planning: async () => ({ projects: [], cycles: [], people: [{ id: 'u1', name: 'Ana' }] }) },
  }),
}));

// Who someone is in Linear, by workspace (#713): the team the workspace
// chose, read by its connection. Invented people.
describe.skipIf(!TEST_DATABASE_URL)('who someone is in Linear, by workspace', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const ENTRIES = [{ productRepo: 'contoso/web', productRepoPath: '/x' }];

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });
  beforeEach(async () => {
    setDb(db);
    for (const table of ['team_members', 'users', 'projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
    const { id: connection } = await db
      .insertInto('connections')
      .values({ integration: 'linear', name: 'Linear', roles: ['issues'], credential_kind: 'api_key', config: '{"org":"contoso-org"}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const scope = { linear: { connectionId: connection, teamId: 't1', teamKey: 'SAN', teamName: 'Sandbox' } };
    const { id: workspace } = await db
      .insertInto('workspaces')
      .values({ slug: 'contoso', name: 'Contoso', issues_scope: JSON.stringify(scope) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('projects').values({ workspace_id: workspace, repo: 'contoso/web', config: '{}' }).execute();
  });

  it("lists the workspace's team, and a choice there replaces the one made repo by repo", async () => {
    await seedTeam({ people: { 'ana-dev': { linear: { 'contoso/web': { id: 'u1', name: 'Ana' } } } } });

    const teams = await linearTeams(ENTRIES, Date.now() + 1);
    await saveProfile('ana-dev', { linear: { key: 'contoso', id: 'u1' } }, { linear: teams });

    expect(teams).toEqual([
      { key: 'contoso', name: 'Contoso', repos: ['contoso/web'], team: 'SAN', workspace: 'contoso-org', people: [{ id: 'u1', name: 'Ana' }] },
    ]);
    expect((await readTeam()).people['ana-dev']!.linear).toEqual({ contoso: { id: 'u1', name: 'Ana' } });
  });

  it('lists who the JIRA project can assign, and tells what waited for that choice (#1371)', async () => {
    const { id: connection } = await db
      .insertInto('connections')
      .values({ integration: 'jira', name: 'JIRA', roles: ['issues'], credential_kind: 'api_key', config: '{"site":"https://contoso.atlassian.net"}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    jira.connection = connection;
    await db
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify({ jira: { connectionId: connection, projectKey: 'APP', projectName: 'Aplicación' } }) })
      .execute();
    const told: string[] = [];

    const projects = await jiraProjects(ENTRIES);
    const choose = (id: string | null) =>
      saveProfile('ana-dev', { jira: { key: 'contoso', id } }, { jira: projects }, async (tracker, workspace) => told.push(`${tracker}:${workspace}`));
    await choose('a1');
    const chosen = (await readTeam()).people['ana-dev']!.jira;
    await choose(null);

    expect(projects).toEqual([
      { key: 'contoso', name: 'Contoso', repos: ['contoso/web'], team: 'APP', workspace: 'contoso.atlassian.net', people: [{ id: 'a1', name: 'Ana' }] },
    ]);
    expect(chosen).toEqual({ contoso: { id: 'a1', name: 'Ana' } });
    expect(told).toEqual(['jira:contoso']);
    expect((await readTeam()).people['ana-dev']!.jira).toBeUndefined();
    await expect(choose('a9')).rejects.toThrow('Esa persona no está en el proyecto de JIRA.');
  });
});
