import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0055_settings_in_code.ts (#840): the values saved for what went
// back to the code go; General's stay.
describe.skipIf(!TEST_DATABASE_URL)('settings in the code', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('deletes the saved values of the knobs that went back to the code, and keeps the rest', async () => {
    const migration = await import('./migrations/0055_settings_in_code.js');
    const row = (key: string, value: unknown) => ({ key, value: JSON.stringify(value), updated_by: 'admin1', updated_at: new Date().toISOString() });
    await db
      .insertInto('settings')
      .values([row('tick.intervalMinutes', 5), row('agent.model', 'sonnet'), row('retry.slice', 4), row('explore.timezone', 'UTC')])
      .execute();

    await migration.up(db as never);

    const keys = (await db.selectFrom('settings').select('key').orderBy('key').execute()).map((r) => r.key);
    expect(keys).toEqual(['explore.timezone', 'tick.intervalMinutes']);
  });
});
