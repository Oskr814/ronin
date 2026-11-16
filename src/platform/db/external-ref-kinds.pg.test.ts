import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0026_external_ref_kinds.ts (#501): the refs the import wrote
// with the integration's kinds take the contract's, and back.
describe.skipIf(!TEST_DATABASE_URL)('external refs with the contract kinds', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('turns issue into work and pull_request into change, and migrates down and up again', async () => {
    const migration = await import('./migrations/0026_external_ref_kinds.js');
    const github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values([
        { entity_type: 'work', entity_id: '1', connection_id: github, kind: 'issue', external_id: 'northwind/shoppingcart#10' },
        { entity_type: 'change', entity_id: '2', connection_id: github, kind: 'pull_request', external_id: 'northwind/shoppingcart#11' },
        { entity_type: 'work', entity_id: '1', connection_id: github, kind: 'comment', external_id: '5001' },
      ])
      .execute();
    const kinds = async () =>
      (await db.selectFrom('external_refs').select(['external_id', 'kind']).orderBy('external_id').execute()).map((r) => `${r.external_id} ${r.kind}`);

    await changingSchema(() => migration.up(db as never));
    const up = await kinds();
    await changingSchema(() => migration.down(db as never));
    const down = await kinds();

    expect(up).toEqual(['5001 comment', 'northwind/shoppingcart#10 work', 'northwind/shoppingcart#11 change']);
    expect(down).toEqual(['5001 comment', 'northwind/shoppingcart#10 issue', 'northwind/shoppingcart#11 pull_request']);
  });
});
