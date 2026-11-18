import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { importReposFile } from '@platform/config/repos-store.js';
import { loadRepos, validateRepos } from '@platform/config/repos.js';
import { editRepo } from './repos.js';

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
    const dir = await mkdtemp(join(tmpdir(), 'repos-'));
    const file = join(dir, 'repos.json');
    await writeFile(file, JSON.stringify([{ productRepo: 'acme/tienda', productRepoPath: '/repos/acme/tienda/repo' }]));
    await importReposFile(db, file, validateRepos);

    await editRepo('ana-dev', 'acme/tienda', { autoMerge: false }, await loadRepos());
    await editRepo('ana-dev', 'acme/tienda', { productRepoPath: '/repos/otra/repo' }, await loadRepos());
    const refused = editRepo('ana-dev', 'acme/tienda', { productRepoPath: 'relativa' }, await loadRepos());

    await expect(refused).rejects.toThrow('ruta absoluta');
    expect(await loadRepos()).toEqual([{ productRepo: 'acme/tienda', productRepoPath: '/repos/otra/repo', autoMerge: false }]);
    await rm(dir, { recursive: true });
  });
} else {
  it.skip('needs TEST_DATABASE_URL', () => {});
}
