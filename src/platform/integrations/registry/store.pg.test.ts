import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seal } from '@platform/crypto/sealed.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { PERSON_ACCOUNT_PURPOSE } from './purpose.js';
import { connectedTokens, dbConnectionStore } from './store.js';

// What the connection registry reads from ronin's database, against a real
// Postgres: the row, the repos of the workspaces that use a connection, the
// person behind an account and the token of the account they connected.

const SECRET = 'una-clave-de-prueba-de-32-caracteres-o-mas';

describe.skipIf(!TEST_DATABASE_URL)('the registry over the database', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let ana: string;

  beforeAll(async () => ({ db, drop } = await testDb()));

  afterAll(async () => drop?.());

  beforeEach(async () => {
    for (const table of ['projects', 'workspaces', 'connections', 'identity_accounts', 'person_accounts', 'users'] as const) {
      await db.deleteFrom(table).execute();
    }

    conn = (
      await db
        .insertInto('connections')
        .values({
          integration: 'github',
          name: 'GitHub',
          roles: ['issues', 'code'],
          actor_profile: 'service_account',
          credential_kind: 'token',
          config: '{"tokenEnv":"RONIN_GITHUB_TOKEN"}',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('identity_accounts').values({ user_id: ana, integration: 'github', external_id: 'ana', login: 'ana' }).execute();
  });

  it("reads the connection's row", async () => {
    const store = dbConnectionStore(db);

    const row = await store.connection(conn);

    expect(row).toMatchObject({ id: conn, integration: 'github', roles: ['issues', 'code'], config: { tokenEnv: 'RONIN_GITHUB_TOKEN' } });
    expect(await store.connection('999999')).toBeNull();
  });

  it('returns the repos of the projects of the workspaces using the connection for that role', async () => {
    const other = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const tienda = await workspace('tienda', conn, conn);
    const portal = await workspace('portal', other, conn);
    for (const [ws, repo] of [
      [tienda, 'northwind/shoppingcart'],
      [tienda, 'northwind/backoffice'],
      [portal, 'contoso/contoso'],
    ] as const) {
      await db.insertInto('projects').values({ workspace_id: ws, repo, config: '{}' }).execute();
    }
    const store = dbConnectionStore(db);

    const issues = await store.repos(conn, 'issues');
    const code = await store.repos(conn, 'code');

    expect(issues).toEqual(['northwind/backoffice', 'northwind/shoppingcart']);
    expect(code).toEqual(['contoso/contoso', 'northwind/backoffice', 'northwind/shoppingcart']);
  });

  it('finds the person by login or account id, unless deactivated', async () => {
    const beto = (await db.insertInto('users').values({ name: 'Beto' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('identity_accounts').values({ user_id: beto, integration: 'github', external_id: '4242', login: 'beto' }).execute();
    const store = dbConnectionStore(db);

    const byLogin = await store.person('github', '', { id: '1001', login: 'ana' });
    const byId = await store.person('github', '', { id: '4242' });
    const otherSite = await store.person('github', 'ghes.example.com', { id: '1001', login: 'ana' });
    await db
      .updateTable('users')
      .set({ disabled_at: new Date('2026-11-01T00:00:00Z') })
      .where('id', '=', ana)
      .execute();
    const disabled = await store.person('github', '', { id: '1001', login: 'ana' });

    expect(byLogin).toEqual({ userId: ana, login: 'ana' });
    expect(byId).toEqual({ userId: beto, login: 'beto' });
    expect(otherSite).toBeNull();
    expect(disabled).toBeNull();
  });

  // The account connected in «Mis cuentas» is the one the dashboard writes as (code-of.ts).
  it('finds the person by the account they connected, by its id, whatever its login says', async () => {
    const beto = (await db.insertInto('users').values({ name: 'Beto', login: 'beto' }).returning('id').executeTakeFirstOrThrow()).id;
    await db
      .insertInto('person_accounts')
      .values({ user_id: beto, integration: 'github', account_id: '4242', account_login: 'Beto-Dev', token_sealed: 'sellado' })
      .execute();
    const store = dbConnectionStore(db);

    const connected = await store.person('github', '', { id: '4242', login: 'Beto-Dev' });
    const otherAccount = await store.person('github', '', { id: '4343', login: 'Beto-Dev' });

    expect(connected).toEqual({ userId: beto, login: 'Beto-Dev' });
    expect(otherAccount).toBeNull();
  });

  it('returns the token of the account the person connected, and nothing without one or with another key', async () => {
    const tokens = connectedTokens(db, SECRET);
    const person = { userId: ana, login: 'ana' };

    const before = await tokens.tokenOf(person);
    await db
      .insertInto('person_accounts')
      .values({ user_id: ana, integration: 'github', account_id: '7', account_login: 'ana', token_sealed: seal('ghp_de_ana', SECRET, PERSON_ACCOUNT_PURPOSE) })
      .execute();
    const connected = await tokens.tokenOf(person);
    const otherKey = await connectedTokens(db, 'otra-clave-de-prueba-de-32-caracteres!').tokenOf(person);
    const withoutKey = await connectedTokens(db, '').tokenOf(person);

    expect(before).toBeNull();
    expect(connected).toBe('ghp_de_ana');
    expect(otherKey).toBeNull();
    expect(withoutKey).toBeNull();
  });

  async function workspace(slug: string, issues: string, code: string): Promise<string> {
    const row = await db
      .insertInto('workspaces')
      .values({ slug, name: slug, issues_connection_id: issues, code_connection_id: code, issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();

    return row.id;
  }
});
