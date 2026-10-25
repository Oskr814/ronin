import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { AuthConfig, GithubOAuth } from './auth.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const resealDeciderTokens = vi.fn(async (..._args: unknown[]) => 0);
vi.mock('@domains/portal/dev-decision.js', () => ({ resealDeciderTokens: (...args: unknown[]) => resealDeciderTokens(...args), needsDeciderToken: async () => false }));
const { dbLedger, keepToken, staleTokens } = await import('./tokens.js');

const AUTH = { sessionSecret: 's'.repeat(40), sessionDays: 7 } as AuthConfig;
const DAY = 86_400_000;

describe.skipIf(!TEST_DATABASE_URL)('the tokens the dashboard hands out', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('dashboard_tokens').execute();
    resealDeciderTokens.mockClear();
  });

  // One handed out `daysAgo`: the newest of theirs, aged.
  async function handedOut(login: string, token: string, daysAgo: number): Promise<void> {
    await keepToken(db, login, token, AUTH.sessionSecret);
    await sql`update dashboard_tokens set created_at = now() - make_interval(days => ${daysAgo}) where login = ${login} and created_at > now() - interval '1 minute'`.execute(db);
  }

  it('keeps them sealed, and finds the ones older than a session', async () => {
    await keepToken(db, 'ana-dev', 'gho_hoy', AUTH.sessionSecret);
    const row = await db.selectFrom('dashboard_tokens').selectAll().executeTakeFirstOrThrow();
    expect(row.token).not.toContain('gho_hoy');
    expect(row.token_hash).not.toContain('gho_hoy');
    expect(await staleTokens(db, 'ana-dev', new Date(Date.now() + DAY), AUTH.sessionSecret)).toEqual(['gho_hoy']);
    expect(await staleTokens(db, 'ana-dev', new Date(Date.now() - DAY), AUTH.sessionSecret)).toEqual([]);
    expect(await staleTokens(db, 'ana-dev', new Date(Date.now() + DAY), 'y'.repeat(40))).toEqual([]);
  });

  it('at login: moves their decisions to the new token, keeps it, and revokes theirs no session can use anymore', async () => {
    await handedOut('ana-dev', 'gho_de_hace_diez_dias', 10);
    await handedOut('ana-dev', 'gho_de_ayer', 1);
    await handedOut('beto-dev', 'gho_de_beto', 10);
    const order: string[] = [];
    resealDeciderTokens.mockImplementationOnce(async () => { order.push('reseal'); return 1; });
    const github = { revokeToken: vi.fn(async (token: string) => { order.push(`revoke ${token}`); }) } as unknown as GithubOAuth;

    await dbLedger(AUTH, github, () => db).issued('ana-dev', 'gho_nuevo');

    expect(order).toEqual(['reseal', 'revoke gho_de_hace_diez_dias']);
    expect(resealDeciderTokens).toHaveBeenCalledWith('ana-dev', 'gho_nuevo');
    const left = await db.selectFrom('dashboard_tokens').select('login').orderBy('login').execute();
    expect(left.map((r) => r.login)).toEqual(['ana-dev', 'ana-dev', 'beto-dev']);
    expect(await staleTokens(db, 'ana-dev', new Date(Date.now() + DAY), AUTH.sessionSecret)).toEqual(expect.arrayContaining(['gho_de_ayer', 'gho_nuevo']));
  });

  it('keeps one GitHub could not revoke, to try again at the next login; and forgets one ronin revoked', async () => {
    await handedOut('ana-dev', 'gho_viejo', 10);
    const failing = { revokeToken: vi.fn(async () => { throw new Error('GitHub caído'); }) } as unknown as GithubOAuth;
    const ledger = dbLedger(AUTH, failing, () => db);
    await ledger.issued('ana-dev', 'gho_nuevo');
    expect(await staleTokens(db, 'ana-dev', new Date(Date.now() - 5 * DAY), AUTH.sessionSecret)).toEqual(['gho_viejo']);
    await ledger.revoked('gho_viejo');
    expect(await staleTokens(db, 'ana-dev', new Date(Date.now() - 5 * DAY), AUTH.sessionSecret)).toEqual([]);
  });
});
