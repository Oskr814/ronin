import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { firstSteps } from '../first-steps.js';
import { addRepo, createWorkspace } from '../workspaces.js';

const KEY = 'clave-de-las-conexiones';

// Which workspace is still being set up (#1438), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('primeros pasos', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());
  beforeEach(async () => {
    for (const table of ['events', 'works', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
  });

  const create = (slug: string, name: string) => createWorkspace(db, { name, slug }, 'ana-dev');
  const work = async (repo: string) => {
    const project = await db.selectFrom('projects').select(['id', 'workspace_id']).where('repo', '=', repo).executeTakeFirstOrThrow();
    await db
      .insertInto('works')
      .values({ workspace_id: project.workspace_id, project_id: project.id, title: 'Issue 7', origin: 'assigned', state: 'in_progress', options: '{}' })
      .execute();
  };

  it('is the first one to create, then the one created, also without repos', async () => {
    const before = await firstSteps(db, KEY);
    await create('northwind', 'Northwind');
    const empty = await firstSteps(db, KEY);
    await addRepo(db, 'northwind/shoppingcart', 'northwind', '/repos/shoppingcart', 'ana-dev');
    const withRepo = await firstSteps(db, KEY);

    expect(before).toEqual({ workspace: null, repos: [], missing: ['code', 'issues', 'agent'], others: false });
    expect(empty).toEqual({ workspace: { slug: 'northwind', name: 'Northwind' }, repos: [], missing: ['code', 'issues', 'agent'], others: false });
    expect(withRepo?.repos).toEqual(['northwind/shoppingcart']);
  });

  it('is none once it has worked, also if it loses a connection; another one with repos is, an empty one is not', async () => {
    await create('northwind', 'Northwind');
    await addRepo(db, 'northwind/shoppingcart', 'northwind', '/repos/shoppingcart', 'ana-dev');
    await work('northwind/shoppingcart');
    const worked = await firstSteps(db, KEY);
    await create('contoso', 'Contoso');
    const empty = await firstSteps(db, KEY);
    await addRepo(db, 'contoso/contoso', 'contoso', '/repos/contoso', 'ana-dev');

    const second = await firstSteps(db, KEY);

    expect([worked, empty]).toEqual([null, null]);
    expect(second).toMatchObject({ workspace: { slug: 'contoso' }, others: true });
  });
});
