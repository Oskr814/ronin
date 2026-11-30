import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/access.js';

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
  requireDb: () => db!,
}));

const { followsRoutes } = await import('../routes.js');

const SEES: Access = { admin: false, repos: [{ repo: 'contoso/contoso', permission: 'push' }] };
const call = (path: string, init?: RequestInit, login = 'ana') =>
  followsRoutes().request(path, init, { session: { login, token: 't' }, access: SEES } as never);
const put = (entry: Record<string, unknown>) => call('/', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(entry) });

// /api/follows, against a real Postgres: each person's own list, of the repos they see.
describe.skipIf(!TEST_DATABASE_URL)('the follows routes', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });
  afterAll(async () => drop());

  it('follows an issue, lists it only to whoever followed it, and stops following it by its encoded id', async () => {
    const followed = await put({ item: 'contoso/contoso#12', kind: 'issue', repo: 'contoso/contoso', title: 'El total' });
    const mine = await (await call('/')).json();
    const theirs = await (await call('/', undefined, 'luis')).json();
    await call(`/${encodeURIComponent('contoso/contoso#12')}`, { method: 'DELETE' });
    const after = await (await call('/')).json();

    expect(followed.status).toBe(200);
    expect(mine.follows.map((f: { item: string }) => f.item)).toEqual(['contoso/contoso#12']);
    expect(theirs.follows).toEqual([]);
    expect(after.follows).toEqual([]);
  });

  it('refuses what is not an issue, a change or a request, and a repo the person does not see', async () => {
    const kind = await put({ item: 'x', kind: 'meeting', repo: 'contoso/contoso' });
    const repo = await put({ item: 'northwind/shoppingcart#1', kind: 'issue', repo: 'northwind/shoppingcart' });

    expect([kind.status, repo.status]).toEqual([400, 403]);
    expect((await kind.json()).error).toBe('Solo se sigue un issue, un cambio o un pedido.');
  });
});
