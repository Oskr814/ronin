import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { importReposFile, reposInDb, saveRepoConfig } from './repos-store.js';
import { loadRepos, validateRepos } from './repos.js';

// The repos in the database (#662): imported from repos.json once, read and
// written there after. Invented repos.
if (TEST_DATABASE_URL) {
  let db: Db;
  let drop: () => Promise<void>;
  let dir: string;
  let file: string;
  const entry = (repo: string, over: Record<string, unknown> = {}) => ({ productRepo: repo, productRepoPath: `/repos/${repo}/repo`, ...over });
  const write = (list: unknown) => writeFile(file, JSON.stringify(list));
  const exists = (path: string) =>
    stat(path).then(
      () => true,
      () => false,
    );

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  beforeEach(async () => {
    setDb(db);
    await db.deleteFrom('projects').execute();
    dir = await mkdtemp(join(tmpdir(), 'repos-'));
    file = join(dir, 'repos.json');
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  describe('importReposFile', () => {
    it('brings the file in the first time, the file winning, and keeps it as a backup', async () => {
      await write([entry('acme/tienda', { autoMerge: false }), entry('acme/web')]);

      const done = await importReposFile(db, file, validateRepos);

      expect(done).toEqual({ added: ['acme/tienda', 'acme/web'], updated: [] });
      expect((await reposInDb(db))?.map((e) => e.productRepo)).toEqual(['acme/tienda', 'acme/web']);
      expect([await exists(file), await exists(`${file}.importado`)]).toEqual([false, true]);
      await rm(dir, { recursive: true });
    });

    it('after that, only adds what the base lacks: a file written again undoes nothing', async () => {
      await write([entry('acme/tienda')]);
      await importReposFile(db, file, validateRepos);
      await saveRepoConfig(db, 'acme/tienda', entry('acme/tienda', { autoMerge: false }));
      await write([entry('acme/tienda'), entry('acme/web')]);

      const done = await importReposFile(db, file, validateRepos);

      expect(done).toEqual({ added: ['acme/web'], updated: [] });
      expect((await reposInDb(db))?.[0]).toEqual(entry('acme/tienda', { autoMerge: false }));
      await write([entry('acme/tienda'), entry('acme/web')]);
      expect(await importReposFile(db, file, validateRepos)).toEqual({ added: [], updated: [] });
      // Nothing new: it goes, with no backup.
      expect(await exists(file)).toBe(false);
      await rm(dir, { recursive: true });
    });

    it('refuses a file that doesn’t pass, and leaves it where it was', async () => {
      await write([{ productRepo: 'acme/tienda' }]);

      await expect(importReposFile(db, file, validateRepos)).rejects.toThrow('productRepoPath');

      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([{ productRepo: 'acme/tienda' }]);
      expect(await reposInDb(db)).toBeNull();
      await rm(dir, { recursive: true });
    });
  });

  it('loadRepos reads the base once it has them', async () => {
    await write([entry('acme/tienda')]);
    await importReposFile(db, file, validateRepos);
    await saveRepoConfig(db, 'acme/tienda', entry('acme/tienda', { concurrency: 2 }));

    const repos = await loadRepos();

    expect(repos).toEqual([entry('acme/tienda', { concurrency: 2 })]);
    await rm(dir, { recursive: true });
  });

  // #713: each repo runs on its workspace's agent, with its model and effort.
  it("runs each repo on its workspace's default agent, with the workspace's model and effort over its own", async () => {
    await write([entry('acme/tienda', { claudeConfigDir: '/claude/acme', agent: { model: 'haiku', effort: 'low' } }), entry('acme/web')]);
    await importReposFile(db, file, validateRepos);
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
    await rm(dir, { recursive: true });
  });

  // #713: a workspace's Linear is its repos' too, over the key each named.
  it("reads Linear for each repo with its workspace's connection, keeping its projects by app", async () => {
    await write([entry('acme/tienda', { linear: { apiKeyEnv: 'LINEAR_API_KEY_VIEJA', explorationProject: { web: 'Exploración' } } }), entry('acme/web')]);
    await importReposFile(db, file, validateRepos);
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
    await rm(dir, { recursive: true });
  });
} else {
  it.skip('needs TEST_DATABASE_URL', () => {});
}
