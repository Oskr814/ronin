import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0040_workspace_agent.ts (#713): a workspace's model and effort.
// Where every repo of a workspace had the same, it becomes the workspace's.
describe.skipIf(!TEST_DATABASE_URL)("a workspace's model and effort", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('takes the model every repo of a workspace had, and leaves an effort they differ on in each repo', async () => {
    const migration = await import('./migrations/0040_workspace_agent.js');
    await changingSchema(() => migration.down(db as never));
    const { id } = await db.insertInto('workspaces').values({ slug: 'contoso', name: 'Contoso', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow();
    for (const [repo, agent] of [
      ['contoso/web', { model: 'sonnet', effort: 'low' }],
      ['contoso/api', { model: 'sonnet', effort: 'high' }],
    ] as const)
      await db
        .insertInto('projects')
        .values({ workspace_id: id, repo, config: JSON.stringify({ productRepo: repo, productRepoPath: '/x', agent }) })
        .execute();

    await changingSchema(() => migration.up(db as never));
    const workspace = await sql<{ agent: unknown }>`select agent from workspaces where id = ${id}`.execute(db);
    const projects = await sql<{ repo: string; agent: unknown }>`select repo, config->'agent' as agent from projects order by repo`.execute(db);

    expect(workspace.rows[0].agent).toEqual({ model: 'sonnet' });
    expect(projects.rows).toEqual([
      { repo: 'contoso/api', agent: { effort: 'high' } },
      { repo: 'contoso/web', agent: { effort: 'low' } },
    ]);
  });
});
