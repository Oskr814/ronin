import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { loadRepoRead, saveRepoRead, type RepoRead } from '../repo-store.js';

// What the dashboard lists of a repository, kept in the base (#1293),
// against a real Postgres: it comes back as it was read.
describe.skipIf(!TEST_DATABASE_URL)('the stored read of a repository', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const REPO = 'northwind/shoppingcart';
  const read = (over: Partial<RepoRead> = {}): RepoRead => ({
    repo: REPO,
    fetchedAt: '2026-12-22T10:00:00.000Z',
    openIssues: [
      { number: 9, title: 'Cupones', url: 'https://github.com/northwind/shoppingcart/issues/9' },
      { number: 4, title: 'El total', url: 'https://github.com/northwind/shoppingcart/issues/4' },
    ],
    prs: [
      {
        number: 12,
        title: 'Aplica el descuento',
        url: 'https://github.com/northwind/shoppingcart/pull/12',
        author: 'ana',
        isDraft: false,
        headRefName: 'fix/descuento',
        baseRefName: 'main',
        reviewDecision: 'APPROVED',
        checks: [{ name: 'test', outcome: 'passed' }],
        mergeable: 'MERGEABLE',
        headRefOid: 'abc123',
      },
    ],
    closing: { 12: [4] },
    closed: { 3: 'completed', 5: 'not_planned', 7: 'merged', 8: 'closed' },
    closedTitles: { 3: 'Exportar', 7: 'Exporta a Excel' },
    closedBy: { 3: 7 },
    ...over,
  });

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => void (await db.deleteFrom('repo_reads').execute()));

  it('comes back as it was read, in the same order', async () => {
    // Act
    await saveRepoRead(db, read());

    // Assert
    expect(await loadRepoRead(db, REPO)).toEqual(read());
  });

  it('has nothing of a repository never read', async () => {
    expect(await loadRepoRead(db, REPO)).toBeNull();
  });

  it('replaces the read before it, and leaves the other repositories alone', async () => {
    // Arrange
    await saveRepoRead(db, read());
    await saveRepoRead(db, read({ repo: 'northwind/pagos' }));

    // Act
    await saveRepoRead(db, read({ prs: [], closing: {}, closed: { 12: 'merged' }, closedTitles: {}, closedBy: {}, openIssues: [] }));

    // Assert
    expect(await loadRepoRead(db, REPO)).toMatchObject({ prs: [], openIssues: [], closed: { 12: 'merged' } });
    expect((await loadRepoRead(db, 'northwind/pagos'))?.prs).toHaveLength(1);
  });

  it('takes two saves at once: one of the two stays whole', async () => {
    // Act
    await Promise.all([saveRepoRead(db, read()), saveRepoRead(db, read({ prs: [], closing: {} }))]);

    // Assert
    expect([0, 1]).toContain((await loadRepoRead(db, REPO))!.prs.length);
  });
});
