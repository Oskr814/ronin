import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { dashboardTokens, personGithubToken } from '@platform/integrations/registry/store.js';

const at = vi.hoisted(() => ({ db: null as unknown, github: { status: 200, login: 'ana', id: 7, expires: '2026-12-01 00:00:00 UTC' as string | null } }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db, requireDb: () => at.db }));
vi.mock('@platform/github/rest.js', () => ({
  githubFetch: async () =>
    new Response(JSON.stringify({ login: at.github.login, id: at.github.id }), {
      status: at.github.status,
      headers: { 'x-oauth-scopes': 'repo', ...(at.github.expires ? { 'github-authentication-token-expiration': at.github.expires } : {}) },
    }),
}));

const { connectGithub, connectedGithubToken, disconnectGithub, forgetHeld, myAccounts, userOfLogin } = await import('../my-accounts.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };

// «Mis cuentas» (#617), against a real Postgres: each person's own GitHub
// account, sealed, and what ronin acts as them with.
describe.skipIf(!TEST_DATABASE_URL)('Mis cuentas', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const saved = mutable.connectionsKey;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => {
    mutable.connectionsKey = saved;
    await drop();
  });

  beforeEach(async () => {
    for (const table of ['person_accounts', 'identity_accounts', 'users'] as const) await db.deleteFrom(table).execute();
    mutable.connectionsKey = KEY;
    at.github = { status: 200, login: 'ana', id: 7, expires: '2026-12-01 00:00:00 UTC' };
    forgetHeld();
  });

  it("connects the person's own GitHub account, sealed, and it's what ronin acts as them with", async () => {
    const before = await connectedGithubToken('ana');

    const cuentas = await connectGithub('ana', { token: 'ghp_de_ana' });

    expect(before).toBeNull();
    expect(cuentas).toEqual([{ integration: 'github', login: 'ana', scopes: 'repo', expiresAt: '2026-12-01T00:00:00.000Z', connectedAt: expect.any(String) }]);
    expect(await connectedGithubToken('Ana')).toBe('ghp_de_ana');
    const row = await db.selectFrom('person_accounts').select(['account_id', 'token_sealed']).executeTakeFirstOrThrow();
    expect(row.account_id).toBe('7');
    expect(row.token_sealed).not.toContain('ghp_de_ana');
  });

  it("is the token the registry merges with as them, before their session's", async () => {
    await connectGithub('ana', { token: 'ghp_de_ana' });
    const userId = await userOfLogin(db, 'ana');

    expect(await personGithubToken(db, userId, KEY)).toBe('ghp_de_ana');
    expect(await dashboardTokens(db, { secret: 'x', sessionDays: 7, connectionsKey: KEY }).tokenOf({ userId, login: 'ana' })).toBe('ghp_de_ana');
    expect(await personGithubToken(db, userId, 'otra-clave')).toBeNull();
  });

  it("refuses an account someone else connected, or a token GitHub doesn't take, and keeps nothing", async () => {
    at.github = { status: 200, login: 'beto', id: 8, expires: null };
    await connectGithub('beto', { token: 'ghp_de_beto' });
    await expect(connectGithub('ana', { token: 'ghp_de_beto' })).rejects.toThrow('la cuenta de GitHub beto ya la conectó otra persona');
    await disconnectGithub('beto');

    at.github = { status: 401, login: 'ana', id: 7, expires: null };
    await expect(connectGithub('ana', { token: 'ghp_viejo' })).rejects.toThrow('GitHub no reconoce ese token');
    await expect(connectGithub('ana', { token: 'con espacios' })).rejects.toThrow('sin espacios');

    expect(await db.selectFrom('person_accounts').select('id').execute()).toEqual([]);
  });

  it('replaces it with another, and takes it out', async () => {
    await connectGithub('ana', { token: 'ghp_uno' });
    at.github.expires = null;
    await connectGithub('ana', { token: 'ghp_dos' });

    expect(await connectedGithubToken('ana')).toBe('ghp_dos');
    expect((await myAccounts('ana'))[0]).toMatchObject({ expiresAt: null });

    expect(await disconnectGithub('ana')).toEqual([]);
    expect(await connectedGithubToken('ana')).toBeNull();
  });

  it('takes a GitHub account with another login than the dashboard one, and what the model knows of it is theirs', async () => {
    at.github = { status: 200, login: 'Ana-GH', id: 9, expires: null };

    await connectGithub('ana', { token: 'ghp_de_ana' });

    const github = await db
      .selectFrom('identity_accounts')
      .select('user_id')
      .where('integration', '=', 'github')
      .where('external_id', '=', 'ana-gh')
      .executeTakeFirst();

    expect(await connectedGithubToken('ana')).toBe('ghp_de_ana');
    // What the model imports of that GitHub account is hers (#663).
    expect(github?.user_id).toBe(await userOfLogin(db, 'ana'));
  });

  it('finds the user the model import made for that login, and makes one otherwise', async () => {
    const { id } = await db.insertInto('users').values({ name: 'ana' }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('identity_accounts').values({ user_id: id, integration: 'github', site: '', external_id: 'ana', login: 'ana' }).execute();

    expect(await userOfLogin(db, 'Ana')).toBe(id);
    const beto = await userOfLogin(db, 'beto');
    expect(beto).not.toBe(id);
    expect(await userOfLogin(db, 'beto')).toBe(beto);
  });

  it("finds a person by their username in ronin, never by someone else's GitHub account of that login (#663)", async () => {
    const actor = await db.insertInto('users').values({ name: 'carla' }).returning('id').executeTakeFirstOrThrow();
    await db.insertInto('identity_accounts').values({ user_id: actor.id, integration: 'github', site: '', external_id: 'carla', login: 'carla' }).execute();
    const dana = await userOfLogin(db, 'dana');
    await db.insertInto('identity_accounts').values({ user_id: dana, integration: 'github', site: '', external_id: 'dana-gh', login: 'dana-gh' }).execute();

    // carla, whom the model only knew from GitHub, becomes the person; dana-gh is dana's GitHub, not a username.
    const carla = await userOfLogin(db, 'carla');
    const other = await userOfLogin(db, 'dana-gh');

    expect(carla).toBe(actor.id);
    expect(other).not.toBe(dana);
    expect((await db.selectFrom('identity_accounts').select('id').where('user_id', '=', other).execute()).length).toBe(0);
  });
});
