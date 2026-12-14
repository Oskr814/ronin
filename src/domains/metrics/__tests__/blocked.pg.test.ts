import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { listRoninBlocks } from '../blocked.js';

// The blocks Métricas counts (#839), read from the model.
describe.skipIf(!TEST_DATABASE_URL)("ronin's blocks in the model", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('names them by their cause, takes a change by its work, says whether they still wait, and leaves out the ones that wait for nobody', async () => {
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const project = async (repo: string) =>
      (await db.insertInto('projects').values({ workspace_id: workspace, repo, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    const work = async (projectId: string, key: string) =>
      (
        await db
          .insertInto('works')
          .values({ workspace_id: workspace, project_id: projectId, key, title: key, origin: 'assigned', state: 'in_progress', options: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const tienda = await project('acme/tienda');
    const one = await work(tienda, 'acme/tienda#1');
    const two = await work(tienda, 'acme/tienda#2');
    const other = await work(await project('acme/otro'), 'acme/otro#3');
    const change = (
      await db.insertInto('changes').values({ project_id: tienda, work_id: two, branch: 'ronin/2', state: 'open' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const block = (entity_type: 'work' | 'change', entity_id: string, reason: string, cause: string | null, at: string, resolved_at: string | null = null) =>
      db
        .insertInto('blocks')
        .values({
          entity_type,
          entity_id,
          reason,
          cause,
          detail: null,
          unblock: '{}',
          created_at: at,
          resolved_at: resolved_at === null ? null : new Date(resolved_at),
        })
        .execute();
    await block('work', one, 'labeled', 'same_failure', '2026-11-01T00:00:00Z', '2026-11-01T12:00:00Z');
    await block('work', one, 'quota_exhausted', null, '2026-11-02T00:00:00Z');
    await block('work', two, 'labeled', null, '2026-11-03T00:00:00Z');
    await block('change', change, 'write_failed', null, '2026-11-04T00:00:00Z');
    await block('work', two, 'closed_outside', null, '2026-11-05T00:00:00Z');
    await block('work', other, 'labeled', 'needs_info', '2026-11-06T00:00:00Z');

    const blocks = await listRoninBlocks(['acme/tienda'], db);

    expect(blocks).toEqual([
      { repo: 'acme/tienda', key: 'acme/tienda#1', cause: 'E2E que no converge', at: '2026-11-01T00:00:00.000Z', open: false },
      { repo: 'acme/tienda', key: 'acme/tienda#2', cause: 'Sin motivo registrado', at: '2026-11-03T00:00:00.000Z', open: true },
      { repo: 'acme/tienda', key: 'acme/tienda#2', cause: 'Escritura en el tracker que falla', at: '2026-11-04T00:00:00.000Z', open: true },
    ]);
  });
});
