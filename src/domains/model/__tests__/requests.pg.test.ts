import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { keepPortalRequest } from '../requests/keep.js';
import { listRequestRecords } from '../requests/read.js';

// The portal's request kept in the model on each change (#839), and read
// back from there by Métricas and the autonomy.
describe.skipIf(!TEST_DATABASE_URL)('a portal request in the model', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const REPO = 'northwind/shoppingcart';
  const doc = (status: string, extra: Record<string, unknown> = {}) => ({
    number: 1,
    userId: 'u-1',
    repo: REPO,
    app: 'tienda',
    title: 'El total del carrito',
    status,
    messages: [],
    questions: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
    ...extra,
  });
  const portal = (data: ReturnType<typeof doc>) => ({
    user_id: 'u-1',
    repo: REPO,
    status: data.status,
    data: JSON.stringify(data),
    created_at: data.createdAt,
    updated_at: data.updatedAt,
  });

  it('keeps it as the portal has it, without the sealed token, and tells when its state changed', async () => {
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
    await db
      .insertInto('portal_users')
      .values({ id: 'u-1', email: 'persona@gmail.com', data: JSON.stringify({ name: 'Ana' }) })
      .execute();
    await db
      .insertInto('portal_requests')
      .values({ number: 1, ...portal(doc('thinking')) })
      .execute();

    await keepPortalRequest(db, 1);
    const decided = doc('approved', { devDecision: { kind: 'deploy', by: 'ana-dev', at: '2026-11-02T00:00:00.000Z', token: 'sellado' } });
    await db.updateTable('portal_requests').set(portal(decided)).where('number', '=', 1).execute();
    await keepPortalRequest(db, 1);
    await keepPortalRequest(db, 1);
    const [record] = await listRequestRecords([REPO], db);
    const events = await db.selectFrom('events').select(['source', 'kind']).where('entity_type', '=', 'request').orderBy('id').execute();
    const row = await db.selectFrom('requests').select(['requester_name', 'state']).executeTakeFirstOrThrow();

    expect(record).toMatchObject({ number: 1, repo: REPO, status: 'approved', devDecision: { kind: 'deploy', by: 'ana-dev' } });
    expect(record!.devDecision).not.toHaveProperty('token');
    expect(row).toEqual({ requester_name: 'Ana', state: 'approved' });
    expect(events).toEqual([
      { source: 'portal', kind: 'request.imported' },
      { source: 'portal', kind: 'request.state_changed' },
    ]);
  });

  it("waits for the import with a request of a repo that isn't a project, and reads none of other repos", async () => {
    await db
      .insertInto('portal_requests')
      .values({ number: 2, ...portal({ ...doc('thinking'), number: 2, repo: 'contoso/contoso' }), repo: 'contoso/contoso' })
      .execute();

    await keepPortalRequest(db, 2);

    expect(await db.selectFrom('requests').select('id').where('legacy_portal_number', '=', 2).execute()).toEqual([]);
    expect(await listRequestRecords(['contoso/contoso'], db)).toEqual([]);
  });
});
