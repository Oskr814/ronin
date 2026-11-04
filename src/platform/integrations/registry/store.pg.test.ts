import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seal } from '@platform/crypto/sealed.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { DASHBOARD_TOKEN_PURPOSE, dashboardTokens, dbConnectionStore } from './store.js';

// What the connection registry reads from ronin's database, against a real
// Postgres: the row, the repos of the workspaces that use a connection, the
// person behind an account and their token from the dashboard's session.

const SECRET = 'una-clave-de-prueba-de-32-caracteres-o-mas';

describe.skipIf(!TEST_DATABASE_URL)('the registry over the database', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let ana: string;

  beforeAll(async () => ({ db, drop } = await testDb()));

  afterAll(async () => drop?.());

  beforeEach(async () => {
    for (const table of ['projects', 'workspaces', 'connections', 'identity_accounts', 'users', 'dashboard_sessions', 'dashboard_tokens'] as const) {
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

  it('lee la fila de la conexión', async () => {
    const store = dbConnectionStore(db);

    const row = await store.connection(conn);

    expect(row).toMatchObject({ id: conn, integration: 'github', roles: ['issues', 'code'], config: { tokenEnv: 'RONIN_GITHUB_TOKEN' } });
    expect(await store.connection('999999')).toBeNull();
  });

  it('da los repos de los proyectos de los workspaces que usan la conexión para ese rol', async () => {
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

  it('encuentra a la persona por su login o por el id de su cuenta, si no está desactivada', async () => {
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

  it('da el token de la sesión abierta en el tablero, y nada sin sesión', async () => {
    const tokens = dashboardTokens(db, { secret: SECRET, sessionDays: 7 });
    const ana = { userId: '1', login: 'ana' };

    const before = await tokens.tokenOf(ana);
    await keep('ana', 'gho_viejo', '2020-01-01T00:00:00Z');
    await db
      .insertInto('dashboard_sessions')
      .values({ session_hash: 'h1', login: 'ana', expires_at: new Date(Date.now() + 86_400_000).toISOString() })
      .execute();
    await keep('ana', 'gho_actual');
    const during = await tokens.tokenOf(ana);
    await db.deleteFrom('dashboard_sessions').execute();
    const after = await tokens.tokenOf(ana);

    expect(before).toBeNull();
    expect(during).toBe('gho_actual');
    expect(after).toBeNull();
  });

  it('una sesión vencida o un token sellado con otra clave no sirven', async () => {
    const tokens = dashboardTokens(db, { secret: SECRET, sessionDays: 7 });
    await db
      .insertInto('dashboard_sessions')
      .values({ session_hash: 'h1', login: 'ana', expires_at: new Date(Date.now() + 86_400_000).toISOString() })
      .execute();
    await db
      .insertInto('dashboard_tokens')
      .values({ token_hash: 'x', login: 'ana', token: seal('gho_otro', 'otra-clave-de-prueba-de-32-caracteres!', DASHBOARD_TOKEN_PURPOSE) })
      .execute();

    const otherKey = await tokens.tokenOf({ userId: '1', login: 'ana' });
    await keep('ana', 'gho_actual');
    await db.updateTable('dashboard_sessions').set({ expires_at: '2020-01-01T00:00:00Z' }).execute();
    const expired = await tokens.tokenOf({ userId: '1', login: 'ana' });

    expect(otherKey).toBeNull();
    expect(expired).toBeNull();
  });

  async function workspace(slug: string, issues: string, code: string): Promise<string> {
    const row = await db
      .insertInto('workspaces')
      .values({ slug, name: slug, issues_connection_id: issues, code_connection_id: code, issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();

    return row.id;
  }

  async function keep(login: string, token: string, at?: string): Promise<void> {
    await db
      .insertInto('dashboard_tokens')
      .values({ token_hash: token, login, token: seal(token, SECRET, DASHBOARD_TOKEN_PURPOSE), ...(at ? { created_at: at } : {}) })
      .execute();
  }
});
