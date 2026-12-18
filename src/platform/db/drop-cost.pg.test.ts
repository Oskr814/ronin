import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';

// migrations/0090_drop_cost.ts (#1098): no table keeps what a run would
// have cost on the API.
const TABLES = ['runs', 'pr_questions', 'pr_changes', 'live_sessions', 'spec_sessions', 'conversation_sessions'];

describe.skipIf(!TEST_DATABASE_URL)('without the cost of the runs', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const withCost = async () =>
    (
      await sql<{
        table_name: string;
      }>`select table_name from information_schema.columns where column_name = 'cost_usd' and table_schema = current_schema() order by table_name`.execute(db)
    ).rows.map((r) => r.table_name);

  it('has no cost_usd anywhere, and migrates down and up again', async () => {
    // Arrange
    const migration = await import('./migrations/0090_drop_cost.js');
    const before = await withCost();

    // Act
    await changingSchema(() => migration.down(db as never));
    const down = await withCost();
    await changingSchema(() => migration.up(db as never));

    // Assert
    expect(before).toEqual([]);
    expect(down).toEqual([...TABLES].sort());
    expect(await withCost()).toEqual([]);
  });
});
