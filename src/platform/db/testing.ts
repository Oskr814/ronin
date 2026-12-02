import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import pg from 'pg';
import { createDb, type Db } from './db.js';
import { migrateToLatest } from './migrate.js';

// For the tests that need a real Postgres (#235: repositories are tested
// against one). TEST_DATABASE_URL points at it — a service in the CI, and
// locally the one `pnpm test` starts (scripts/test.sh, compose.test.yml).
// Each test file gets a schema of its own, migrated, and drops it at the end.
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

export async function testDb(): Promise<{ db: Db; drop: () => Promise<void> }> {
  if (!TEST_DATABASE_URL) throw new Error('falta TEST_DATABASE_URL: las pruebas corren con `pnpm test`, que levanta un Postgres');
  const schema = `t_${randomBytes(6).toString('hex')}`;
  const db = createDb(TEST_DATABASE_URL, { schema });
  await withDdlLock(async (admin) => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await migrateToLatest(db, schema);
  });
  return {
    db,
    drop: async () => {
      await withDdlLock(() => sql.raw(`DROP SCHEMA ${schema} CASCADE`).execute(db));
      await db.destroy();
    },
  };
}

// A test that changes its schema itself (a migration's down and up): under
// the same lock. Migrating reads the tables of every schema of the database
// (Kysely's introspector), so a table dropped meanwhile in another file's
// schema failed it with "relation … does not exist".
export async function changingSchema<T>(fn: () => Promise<T>): Promise<T> {
  return withDdlLock(() => fn());
}

// One test file's schema created, migrated or dropped at a time: with the
// files running in parallel, that DDL at once sometimes failed with "schema
// … does not exist" in the middle of a migration.
async function withDdlLock<T>(fn: (admin: pg.Client) => Promise<T>): Promise<T> {
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`SELECT pg_advisory_lock(hashtext('ronin-test-ddl'))`);
    return await fn(admin);
  } finally {
    await admin.end();
  }
}
