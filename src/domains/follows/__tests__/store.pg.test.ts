import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { follow, listFollows, unfollow } from '../store.js';

// What each person follows (Siguiendo), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('follows', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('follows').execute();
  });

  it('keeps each person their own list, the last followed first', async () => {
    await follow(db, 'ana', { item: 'contoso/contoso#12', kind: 'issue', repo: 'contoso/contoso', title: 'El total' });
    await follow(db, 'ana', { item: 'P-4', kind: 'request', repo: 'contoso/contoso', title: 'Un filtro' });
    await follow(db, 'luis', { item: 'contoso/contoso#20', kind: 'pr', repo: 'contoso/contoso', title: 'Otro' });

    const ana = await listFollows(db, 'ana');

    expect(ana.map((f) => f.item)).toEqual(['P-4', 'contoso/contoso#12']);
    expect(ana[1]).toMatchObject({ kind: 'issue', repo: 'contoso/contoso', title: 'El total' });
  });

  it('follows the same one again without repeating it, with its new title, and stops following it', async () => {
    await follow(db, 'ana', { item: 'contoso/contoso#12', kind: 'issue', repo: 'contoso/contoso', title: 'El total' });
    await follow(db, 'ana', { item: 'contoso/contoso#12', kind: 'issue', repo: 'contoso/contoso', title: 'El total, con envío' });

    const again = await listFollows(db, 'ana');
    await unfollow(db, 'ana', 'contoso/contoso#12');
    const after = await listFollows(db, 'ana');

    expect(again.map((f) => f.title)).toEqual(['El total, con envío']);
    expect(after).toEqual([]);
  });
});
