import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));

const { versionRoutes } = await import('./version.js');

const call = (path: string, init?: RequestInit, login = 'ana', admin = true) =>
  versionRoutes().request(path, init, { session: { login, token: 't' }, access: { admin, repos: [] } } as never);
const seen = (version: string, login = 'ana') =>
  call('/seen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }) }, login);

// /api/version, against a real Postgres: who was told of which version.
describe.skipIf(!TEST_DATABASE_URL)('the version routes', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });
  afterAll(async () => drop());

  it('remembers the last version each person was told of', async () => {
    await seen('v2026.12.25-2');
    await seen('v2026.12.26-1');

    const ana = await (await call('/')).json();
    const luis = await (await call('/', undefined, 'luis')).json();

    expect(ana.seen).toBe('v2026.12.26-1');
    expect(luis.seen).toBeNull();
  });

  it('updates only to a pending version', async () => {
    const done = await call('/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 'v2026.12.26-1' }) });

    expect(done.status).toBe(409);
    expect((await done.json()).error).toBe('Esa versión no está entre las pendientes.');
  });

  it('is only for admins, and takes only a version', async () => {
    const member = await call('/', undefined, 'beto', false);
    const other = await seen('cualquier cosa');

    expect([member.status, other.status]).toEqual([403, 400]);
  });
});
