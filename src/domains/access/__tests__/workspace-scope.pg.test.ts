import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Access } from '../access.js';
import { forgetWorkspaces, scopeRequest } from '../workspace-scope.js';

// The workspace of each request (#708), against a real Postgres: its repos
// are its projects.
describe.skipIf(!TEST_DATABASE_URL)('the workspace of a request', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, drop } = await testDb());
    setDb(db);
    const [acme, northwind] = await db
      .insertInto('workspaces')
      .values([
        { slug: 'acme', name: 'Acme', issues_scope: '{}' },
        { slug: 'northwind', name: 'Northwind Traders', issues_scope: '{}' },
      ])
      .returning('id')
      .execute();
    await db
      .insertInto('projects')
      .values([
        { workspace_id: acme.id, repo: 'acme/tienda', config: '{}' },
        { workspace_id: northwind.id, repo: 'northwind/shoppingcart', config: '{}' },
      ])
      .execute();
    forgetWorkspaces();
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  const access: Access = { admin: true, repos: ['acme/tienda', 'northwind/shoppingcart'].map((repo) => ({ repo, permission: 'admin-del-tablero' as const })) };
  const asking = (slug: string) => ({ headers: { cookie: `ronin_workspace=${slug}` } });

  it("narrows what's read to the workspace of the cookie, but not Ajustes", async () => {
    const items = await scopeRequest(asking('northwind'), '/api/snapshot', access);
    const settings = await scopeRequest(asking('northwind'), '/api/settings/workspaces', access);

    expect(items.access.repos.map((r) => r.repo)).toEqual(['northwind/shoppingcart']);
    expect(items.scope).toEqual({
      current: 'northwind',
      list: [
        { slug: 'acme', name: 'Acme', repos: ['acme/tienda'], aliases: [] },
        { slug: 'northwind', name: 'Northwind Traders', repos: ['northwind/shoppingcart'], aliases: [] },
      ],
    });
    expect(settings.access).toBe(access);
  });
});
