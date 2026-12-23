import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { createIssuesOf } from './issues-of.js';
import type { ConnectionRegistry } from './registry.js';

// The issues integration of a repo (#970), against a real Postgres and a
// registry that hands out fakes.

describe.skipIf(!TEST_DATABASE_URL)('issuesOf', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let installation: string;
  let linear: string;
  let resolved: string[];
  let clock: number;

  beforeAll(async () => ({ db, drop } = await testDb()));

  afterAll(async () => drop?.());

  beforeEach(async () => {
    for (const table of ['projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();

    installation = await connection('GitHub', 'github', ['issues', 'code']);
    linear = await connection('Linear', 'linear', ['issues']);
    const tienda = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: linear, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: tienda, repo: 'northwind/shoppingcart', config: '{}' }).execute();
    resolved = [];
    clock = 0;
  });

  const registry = (): ConnectionRegistry => ({
    async resolve(connectionId, role) {
      resolved.push(`${connectionId}:${role}`);

      return new FakeIssues({ connectionId }) as never;
    },
    forget() {},
    forgetChanged: async () => [],
  });

  const make = () => createIssuesOf({ db: () => db, registry, ttlMs: 60_000, now: () => clock });

  it('da la integración de issues del workspace del repositorio', async () => {
    const issuesOf = make();

    const repo = await issuesOf.issuesOf('Northwind/ShoppingCart');

    expect(repo).toMatchObject({ connectionId: linear, integration: 'linear', site: '', project: { repo: 'Northwind/ShoppingCart' } });
    expect(repo.issues.connectionId).toBe(linear);
    expect(resolved).toEqual([`${linear}:issues`]);
  });

  it('un repositorio sin conexión de issues va con la de GitHub de la instalación, con la ref de un issue por número', async () => {
    const issuesOf = make();

    const repo = await issuesOf.issuesOf('contoso/contoso');

    expect(repo.connectionId).toBe(installation);
    expect(repo.work(12)).toEqual({ connectionId: installation, kind: 'work', id: '12' });
  });

  it('no pasa a GitHub cuando su workspace no tiene conexión de issues o la tiene desactivada, y dice cuál de las dos', async () => {
    const issuesOf = make();
    await db.updateTable('connections').set({ disabled_at: new Date() }).where('id', '=', linear).execute();

    const disabled = await issuesOf.issuesOf('northwind/shoppingcart').catch((error: Error) => error);
    await db.updateTable('workspaces').set({ issues_connection_id: null }).execute();
    const missing = await issuesOf.issuesOf('northwind/shoppingcart').catch((error: Error) => error);

    expect(disabled).toMatchObject({ code: 'not_found', message: expect.stringContaining('está desactivada') });
    expect(missing).toMatchObject({ code: 'not_found', message: expect.stringContaining('falta conectarla') });
    expect(resolved).toEqual([]);
  });

  it('guarda de qué conexión es un repositorio hasta que vence o se olvida', async () => {
    const issuesOf = make();
    await issuesOf.issuesOf('contoso/contoso');
    await db.updateTable('connections').set({ disabled_at: new Date() }).execute();

    const kept = (await issuesOf.issuesOf('contoso/contoso')).connectionId;
    issuesOf.forget();
    const forgotten = issuesOf.issuesOf('contoso/contoso');

    expect(kept).toBe(installation);
    await expectIntegrationError(forgotten, 'not_found');
  });

  async function connection(name: string, integration: string, roles: Array<'issues' | 'code'>): Promise<string> {
    const row = await db
      .insertInto('connections')
      .values({ integration, name, roles, actor_profile: 'service_account', credential_kind: 'token', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();

    return row.id;
  }
});
