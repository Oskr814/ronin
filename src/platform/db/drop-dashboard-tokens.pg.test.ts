import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0076_drop_dashboard_tokens.ts (#970): the tokens of the old
// login with GitHub go with their table, and down brings it back empty.
describe.skipIf(!TEST_DATABASE_URL)('without the tokens of the login with GitHub', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const tableExists = async (name: string) => (await sql<{ t: string | null }>`select to_regclass(${name}) as t`.execute(db)).rows[0]?.t !== null;

  it('has no dashboard_tokens, and migrates down and up again', async () => {
    const migration = await import('./migrations/0076_drop_dashboard_tokens.js');

    const before = await tableExists('dashboard_tokens');
    await changingSchema(() => migration.down(db as never));
    const down = await tableExists('dashboard_tokens');
    const rows = await sql<{ n: string }>`select count(*) as n from dashboard_tokens`.execute(db);
    await changingSchema(() => migration.up(db as never));

    expect(before).toBe(false);
    expect(down).toBe(true);
    expect(Number(rows.rows[0]?.n)).toBe(0);
    expect(await tableExists('dashboard_tokens')).toBe(false);
  });
});
