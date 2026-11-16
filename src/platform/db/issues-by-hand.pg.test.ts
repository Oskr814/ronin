import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0029_issues_by_hand.ts (#501): the issues the import had set on
// its own are taken back, so someone chooses them in Ajustes → Workspaces.
describe.skipIf(!TEST_DATABASE_URL)("a workspace's issues, chosen by hand", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('takes back the issues the import set, with an event of what there was, and gives them back going down', async () => {
    const migration = await import('./migrations/0029_issues_by_hand.js');
    const github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'default', name: 'ronin', issues_connection_id: github, code_connection_id: github, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const issues = async () =>
      (await db.selectFrom('workspaces').select('issues_connection_id').where('id', '=', workspace).executeTakeFirstOrThrow()).issues_connection_id;

    await changingSchema(() => migration.up(db as never));
    const afterUp = await issues();
    const events = await db
      .selectFrom('events')
      .select(['kind', 'entity_type', 'entity_id', 'connection_id'])
      .where('kind', '=', 'workspace.issues_unset')
      .execute();
    await changingSchema(() => migration.down(db as never));
    const afterDown = await issues();

    expect(afterUp).toBeNull();
    expect(events).toEqual([{ kind: 'workspace.issues_unset', entity_type: 'workspace', entity_id: workspace, connection_id: github }]);
    expect(afterDown).toBe(github);
  });
});
