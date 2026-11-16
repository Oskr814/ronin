import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0031_work_key_and_body.ts (#501, plan B, step B1): each work
// has its tracker's key; the ones there already take their GitHub ref's.
describe.skipIf(!TEST_DATABASE_URL)("a work's key", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it("gives the works there are their GitHub ref as key, and not a Linear one's", async () => {
    const migration = await import('./migrations/0031_work_key_and_body.js');
    await changingSchema(() => migration.down(db as never));
    const connection = async (integration: string) =>
      (
        await db
          .insertInto('connections')
          .values({ integration, name: integration, roles: ['issues'], config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const [github, linear] = [await connection('github'), await connection('linear')];
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'default', name: 'ronin', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const work = async (title: string) =>
      (
        await db
          .insertInto('works')
          .values({ workspace_id: workspace, title, origin: 'assigned', state: 'ready', options: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const [both, onlyLinear] = [await work('Con los dos'), await work('Solo Linear')];
    const ref = (entity: string, connectionId: string, id: string) =>
      db.insertInto('external_refs').values({ entity_type: 'work', entity_id: entity, connection_id: connectionId, kind: 'work', external_id: id }).execute();
    await ref(both, linear, 'ENG-12');
    await ref(both, github, 'northwind/tienda#552');
    await ref(onlyLinear, linear, 'ENG-13');

    await changingSchema(() => migration.up(db as never));

    const rows = await db.selectFrom('works').select(['title', 'key', 'body']).orderBy('id').execute();
    expect(rows).toEqual([
      { title: 'Con los dos', key: 'northwind/tienda#552', body: null },
      { title: 'Solo Linear', key: null, body: null },
    ]);
  });
});
