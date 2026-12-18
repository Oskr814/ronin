import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { EventHub } from './bus.js';

// The connections that LISTEN on the test's database.
async function listening(db: Db): Promise<number> {
  const { rows } = await sql<{ n: string }>`
    select count(*) as n from pg_stat_activity
    where datname = current_database() and query ilike 'listen%' and pid <> pg_backend_pid()
  `.execute(db);

  return Number(rows[0]!.n);
}

describe.skipIf(!TEST_DATABASE_URL)('the hub that listens to what changed', () => {
  let db: Db;
  let url: string;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, url, drop } = await testDb());
  });
  afterAll(async () => {
    await drop();
  });

  it('ends its connection when it stops', async () => {
    const hub = new EventHub(url);
    await hub.start();

    await hub.stop();

    expect(await listening(db)).toBe(0);
  });

  it('ends the connection it was opening when it stopped, so the process can end (#1098)', async () => {
    const hub = new EventHub(url);
    const starting = hub.start();

    await hub.stop();
    await starting;

    expect(await listening(db)).toBe(0);
  });
});
