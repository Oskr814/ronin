import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { loadRepos } from '@platform/config/repos.js';
import { editRepo } from '../repos.js';

// Ajustes → the repo, with the repos in the database (#662). Invented repos.
if (TEST_DATABASE_URL) {
  let db: Db;
  let drop: () => Promise<void>;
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

  it('changes a repo in the base, its checkout too, checked as loadRepos reads it', async () => {
    const { id: workspace } = await db
      .insertInto('workspaces')
      .values({ slug: 'acme', name: 'Acme', issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const entry = { productRepo: 'acme/tienda', productRepoPath: '/repos/acme/tienda/repo' };
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace, repo: entry.productRepo, config: JSON.stringify(entry) })
      .execute();

    await editRepo('ana-dev', 'acme/tienda', { autoMerge: false }, await loadRepos());
    await editRepo('ana-dev', 'acme/tienda', { productRepoPath: '/repos/otra/repo' }, await loadRepos());
    const refused = editRepo('ana-dev', 'acme/tienda', { productRepoPath: 'relativa' }, await loadRepos());

    await expect(refused).rejects.toThrow('ruta absoluta');
    expect(await loadRepos()).toEqual([{ productRepo: 'acme/tienda', productRepoPath: '/repos/otra/repo', autoMerge: false }]);
  });
} else {
  it.skip('needs TEST_DATABASE_URL', () => {});
}
