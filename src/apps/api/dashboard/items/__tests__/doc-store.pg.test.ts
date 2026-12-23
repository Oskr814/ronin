import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { loadItemDoc, pruneItemDocs, saveItemDoc } from '../doc-store.js';
import type { ItemDetail } from '../types.js';

// The page of an issue or a pull request, kept in the base (#1293).
describe.skipIf(!TEST_DATABASE_URL)('the stored page of an item', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const KEY = 'northwind/shoppingcart#issue4::';
  const doc: ItemDetail = {
    fetchedAt: '2026-12-22T10:00:00.000Z',
    issue: {
      number: 4,
      title: 'El total',
      body: 'No aplica el descuento',
      author: 'ana',
      createdAt: '2026-12-20T10:00:00.000Z',
      url: 'https://github.com/northwind/shoppingcart/issues/4',
      state: 'OPEN',
      comments: [],
    },
  };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => void (await db.deleteFrom('item_docs').execute()));

  it('comes back as it was read, the last one, without the error of a read that failed', async () => {
    // Arrange
    await saveItemDoc(db, KEY, { ...doc, fetchedAt: '2026-12-21T10:00:00.000Z' });

    // Act
    await saveItemDoc(db, KEY, { ...doc, error: 'GitHub no responde' });

    // Assert
    expect(await loadItemDoc(db, KEY)).toEqual(doc);
    expect(await loadItemDoc(db, 'northwind/shoppingcart#issue5::')).toBeNull();
  });

  it('forgets the ones nobody opened in a month', async () => {
    // Arrange
    await saveItemDoc(db, KEY, doc);
    await saveItemDoc(db, 'northwind/shoppingcart#pr12::12', doc);
    await db
      .updateTable('item_docs')
      .set({ used_at: new Date(Date.now() - 31 * 24 * 60 * 60_000).toISOString() })
      .where('key', '=', KEY)
      .execute();

    // Act
    const gone = await pruneItemDocs(db);

    // Assert
    expect(gone).toBe(1);
    expect(await loadItemDoc(db, KEY)).toBeNull();
  });
});
