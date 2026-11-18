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

  it('Ajustes changes a repo in the base, its checkout too, checked as loadRepos reads it', async () => {
    const { editRepo } = await import('../../domains/settings/repos.js');
    await write([entry('acme/tienda')]);
    await importReposFile(db, file, validateRepos);

    await editRepo('ana-dev', 'acme/tienda', { autoMerge: false }, await loadRepos());
    await editRepo('ana-dev', 'acme/tienda', { productRepoPath: '/repos/otra/repo' }, await loadRepos());
    const refused = editRepo('ana-dev', 'acme/tienda', { productRepoPath: 'relativa' }, await loadRepos());

    await expect(refused).rejects.toThrow('ruta absoluta');
    expect(await loadRepos()).toEqual([{ productRepo: 'acme/tienda', productRepoPath: '/repos/otra/repo', autoMerge: false }]);
    await rm(dir, { recursive: true });
  });

  it('loadRepos reads the base once it has them', async () => {
    await write([entry('acme/tienda')]);
    await importReposFile(db, file, validateRepos);
    await saveRepoConfig(db, 'acme/tienda', entry('acme/tienda', { concurrency: 2 }));

    const repos = await loadRepos();

    expect(repos).toEqual([entry('acme/tienda', { concurrency: 2 })]);
    await rm(dir, { recursive: true });
  });
} else {
  it.skip('needs TEST_DATABASE_URL', () => {});
}
