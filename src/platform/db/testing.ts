import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb, type Db } from './db.js';

// For the tests that need a real Postgres (#235: repositories are tested
// against one). TEST_DATABASE_URL points at it — a service in the CI, and
// locally the one `pnpm test` starts (scripts/test.sh, compose.test.yml).
// Each test file gets a database of its own, a copy of the one the run
// migrated once (test/global-db.ts, #1006), and drops it at the end.
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

// The run's names (test/global-db.ts): the migrated template, and the
// prefix of the databases it copies, with the run's pid in it.
export const testDbNames = (pid: number) => ({ template: `t_${pid}_template`, prefix: `t_${pid}_` });

export function testDbUrl(database: string): string {
  const url = new URL(TEST_DATABASE_URL!);
  url.pathname = `/${database}`;

  return url.toString();
}

// `url`: the file's database, for what connects on its own (LISTEN, in the bus).
export async function testDb(): Promise<{ db: Db; url: string; drop: () => Promise<void> }> {
  if (!TEST_DATABASE_URL) throw new Error('falta TEST_DATABASE_URL: las pruebas corren con `pnpm test`, que levanta un Postgres');
  const template = process.env.TEST_DB_TEMPLATE;
  const prefix = process.env.TEST_DB_PREFIX;
  if (!template || !prefix) throw new Error('falta la base plantilla: la crea test/global-db.ts, el globalSetup de vitest');
  const name = `${prefix}${randomBytes(6).toString('hex')}`;
  await admin(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  const url = testDbUrl(name);
  const db = createDb(url);

  return {
    db,
    url,
    drop: async () => {
      await db.destroy();
      await disconnected(name);
      await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    },
  };
}

// A pool says it's closed before the server has let go of its connections,
// and forcing the DROP then fails the run with an error nobody listens to
// (57P01). What is still connected after a second is forced, as before.
async function disconnected(database: string): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    for (const until = Date.now() + 1000; Date.now() < until;) {
      const { rowCount } = await client.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1', [database]);
      if (!rowCount) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  } finally {
    await client.end();
  }
}

// A test that changes its schema itself (a migration's down and up). Each
// file has its own database now, so nothing else sees it: kept so those
// tests still say what they do.
export async function changingSchema<T>(fn: () => Promise<T>): Promise<T> {
  return fn();
}

// A statement on the server's own database: CREATE and DROP DATABASE don't
// run inside the database they touch.
export async function admin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}
