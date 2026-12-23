import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { expectIntegrationError } from '@platform/integrations/contract-tests/common.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import { createCodeOf, NOT_CONNECTED } from './code-of.js';
import type { ConnectionRegistry } from './registry.js';

// The code integration of a repo and who the dashboard's person is in it
// (#970), against a real Postgres and a registry that hands out fakes.

describe.skipIf(!TEST_DATABASE_URL)('codeOf', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let installation: string;
  let own: string;
  let resolved: string[];
  let clock: number;

  beforeAll(async () => ({ db, drop } = await testDb()));

  afterAll(async () => drop?.());

  beforeEach(async () => {
    for (const table of ['projects', 'workspaces', 'person_accounts', 'users', 'connections'] as const) await db.deleteFrom(table).execute();

    installation = await connection('GitHub', 'service_account');
    own = await connection('GitHub de la tienda', 'app', { site: 'ghes.example.com' });
    const tienda = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', code_connection_id: own, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: tienda, repo: 'northwind/shoppingcart', config: '{}' }).execute();
    resolved = [];
    clock = 0;
  });

  const registry = (profile: 'personal' | 'app' = 'app'): ConnectionRegistry => ({
    async resolve(connectionId, role) {
      resolved.push(`${connectionId}:${role}`);
      const identity = profile === 'personal' ? { id: '501', login: 'ana' } : { id: '9001', login: 'ronin[bot]' };

      return new FakeCode({ connectionId, actor: { profile, identity } }) as never;
    },
    forget() {},
    forgetChanged: async () => [],
  });

  const make = (profile?: 'personal' | 'app') => createCodeOf({ db: () => db, registry: () => registry(profile), ttlMs: 60_000, now: () => clock });

  it('da la integración de código del workspace del repositorio, con la ref de un cambio por número', async () => {
    const codeOf = make();

    const repo = await codeOf.codeOf('Northwind/ShoppingCart');

    expect(repo).toMatchObject({ connectionId: own, integration: 'github', site: 'ghes.example.com', project: { repo: 'Northwind/ShoppingCart' } });
    expect(repo.code.connectionId).toBe(own);
    expect(repo.change(7)).toEqual({ connectionId: own, kind: 'change', id: 'Northwind/ShoppingCart#7' });
    expect(resolved).toEqual([`${own}:code`]);
  });

  it('un repositorio sin workspace va con la conexión de GitHub de la instalación', async () => {
    const codeOf = make();

    const repo = await codeOf.codeOf('contoso/contoso');

    expect(repo.connectionId).toBe(installation);
  });

  it('guarda de qué conexión es un repositorio hasta que vence o se olvida', async () => {
    const codeOf = make();
    await codeOf.codeOf('contoso/contoso');
    await db.updateTable('connections').set({ disabled_at: new Date() }).execute();

    const kept = (await codeOf.codeOf('contoso/contoso')).connectionId;
    codeOf.forget();
    const forgotten = codeOf.codeOf('contoso/contoso');

    expect(kept).toBe(installation);
    await expectIntegrationError(forgotten, 'not_found');
  });

  it('la persona del tablero es la cuenta que conectó en Mis cuentas, en el sitio de la conexión', async () => {
    const ana = (await db.insertInto('users').values({ name: 'Ana', login: 'ana' }).returning('id').executeTakeFirstOrThrow()).id;
    await db
      .insertInto('person_accounts')
      .values({ user_id: ana, integration: 'github', site: 'ghes.example.com', account_id: '501', account_login: 'Ana-Dev', token_sealed: 'sellado' })
      .execute();
    const codeOf = make();

    const inOwn = await codeOf.personIdentity('Ana', await codeOf.codeOf('northwind/shoppingcart'));
    const otherSite = codeOf.personIdentity('ana', await codeOf.codeOf('contoso/contoso'));

    expect(inOwn).toEqual({ id: '501', login: 'Ana-Dev' });
    const error = await expectIntegrationError(otherSite, 'unauthorized');
    expect(error.message).toBe(NOT_CONNECTED);
  });

  it('en modo personal, sin una cuenta conectada, la persona es la cuenta de la conexión', async () => {
    const codeOf = make('personal');

    const who = await codeOf.personIdentity('dev', await codeOf.codeOf('northwind/shoppingcart'));

    expect(who).toEqual({ id: '501', login: 'ana' });
  });

  async function connection(name: string, profile: 'service_account' | 'app', config: Record<string, unknown> = {}): Promise<string> {
    const row = await db
      .insertInto('connections')
      .values({ integration: 'github', name, roles: ['issues', 'code'], actor_profile: profile, credential_kind: 'token', config: JSON.stringify(config) })
      .returning('id')
      .executeTakeFirstOrThrow();

    return row.id;
  }
});
