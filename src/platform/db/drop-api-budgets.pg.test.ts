import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0025_drop_api_budgets.ts (#508): the API fallback's counter
// goes, and runs.billing stays for the runs that went by API before.
describe.skipIf(!TEST_DATABASE_URL)('without the API fallback', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const tableExists = async (name: string) => (await sql<{ t: string | null }>`select to_regclass(${name}) as t`.execute(db)).rows[0]?.t !== null;

  it('has no api_budgets, keeps runs.billing, and migrates down and up again', async () => {
    const migration = await import('./migrations/0025_drop_api_budgets.js');
    const billing = await sql<{
      n: string;
    }>`select count(*) as n from information_schema.columns where table_name = 'runs' and column_name = 'billing' and table_schema = current_schema()`.execute(
      db,
    );

    const before = await tableExists('api_budgets');
    await changingSchema(() => migration.down(db as never));
    const down = await tableExists('api_budgets');
    await changingSchema(() => migration.up(db as never));

    expect(before).toBe(false);
    expect(Number(billing.rows[0]?.n)).toBe(1);
    expect(down).toBe(true);
    expect(await tableExists('api_budgets')).toBe(false);
  });
});
