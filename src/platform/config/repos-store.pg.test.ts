import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { reposInDb, saveRepoConfig } from './repos-store.js';
import { loadRepos } from './repos.js';

// The repos in the database (#662): added from Ajustes, read and written
// there. Invented repos.
if (TEST_DATABASE_URL) {
  let db: Db;
  let drop: () => Promise<void>;
  const entry = (repo: string, over: Record<string, unknown> = {}) => ({ productRepo: repo, productRepoPath: `/repos/${repo}/repo`, ...over });
  // Each repo as Ajustes leaves it: a project in a workspace.
  const seed = async (list: Array<Record<string, unknown> & { productRepo: string }>) => {
    const workspace =
      (await db.selectFrom('workspaces').select('id').where('slug', '=', 'tienda').executeTakeFirst()) ??
      (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow());
    for (const e of list)
      await db
        .insertInto('projects')
        .values({ workspace_id: workspace.id, repo: e.productRepo, config: JSON.stringify(e) })
        .execute();
  };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  beforeEach(async () => {
    setDb(db);
    await db.deleteFrom('projects').execute();
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  it('loadRepos is empty while the base has no repos', async () => {
    const repos = await loadRepos();

    expect(repos).toEqual([]);
    expect(await reposInDb(db)).toBeNull();
  });

  it('loadRepos reads the base once it has them', async () => {
    await seed([entry('acme/tienda')]);
    await saveRepoConfig(db, 'acme/tienda', entry('acme/tienda', { concurrency: 2 }));

    const repos = await loadRepos();

    expect(repos).toEqual([entry('acme/tienda', { concurrency: 2 })]);
  });

  // #713: each repo runs on its workspace's agent, with its model and effort.
  it("runs each repo on its workspace's default agent, with the workspace's model and effort over its own", async () => {
    await seed([entry('acme/tienda', { claudeConfigDir: '/claude/acme', agent: { model: 'haiku', effort: 'low' } }), entry('acme/web')]);
    const { id: agent } = await db
      .insertInto('connections')
      .values({
        integration: 'claude',
        name: 'Claude · equipo',
        roles: ['agent'],
        credential_kind: 'subscription',
        config: JSON.stringify({ account: 'equipo', claudeConfigDir: '/claude/equipo' }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .updateTable('workspaces')
      .set({ default_agent_connection_id: agent, agent: JSON.stringify({ model: 'opus' }) })
      .execute();

    const repos = await loadRepos();

    expect(repos.map((r) => [r.productRepo, r.claudeConfigDir, r.agent])).toEqual([
      ['acme/tienda', '/claude/equipo', { model: 'opus', effort: 'low' }],
      ['acme/web', '/claude/equipo', { model: 'opus' }],
    ]);
    await db.updateTable('workspaces').set({ default_agent_connection_id: null, agent: '{}' }).execute();
    await db.deleteFrom('connections').where('id', '=', agent).execute();
  });

  // #921: a workspace whose agent is a Codex account runs its repos on it.
  it("runs each repo on its workspace's Codex account when that's its default agent", async () => {
    // Arrange
    await seed([entry('acme/tienda', { claudeConfigDir: '/claude/acme' })]);
    const { id: agent } = await db
      .insertInto('connections')
      .values({
        integration: 'codex',
        name: 'Codex · equipo',
        roles: ['agent'],
        credential_kind: 'subscription',
        config: JSON.stringify({ account: 'equipo', codexHome: '/codex/equipo' }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.updateTable('workspaces').set({ default_agent_connection_id: agent }).execute();

    // Act
    const repos = await loadRepos();

    // Assert
    expect(repos.map((r) => [r.productRepo, r.codex, r.claudeConfigDir])).toEqual([['acme/tienda', { account: 'equipo', home: '/codex/equipo' }, undefined]]);
    await db.updateTable('workspaces').set({ default_agent_connection_id: null }).execute();
    await db.deleteFrom('connections').where('id', '=', agent).execute();
  });

  // #713: a workspace's Linear is its repos' too, over the key each named.
  it("reads Linear for each repo with its workspace's connection, keeping its projects by app", async () => {
    await seed([entry('acme/tienda', { linear: { apiKeyEnv: 'LINEAR_API_KEY_VIEJA', explorationProject: { web: 'Exploración' } } }), entry('acme/web')]);
    const { id: linear } = await db
      .insertInto('connections')
      .values({ integration: 'linear', name: 'Linear', roles: ['issues'], credential_kind: 'api_key', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const scope = { linear: { connectionId: linear, teamId: 't1', teamKey: 'ENG', teamName: 'Ingeniería' } };
    await db
      .updateTable('workspaces')
      .set({ issues_scope: JSON.stringify(scope) })
      .execute();

    const repos = await loadRepos();

    expect(repos.map((r) => [r.productRepo, r.linear])).toEqual([
      ['acme/tienda', { apiKeyEnv: `LINEAR_API_KEY_CONNECTION_${linear}`, explorationProject: { web: 'Exploración' } }],
      ['acme/web', { apiKeyEnv: `LINEAR_API_KEY_CONNECTION_${linear}` }],
    ]);
    await db.updateTable('workspaces').set({ issues_scope: '{}' }).execute();
    await db.deleteFrom('connections').where('id', '=', linear).execute();
  });
} else {
  it.skip('needs TEST_DATABASE_URL', () => {});
}
